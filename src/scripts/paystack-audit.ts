/**
 * READ ONLY. Asks Paystack about every Paystack subscription in the database and lists the ones without a
 * matching successful payment (status, amount, currency, email). Changes nothing, here or at Paystack.
 *   npm run build && npm run paystack-audit
 */
import 'dotenv/config';
import { MongoClient } from 'mongodb';
import config from '../utils/config';
import { verifyTransaction } from '../services/paystack.service';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function main(uri = config.db.connectionString, pauseMs = 300) {
  if (!uri) { console.log('MONGO_URI is not set.'); return 1; }
  if (!config.paystack.secretKey) { console.log('PAYSTACK_SECRET_KEY is not set.'); return 1; }
  const client = new MongoClient(uri);
  await client.connect();
  try {
    const db = client.db();
    const subs = await db.collection('subscriptions').find(
      { paymentMethod: /^paystack$/i },
      { projection: { authId: 1, amount: 1, currency: 1, transactionId: 1, transactionData: 1, paymentReference: 1, createdAt: 1, status: 1 } }
    ).sort({ createdAt: 1 }).toArray();
    console.log(`Paystack subscriptions: ${subs.length}`);
    const seen = new Map<string, number>();
    let good = 0;
    const bad: string[] = [];
    for (const s of subs as any[]) {
      const td = s.transactionData ?? {};
      const ref = [s.paymentReference, td.reference, td.trxref, /^\d+$/.test(String(s.transactionId ?? '')) ? null : s.transactionId].find((v) => typeof v === 'string' && v) as string | undefined;
      const auth: any = s.authId ? await db.collection('authentications').findOne({ _id: s.authId }, { projection: { email: 1 } }) : null;
      const email = auth?.email ?? '?';
      const head = `${s._id} ${s.createdAt ? new Date(s.createdAt).toISOString().slice(0, 10) : ''} status ${s.status} saved ${s.currency} ${s.amount} ${email}`;
      if (!ref) { bad.push(`${head}: no Paystack reference saved`); continue; }
      seen.set(ref, (seen.get(ref) ?? 0) + 1);
      const r = await verifyTransaction(ref);
      const d = r.data;
      const ok = r.state === 'success' && d?.reference === ref && Number(d?.amount) === Math.round(Number(s.amount) * 100) &&
        String(d?.currency ?? '').toUpperCase() === String(s.currency ?? '').toUpperCase();
      if (ok) good++;
      else bad.push(`${head}: Paystack ${r.state}${d ? ` ${d.currency} ${Number(d.amount) / 100} ${d.customer?.email ?? ''}` : ''} (ref ${ref})`);
      await sleep(pauseMs);
    }
    for (const [ref, n] of seen) if (n > 1) bad.push(`reference ${ref} is used by ${n} subscriptions`);
    console.log(`Matching a successful Paystack payment: ${good}`);
    console.log(`Without one: ${bad.length}`);
    for (const line of bad) console.log(`  ${line}`);
    return 0;
  } finally {
    await client.close();
  }
}

if (require.main === module) main().then((code) => process.exit(code ?? 0), (e) => { console.error(e?.message ?? e); process.exit(1); });
