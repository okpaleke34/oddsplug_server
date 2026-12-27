/**
 * READ ONLY. Changes nothing, here or at Paystack. Two lists:
 *  1. every Paystack subscription here without a matching successful Paystack payment (status, amount, currency, email)
 *  2. the opposite: every successful Paystack transaction (GET /transaction, all pages) with no subscription here
 *     (date, amount, username, channel, reference): people who paid and got nothing
 *   npm run build && npm run paystack-audit
 */
import 'dotenv/config';
import { MongoClient } from 'mongodb';
import config from '../utils/config';
import { listSuccessfulTransactions, verifyTransaction } from '../services/paystack.service';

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

    // ---- 2. paid at Paystack, no subscription here
    const known = new Set<string>();
    const add = (v: unknown) => { if ((typeof v === 'string' && v) || typeof v === 'number') known.add(String(v)); };
    const allSubs = await db.collection('subscriptions').find({}, { projection: { transactionId: 1, paymentReference: 1, transactionData: 1 } }).toArray();
    for (const s of allSubs as any[]) {
      const td = s.transactionData ?? {};
      [s.transactionId, s.paymentReference, td.reference, td.trxref, td.trans, td.transaction, td.id].forEach(add);
    }
    const payments = new Map<string, any>();
    for (const p of await db.collection('payments').find({}, { projection: { status: 1, subscriptionId: 1 } }).toArray() as any[]) payments.set(String(p._id), p);
    const unpaidOut: string[] = [];
    let total = 0;
    let failedPages = 0;
    for (let page = 1, pages = 1; page <= pages; page++) {
      const r = await listSuccessfulTransactions(page);
      if ('error' in r) { failedPages++; console.log(`  page ${page}: ${r.error}`); break; }
      pages = r.pageCount;
      for (const t of r.items) {
        total++;
        if (known.has(t.reference) || known.has(String(t.id))) continue;
        let username = t.username;
        if (!username && t.email) {
          const escaped = t.email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const auth: any = await db.collection('authentications').findOne({ email: new RegExp(`^${escaped}$`, 'i') }, { projection: { username: 1 } });
          username = auth?.username ?? null;
        }
        const here = payments.get(t.reference);
        const date = t.paidAt ? new Date(t.paidAt).toISOString().replace('T', ' ').slice(0, 16) : '?';
        unpaidOut.push(`${date}  ${t.currency} ${t.amount / 100}  ${username ?? `? (${t.email || 'no email'})`}  ${t.channel || '?'}  ref ${t.reference}` +
          (here ? `  (payment here: ${here.status})` : ''));
      }
      await sleep(pauseMs);
    }
    console.log(`Successful Paystack transactions: ${total}${failedPages ? ' (stopped early, see above)' : ''}`);
    console.log(`Paid at Paystack with no subscription here: ${unpaidOut.length}`);
    for (const line of unpaidOut) console.log(`  ${line}`);
    return failedPages ? 1 : 0;
  } finally {
    await client.close();
  }
}

if (require.main === module) main().then((code) => process.exit(code ?? 0), (e) => { console.error(e?.message ?? e); process.exit(1); });
