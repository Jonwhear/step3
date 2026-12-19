import "server-only";

import { getDb, type Db } from "@/db/client";
import { runMigrations } from "@/db/migrate";
import { backupIfDue } from "@/domain/backup";

let migrated = false;
let backedUp = false;

/**
 * Application entry point to the database. Migrations run lazily once per
 * process so a fresh clone works without a forgotten manual step.
 */
export function db(): Db {
  const instance = getDb();
  if (!migrated) {
    runMigrations(instance);
    migrated = true;
  }
  if (!backedUp) {
    // Once per process, and `backupIfDue` makes it once per day. Taken after
    // migrations so a backup is always of a database this build can open.
    backedUp = true;
    backupIfDue(instance);
  }
  return instance;
}
