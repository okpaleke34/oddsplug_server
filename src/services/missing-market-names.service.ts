import MissingMarketName from '../infrastructure/mongodb/models/missing-market-name.model';
import UtilityModel from '../infrastructure/mongodb/models/utility.model';
import { idNameFor } from './sport.service';
import logger from '../utils/logger';

/**
 * Market codes the scanner posts that have no name (utilities > market_definition_<idName>).
 * Counted in memory when the scanner posts and written once a minute in one bulk write, so a post never waits
 * for it. If a write fails the counts stay in memory for the next one.
 */
type Pending = { idName: string; sport: string; marketCode: string; count: number; firstAt: Date; lastAt: Date };
const pending = new Map<string, Pending>(); // key = the record's _id, "<idName>|<marketCode>"
const keyOf = (idName: string, marketCode: string) => `${idName}|${marketCode}`;
const FLUSH_EVERY_MS = 60_000;
let timer: ReturnType<typeof setInterval> | null = null;
let flushing: Promise<void> | null = null;

/** Count the arbitrages of one post whose market code has no name. `definitions` is what the post already read. */
export function noteMarketCodes(sport: unknown, marketCodes: unknown[], definitions: Record<string, unknown> | null) {
  const name = String(sport ?? '').trim();
  if (!name) return;
  const idName = idNameFor(name);
  const now = new Date();
  for (const value of marketCodes) {
    const marketCode = typeof value === 'string' ? value.trim() : '';
    if (!marketCode || definitions?.[marketCode]) continue;
    const key = keyOf(idName, marketCode);
    const entry = pending.get(key) ?? { idName, sport: name, marketCode, count: 0, firstAt: now, lastAt: now };
    entry.count += 1;
    entry.lastAt = now;
    pending.set(key, entry);
  }
  if (pending.size && !timer) {
    timer = setInterval(() => void flushMissingMarketNames(), FLUSH_EVERY_MS);
    timer.unref?.(); // never keeps the process alive
  }
}

/** Write the counts in memory now (also used by tests). */
export function flushMissingMarketNames(): Promise<void> {
  if (flushing) return flushing;
  if (pending.size === 0) return Promise.resolve();
  const batch = [...pending.values()];
  pending.clear();
  flushing = (async () => {
    try {
      await MissingMarketName.bulkWrite(
        batch.map((p) => ({
          updateOne: {
            filter: { _id: keyOf(p.idName, p.marketCode) },
            update: {
              $inc: { count: p.count },
              $set: { idName: p.idName, marketCode: p.marketCode, sport: p.sport, lastSeenAt: p.lastAt },
              $setOnInsert: { firstSeenAt: p.firstAt },
            },
            upsert: true,
          },
        })) as any,
        { ordered: false }
      );
    } catch (error: any) {
      // Unordered: every other write went through. Put back only the ones that failed, so nothing is counted twice.
      // (Two containers inserting the same new code at once: one gets "duplicate key"; its count is written
      // next time, as an update of the record the other one made.) Without per-write errors, put back all.
      const failedIndexes: number[] = (error?.writeErrors ?? error?.result?.getWriteErrors?.() ?? [])
        .map((e: any) => e?.index ?? e?.err?.index)
        .filter((i: unknown): i is number => typeof i === 'number');
      const failed = failedIndexes.length ? [...new Set(failedIndexes)].map((i) => batch[i]).filter(Boolean) : batch;
      const message = String(error?.message ?? error);
      if (!/E11000/.test(message) || failed.length === batch.length) {
        logger.error(`Missing market names: ${failed.length} of ${batch.length} counts not saved, trying again later: ${message}`);
      }
      for (const p of failed) {
        const key = keyOf(p.idName, p.marketCode);
        const newer = pending.get(key);
        pending.set(key, newer
          ? { ...newer, count: newer.count + p.count, firstAt: p.firstAt < newer.firstAt ? p.firstAt : newer.firstAt }
          : p);
      }
    } finally {
      flushing = null;
    }
  })();
  return flushing;
}

/**
 * Codes still without a name, most seen first: saved counts plus those not written yet. A code that has a name
 * now (names added after it was counted) is left out; its count stays in the database.
 */
export async function missingMarketNames() {
  const saved: any[] = await MissingMarketName.find().lean();
  const rows = new Map<string, { idName: string; sport: string; marketCode: string; count: number; lastSeenAt: Date | null }>();
  for (const s of saved) {
    rows.set(keyOf(s.idName, s.marketCode), { idName: s.idName, sport: s.sport, marketCode: s.marketCode, count: s.count ?? 0, lastSeenAt: s.lastSeenAt ?? null });
  }
  for (const p of pending.values()) {
    const key = keyOf(p.idName, p.marketCode);
    const row = rows.get(key);
    if (row) {
      row.count += p.count;
      row.lastSeenAt = p.lastAt;
    } else rows.set(key, { idName: p.idName, sport: p.sport, marketCode: p.marketCode, count: p.count, lastSeenAt: p.lastAt });
  }
  if (rows.size === 0) return [];
  // the names as they are now, read fresh
  const idNames = [...new Set([...rows.values()].map((r) => r.idName))];
  const definitions: any[] = await (UtilityModel as any).find({ name: { $in: idNames.map((id) => `market_definition_${id}`) } }).lean();
  const named = new Map<string, Record<string, unknown>>(
    definitions.map((d) => [String(d.name).replace(/^market_definition_/, ''), d.data && typeof d.data === 'object' ? d.data : {}])
  );
  return [...rows.values()]
    .filter((r) => !named.get(r.idName)?.[r.marketCode])
    .sort((a, b) => b.count - a.count || a.idName.localeCompare(b.idName) || a.marketCode.localeCompare(b.marketCode));
}
