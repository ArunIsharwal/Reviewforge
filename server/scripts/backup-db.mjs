/**
 * ReviewForge - MongoDB Backup Utility
 *
 * Exports all collections in the configured MongoDB database into a timestamped
 * JSON snapshot with a SHA-256 integrity checksum inside server/backups/.
 *
 * Usage:
 *   npm run db:backup --prefix server
 *   node server/scripts/backup-db.mjs --dry-run
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import mongoose from 'mongoose';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../.env') });

const dryRun = process.argv.includes('--dry-run');
const uri = process.env.MONGODB_URI;
const dbName = process.env.MONGODB_DB_NAME || 'reviewforge';

if (!uri) {
  console.error('MONGODB_URI is not set in server/.env');
  process.exit(1);
}

const backupDir = path.resolve(__dirname, '../backups');

try {
  await mongoose.connect(uri, { dbName, serverSelectionTimeoutMS: 10000 });
  const db = mongoose.connection.db;
  const collections = await db.listCollections().toArray();
  const data = {};
  let totalDocuments = 0;

  for (const col of collections) {
    const docs = await db.collection(col.name).find({}).toArray();
    data[col.name] = docs;
    totalDocuments += docs.length;
  }

  const createdAt = new Date().toISOString();
  const payload = JSON.stringify({
    meta: {
      app: 'ReviewForge',
      dbName,
      createdAt,
      collectionCount: collections.length,
      totalDocuments,
    },
    collections: data,
  });

  const sha256 = crypto.createHash('sha256').update(payload).digest('hex');

  if (dryRun) {
    console.log(
      JSON.stringify(
        {
          dryRun: true,
          dbName,
          collections: collections.length,
          totalDocuments,
          sizeBytes: Buffer.byteLength(payload, 'utf8'),
          sha256,
        },
        null,
        2
      )
    );
  } else {
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = createdAt.replace(/[:.]/g, '-');
    const outFile = path.join(backupDir, `reviewforge-backup-${stamp}.json`);
    const checksumFile = `${outFile}.sha256`;
    fs.writeFileSync(outFile, payload, 'utf8');
    fs.writeFileSync(checksumFile, `${sha256}  ${path.basename(outFile)}\n`, 'utf8');
    console.log(`Backup written: ${outFile}`);
    console.log(`Checksum: ${checksumFile}`);
    console.log(`Collections: ${collections.length}, Documents: ${totalDocuments}, SHA-256: ${sha256}`);
  }
} finally {
  await mongoose.disconnect().catch(() => {});
}
