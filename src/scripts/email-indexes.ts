/**
 * Makes the indexes the admin email page's targeting (group counts and group sends) needs.
 * Shows what it will do and does it only after you type yes.
 *   npm run build && npm run email-indexes
 * Safe to run more than once (indexes already there are skipped), and before or after the deploy.
 * Mongoose never makes these by itself (autoIndex is off).
 * It only adds indexes; it never changes or removes documents or other indexes.
 */
import 'dotenv/config';
import readline from 'readline';
import { MongoClient } from 'mongodb';
import config from '../utils/config';

export const PLANNED = [
  // a group count looks each user up in these by their account id ...
  { collection: 'user_settings', name: 'authId_1', key: { authId: 1 }, options: {} },
  { collection: 'subscriptions', name: 'authId_1', key: { authId: 1 }, options: {} },
  { collection: 'user_details', name: 'authId_1', key: { authId: 1 }, options: {} },
  // ... and in the unsubscribe list by address (one row per address: the code upserts by email)
  { collection: 'email_unsubscribes', name: 'email_1_unique', key: { email: 1 }, options: { unique: true } },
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
        const ok = !(p.options as any).unique || found.unique;
        console.log(`  ${ok ? 'already there' : 'there but not unique (fine for speed)'}: ${p.collection} ${JSON.stringify(p.key)} (${found.name})`);
        continue;
      }
      todo.push(p);
    }
    // a unique index fails if an address is already listed twice
    const dupes = await db.collection('email_unsubscribes').aggregate([
      { $group: { _id: '$email', n: { $sum: 1 } } }, { $match: { n: { $gt: 1 } } }, { $count: 'n' },
    ]).toArray();
    if (dupes[0]?.n && todo.some((p) => p.collection === 'email_unsubscribes')) {
      console.log(`${dupes[0].n} addresses are in email_unsubscribes more than once: fix those first. Nothing was changed.`);
      return 1;
    }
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
