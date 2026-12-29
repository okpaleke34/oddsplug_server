/**
 * Makes the indexes the middles collection needs (scan batches, the stale job, lists).
 * Shows what it will do and does it only after you type yes.
 *   npm run build && npm run middle-indexes
 * Safe to run more than once (indexes already there are skipped), and before or after the deploy.
 * Mongoose never makes these by itself (autoIndex is off).
 * It only adds indexes; it never changes or removes documents or other indexes.
 */
import 'dotenv/config';
import readline from 'readline';
import { MongoClient } from 'mongodb';
import config from '../utils/config';

export const PLANNED = [
  // every scan batch looks its middles up by middleId
  { collection: 'middles', name: 'middleId_1', key: { middleId: 1 }, options: {} },
  // the stale job: active middles by game type and last update, every minute
  { collection: 'middles', name: 'status_1_gameType_1_updatedAt_1', key: { status: 1, gameType: 1, updatedAt: 1 }, options: {} },
  // the expiry of one match after a scan
  { collection: 'middles', name: 'matchId_1_status_1', key: { matchId: 1, status: 1 }, options: {} },
] as const;

const sameKey = (a: any, b: any) => JSON.stringify(a) === JSON.stringify(b);

const ask = (question: string) => new Promise<string>((resolve) => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.question(question, (a) => { rl.close(); resolve(a); });
});

export async function main(uri = config.db.connectionString, answer: (q: string) => Promise<string> = ask) {
  if (!uri) { console.log('MONGO_URI is not set.'); return 1; }
  const client = new MongoClient(uri);
  await client.connect();
  try {
    const db = client.db();
    console.log(`Database: ${db.databaseName}`);
    const todo: (typeof PLANNED)[number][] = [];
    for (const p of PLANNED) {
      const exists = (await db.listCollections({ name: p.collection }, { nameOnly: true }).toArray()).length > 0;
      const current = exists ? await db.collection(p.collection).indexes() : [];
      const found = current.find((i: any) => sameKey(i.key, p.key));
      if (found) { console.log(`  already there: ${p.collection} ${JSON.stringify(p.key)} (${found.name})`); continue; }
      todo.push(p);
    }
    if (!todo.length) { console.log('Nothing to create.'); return 0; }
    console.log('Will create:');
    for (const p of todo) console.log(`  ${p.collection}: ${JSON.stringify(p.key)} name ${p.name}`);
    const reply = (await answer('Type yes to create them: ')).trim();
    if (reply !== 'yes') { console.log('Nothing was changed.'); return 0; }
    for (const p of todo) {
      await db.collection(p.collection).createIndex(p.key as any, { ...p.options, name: p.name });
      console.log(`  created ${p.collection} ${p.name}`);
    }
    return 0;
  } finally {
    await client.close();
  }
}

if (require.main === module) main().then((code) => process.exit(code ?? 0), (e) => { console.error(e?.message ?? e); process.exit(1); });
