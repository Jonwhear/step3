/**
 * Takes a snapshot of the database now.
 *
 * Safe to run while the app is open — `VACUUM INTO` writes a consistent single
 * file rather than catching a live one mid-write.
 */
import {
  BACKUP_RETENTION,
  backupDirectory,
  createBackup,
  liveDbPath,
} from "../../domain/backup";

const result = createBackup();
console.log(`Backed up ${liveDbPath()}`);
console.log(`  to ${result.created.absolutePath}`);
console.log(`  ${(result.created.sizeBytes / 1024).toFixed(0)} KB`);
for (const name of result.pruned) {
  console.log(`  Pruned ${name} (keeping the newest ${BACKUP_RETENTION})`);
}
console.log(`\nRestore by copying a file from ${backupDirectory()} over the live database while the app is closed.`);
