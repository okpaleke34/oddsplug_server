/**
 * Makes the indexes the payment check needs. Shows what it will do and does it only after you type yes.
 *   npm run build && npm run payment-indexes
 * Run it before deploying the payment check (mongoose never makes these by itself: autoIndex is off).
 * It only adds indexes; it never changes or removes documents or other indexes.
 */
import 'dotenv/config';
import readline from 'readline';
import { MongoClient } from 'mongodb';
import config from '../utils/config';

export const PLANNED = [
  { collection: 'payments', name: 'status_1_nextCheckAt_1', key: { status: 1, nextCheckAt: 1 }, options: {} },
  { collection: 'payments', name: 'authId_1_createdAt_-1', key: { authId: 1, createdAt: -1 }, options: {} },
  {
    collection: 'subscriptions', name: 'paymentReference_1_unique', key: { paymentReference: 1 },
    options: { unique: true, partialFilterExpression: { paymentReference: { $type: 'string' } } },
  },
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
      if (found) {
        const ok = !(p.options as any).unique || (found.unique && sameKey(found.partialFilterExpression, (p.options as any).partialFilterExpression));
        console.log(`  ${ok ? 'already there' : 'THERE BUT DIFFERENT (fix by hand)'}: ${p.collection} ${JSON.stringify(p.key)} (${found.name})`);
        continue;
      }
      todo.push(p);
    }
    // a unique index fails if two subscriptions already share a reference
    const dupes = await db.collection('subscriptions').aggregate([
      { $match: { paymentReference: { $type: 'string' } } },
      { $group: { _id: '$paymentReference', n: { $sum: 1 } } }, { $match: { n: { $gt: 1 } } }, { $count: 'n' },
    ]).toArray();
    if (dupes[0]?.n) { console.log(`${dupes[0].n} payment references are used by more than one subscription: fix those first. Nothing was changed.`); return 1; }
    if (!todo.length) { console.log('Nothing to create.'); return 0; }
    console.log('Will create:');
    for (const p of todo) console.log(`  ${p.collection}: ${JSON.stringify(p.key)} ${JSON.stringify(p.options)} name ${p.name}`);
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
