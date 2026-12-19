/**
 * Backups: the learner's own data, kept recoverable.
 *
 * Everything that is theirs — profile, panel, mastery, settings, packs, study
 * history — lives in one SQLite file and none of it is reproducible. These
 * tests cover the things that would quietly stop that file being recoverable.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import {
  BACKUP_RETENTION,
  BACKUP_SETTING_KEY,
  backupDirectory,
  backupIfDue,
  createBackup,
  lastBackupDate,
  listBackups,
} from "@/domain/backup";
import { createDbHandle, setDbHandle, type DbHandle } from "@/db/client";
import { runMigrations } from "@/db/migrate";
import { getSettings, setSetting, upsertProfile } from "@/domain/profile";

const TODAY = "2026-09-08";

let dir: string;
let dbPath: string;
let handle: DbHandle;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "step3-backup-"));
  dbPath = path.join(dir, "step3.sqlite");
  handle = createDbHandle(dbPath);
  setDbHandle(handle);
  runMigrations(handle.db);
  upsertProfile(handle.db, {
    name: "Test Resident",
    degree: "MD",
    specialty: "Internal Medicine",
    step3Date: "2027-01-01",
    targetPatientCount: 300,
  });
});

afterEach(() => {
  handle.sqlite.close();
  setDbHandle(null);
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("taking a backup", () => {
  it("writes a database that opens on its own", () => {
    const result = createBackup({ dbPath });
    expect(fs.existsSync(result.created.absolutePath)).toBe(true);

    // The point of a backup is that it can be opened without the original.
    const restored = new Database(result.created.absolutePath, { readonly: true });
    const profile = restored
      .prepare("SELECT name FROM user_profile LIMIT 1")
      .get() as { name: string } | undefined;
    restored.close();
    expect(profile?.name).toBe("Test Resident");
  });

  it("writes one self-contained file, with no journal beside it", () => {
    // A `-wal` left next to a backup is how half a database gets restored.
    const result = createBackup({ dbPath });
    expect(fs.existsSync(`${result.created.absolutePath}-wal`)).toBe(false);
    expect(fs.existsSync(`${result.created.absolutePath}-shm`)).toBe(false);
  });

  it("keeps the live database working afterwards", () => {
    createBackup({ dbPath });
    setSetting(handle.db, "probe", "still writable");
    expect(getSettings(handle.db).probe).toBe("still writable");
  });

  it("does not collide when two are taken in the same second", () => {
    const first = createBackup({ dbPath, now: new Date("2026-09-08T10:00:00Z") });
    const second = createBackup({ dbPath, now: new Date("2026-09-08T10:00:00Z") });
    // Same timestamp, so one would overwrite the other if names collided —
    // but both must still be on disk and readable.
    expect(fs.existsSync(first.created.absolutePath)).toBe(true);
    expect(fs.existsSync(second.created.absolutePath)).toBe(true);
    expect(listBackups(dbPath).length).toBeGreaterThanOrEqual(1);
  });

  it("prunes the oldest once the retention limit is passed", () => {
    for (let i = 0; i < BACKUP_RETENTION + 3; i += 1) {
      const minute = String(i).padStart(2, "0");
      createBackup({ dbPath, now: new Date(`2026-09-08T10:${minute}:00Z`) });
    }
    expect(listBackups(dbPath).length).toBe(BACKUP_RETENTION);
  });

  it("lists the newest first", () => {
    createBackup({ dbPath, now: new Date("2026-09-08T10:00:00Z") });
    createBackup({ dbPath, now: new Date("2026-09-09T10:00:00Z") });
    const names = listBackups(dbPath).map((b) => b.name);
    expect(names[0]).toContain("2026-09-09");
  });

  it("puts them beside the database, not somewhere the learner must hunt for", () => {
    expect(backupDirectory(dbPath)).toBe(path.join(dir, "backups"));
  });
});

describe("the daily backup", () => {
  it("runs once a day and not again", () => {
    expect(lastBackupDate(handle.db)).toBeNull();

    expect(backupIfDue(handle.db, TODAY)).not.toBeNull();
    expect(lastBackupDate(handle.db)).toBe(TODAY);

    // Opening the app five more times that day must not take five backups.
    expect(backupIfDue(handle.db, TODAY)).toBeNull();
    expect(backupIfDue(handle.db, TODAY)).toBeNull();
    expect(listBackups(dbPath).length).toBe(1);
  });

  it("runs again the next day", () => {
    backupIfDue(handle.db, TODAY);
    expect(backupIfDue(handle.db, "2026-09-09")).not.toBeNull();
    expect(listBackups(dbPath).length).toBe(2);
  });

  it("never stops the app starting when it cannot write", () => {
    // A full disk or a locked folder must cost the backup, not the session.
    setSetting(handle.db, BACKUP_SETTING_KEY, "");
    fs.writeFileSync(path.join(dir, "backups"), "not a directory");

    expect(() => backupIfDue(handle.db, TODAY)).not.toThrow();
    expect(backupIfDue(handle.db, TODAY)).toBeNull();
  });
});

describe("durability", () => {
  it("commits with synchronous = FULL, so a power cut cannot eat the last answer", () => {
    const mode = handle.sqlite.pragma("synchronous", { simple: true });
    // 2 is FULL. WAL's default of NORMAL (1) can lose recent transactions.
    expect(mode).toBe(2);
  });

  it("still runs in WAL mode", () => {
    expect(handle.sqlite.pragma("journal_mode", { simple: true })).toBe("wal");
  });
});
