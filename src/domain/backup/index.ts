/**
 * Local backups of the whole database (spec V4).
 *
 * Everything the learner owns lives in one SQLite file: their profile, their
 * panel, their mastery state, their settings, their imported packs and every
 * study event behind their progress. None of it is reproducible, so the file
 * is worth copying before something happens to it.
 *
 * Two deliberate choices:
 *
 *  - **`VACUUM INTO`, not a file copy.** It takes a consistent snapshot of a
 *    live database and writes a single clean file with no `-wal` or `-shm`
 *    alongside. Copying the file by hand while the app is running can capture
 *    a torn write, and a half-synced `-wal` is exactly how a database kept in
 *    a sync folder gets corrupted.
 *  - **A backup is a plain `.sqlite` file.** Restoring is copying it back over
 *    the live one — no tooling, no format, nothing to go wrong when the person
 *    doing it is stressed because something already went wrong.
 */

import fs from "node:fs";
import path from "node:path";
import type { Db } from "@/db/client";
import { getDbHandle } from "@/db/client";
import { getSettings, setSetting } from "@/domain/profile";
import { todayIso, type IsoDate } from "@/lib/date";

/** How many to keep. Enough to go back a fortnight of study days. */
export const BACKUP_RETENTION = 14;

export const BACKUP_SETTING_KEY = "backup.lastRunDate";

/**
 * The database this process actually has open.
 *
 * Taken from the connection rather than from configuration, so a backup can
 * never be written beside one file while being read from another.
 */
export function liveDbPath(): string {
  return getDbHandle().sqlite.name;
}

export function backupDirectory(dbPath: string = liveDbPath()): string {
  return path.join(path.dirname(dbPath), "backups");
}

export interface BackupFile {
  name: string;
  absolutePath: string;
  sizeBytes: number;
  createdAt: string;
}

export function listBackups(dbPath: string = liveDbPath()): BackupFile[] {
  const dir = backupDirectory(dbPath);
  if (!fs.existsSync(dir)) return [];

  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(".sqlite"))
    .map((name) => {
      const absolutePath = path.join(dir, name);
      const stat = fs.statSync(absolutePath);
      return {
        name,
        absolutePath,
        sizeBytes: stat.size,
        createdAt: stat.mtime.toISOString(),
      };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/**
 * A free filename for this moment.
 *
 * `VACUUM INTO` refuses to write over an existing file, so two backups in the
 * same second — a manual one landing on the daily one, or a double-pressed
 * button — would otherwise fail outright rather than producing two backups.
 */
function freeBackupPath(dir: string, now: Date): string {
  const stamp = now.toISOString().replace(/[:.]/g, "-").slice(0, 19);
  for (let suffix = 0; suffix < 100; suffix += 1) {
    const name = suffix === 0 ? `step3-${stamp}.sqlite` : `step3-${stamp}-${suffix}.sqlite`;
    const candidate = path.join(dir, name);
    if (!fs.existsSync(candidate)) return candidate;
  }
  throw new Error("Too many backups taken in the same second.");
}

export interface BackupResult {
  created: BackupFile;
  pruned: string[];
}

/**
 * Snapshots the database now. Safe to call while the app is serving: SQLite
 * takes care of the consistency, which is the whole reason not to use `cp`.
 */
export function createBackup(options: { dbPath?: string; now?: Date } = {}): BackupResult {
  const dbPath = options.dbPath ?? liveDbPath();
  if (!dbPath || dbPath === ":memory:") {
    throw new Error("There is no database file to back up.");
  }
  const dir = backupDirectory(dbPath);
  fs.mkdirSync(dir, { recursive: true });

  const target = freeBackupPath(dir, options.now ?? new Date());
  // Single-quoted and escaped: the path is ours, but a directory with an
  // apostrophe in it should not be able to break the statement.
  getDbHandle().sqlite.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);

  const pruned: string[] = [];
  for (const old of listBackups(dbPath).slice(BACKUP_RETENTION)) {
    fs.rmSync(old.absolutePath);
    pruned.push(old.name);
  }

  const stat = fs.statSync(target);
  return {
    created: {
      name: path.basename(target),
      absolutePath: target,
      sizeBytes: stat.size,
      createdAt: stat.mtime.toISOString(),
    },
    pruned,
  };
}

export function lastBackupDate(db: Db): IsoDate | null {
  return getSettings(db)[BACKUP_SETTING_KEY] ?? null;
}

/**
 * One backup per day, taken the first time the app is used that day.
 *
 * Cheap — the database is small and `VACUUM INTO` is fast — and it means the
 * worst a corrupted file can cost is the current day's work rather than every
 * day of it. Never throws: a study session must not fail to start because a
 * disk was full.
 */
export function backupIfDue(db: Db, today: IsoDate = todayIso()): BackupResult | null {
  try {
    if (lastBackupDate(db) === today) return null;
    const result = createBackup();
    setSetting(db, BACKUP_SETTING_KEY, today);
    return result;
  } catch (cause) {
    console.warn(
      `Daily backup failed: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
    return null;
  }
}
