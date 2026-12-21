/**
 * ReviewForge - MongoDB Restore Utility
 *
 * Restores a timestamped JSON snapshot created by backup-db.mjs after verifying
 * its SHA-256 integrity checksum. Supports --dry-run to preview without writing.
 *
 * Usage:
 *   node server/scripts/restore-db.mjs <path-to-backup.json> --dry-run
 *   node server/scripts/restore-db.mjs <path-to-backup.json> --confirm
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import mongoose from 'mongoose';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../.env') });

const args = process.argv.slice(2);
const backupPath = args.find((a) => !a.startsWith('--'));
const dryRun = args.includes('--dry-run');
const confirmed = args.includes('--confirm');

if (!backupPath) {
  console.error('Usage: node server/scripts/restore-db.mjs <backup.json> [--dry-run | --confirm]');
  process.exit(1);
}

const resolved = path.resolve(backupPath);
if (!fs.existsSync(resolved)) {
  console.error(`Backup file not found: ${resolved}`);
  process.exit(1);
}

const raw = fs.readFileSync(resolved, 'utf8');
const actualHash = crypto.createHash('sha256').update(raw).digest('hex');
const checksumPath = `${resolved}.sha256`;

if (fs.existsSync(checksumPath)) {
  const expectedHash = fs.readFileSync(checksumPath, 'utf8').trim().split(/\s+/)[0];
  if (expectedHash && expectedHash !== actualHash) {
    console.error(`CHECKSUM MISMATCH! Expected ${expectedHash}, got ${actualHash}. Aborting restore.`);
    process.exit(1);
  }
  console.log(`Checksum verified: ${actualHash}`);
}

const parsed = JSON.parse(raw);
const collections = parsed?.collections || {};
const collectionNames = Object.keys(collections);

if (dryRun || !confirmed) {
  console.log(
    JSON.stringify(
      {
        mode: 'dry-run',
        meta: parsed.meta,
        collections: collectionNames.map((name) => ({
          name,
          documents: Array.isArray(collections[name]) ? collections[name].length : 0,
        })),
        note: 'Pass --confirm to execute live restore (upserts by _id).',
      },
      null,
      2
    )
  );
  process.exit(0);
}

const uri = process.env.MONGODB_URI;
const dbName = process.env.MONGODB_DB_NAME || parsed?.meta?.dbName || 'reviewforge';
if (!uri) {
  console.error('MONGODB_URI is not set in server/.env');
  process.exit(1);
}

try {
  await mongoose.connect(uri, { dbName, serverSelectionTimeoutMS: 10000 });
  const db = mongoose.connection.db;
  let upserted = 0;

  for (const name of collectionNames) {
    const docs = collections[name];
    if (!Array.isArray(docs) || docs.length === 0) continue;
    const col = db.collection(name);
    for (const doc of docs) {
      const id = doc._id;
      if (id !== undefined) {
        const filter =
          typeof id === 'string' && /^[a-f0-9]{24}$/i.test(id)
            ? { _id: new mongoose.Types.ObjectId(id) }
            : { _id: id };
        const copy = { ...doc };
        delete copy._id;
        await col.replaceOne(filter, copy, { upsert: true });
      } else {
        await col.insertOne(doc);
      }
      upserted += 1;
    }
    console.log(`Restored collection '${name}': ${docs.length} docs`);
  }

  console.log(`Restore complete. Total documents processed: ${upserted}`);
} finally {
  await mongoose.disconnect().catch(() => {});
}
