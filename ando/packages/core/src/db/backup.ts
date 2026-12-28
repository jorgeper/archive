import type { Database } from './database.js';

export async function backupDatabase(db: Database, destPath: string): Promise<void> {
  await db.raw.backup(destPath);
}
