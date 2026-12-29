import MiddleModel, { IMiddle, MIDDLE_TYPES } from '../infrastructure/mongodb/models/middle.model';
import config from '../utils/config';
import logger from '../utils/logger';
import { formatArbitragesForWebView } from '../utils/helpers';
import { applyAlternatives } from './access.service';

/**
 * Middle bets: an over bet and an under bet on two different lines of the same number (a total, or the home
 * team's winning margin). Kept in their own collection with the same rules as arbitrages:
 *   status -1 expired, 0 hidden, 1 visible, 2 hidden by an admin (never updated again)
 *   history of earlier odds, exclusion rules, sport switches, expiry by comparedBookmakers, and a stale job.
 * Only positive and negative middles are accepted. No Telegram or push.
 *
 * Live updates use their own socket events, so pages that only show arbitrages never get a middle:
 *   "middles:<sport>-<gametype>" and "middles:all-<gametype>"
 *   { status: "new" | "update", data: { middleId, sport, gameType } }   or   { status: "remove", data: [middleId, ...] }
 */

type Emitter = { emit: (event: string, payload: unknown) => unknown };
type ExpiringMiddle = { _id: unknown; middleId: string; sport: string; gameType: string };

export const MIDDLE_ROOM = (room: string) => `middles:${room.toLowerCase()}`;
export const middleRef = (m: any) => ({ middleId: m.middleId, sport: m.sport, gameType: m.gameType });

const finite = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
const finiteOrNull = (v: unknown) => v === null || v === undefined || finite(v);

/**
 * Why one middle of a batch cannot be saved, or null when it can.
 * The batch's own matchId, sport and gameType must match: the list is the complete one for that match.
 */
export function middleError(m: any, batch: { matchId: string; sport: string; gameType: string }): string | null {
  if (!m || typeof m !== 'object') return 'not an object';
  if (typeof m.middleId !== 'string' || !m.middleId) return 'middleId is required';
  if (typeof m.hash !== 'string' || !m.hash) return 'hash is required';
  if (!MIDDLE_TYPES.includes(m.middleType)) {
    return `middleType must be "positive" or "negative", got ${JSON.stringify(m.middleType ?? null)}`;
  }
  if (m.matchId !== undefined && m.matchId !== batch.matchId) return `matchId ${JSON.stringify(m.matchId)} is not the batch's matchId`;
  if (m.sport !== undefined && m.sport !== batch.sport) return `sport ${JSON.stringify(m.sport)} is not the batch's sport`;
  if (m.gameType !== undefined && String(m.gameType).toLowerCase() !== String(batch.gameType).toLowerCase()) return `gameType ${JSON.stringify(m.gameType)} is not the batch's gameType`;
  if (m.variable !== 'total' && m.variable !== 'home_margin') return 'variable must be "total" or "home_margin"';
  if (!finite(m.overLine) || !finite(m.underLine)) return 'overLine and underLine must be numbers';
  if (!(m.overLine < m.underLine)) return `overLine (${m.overLine}) must be lower than underLine (${m.underLine})`;
  if (!Array.isArray(m.bookmakers) || m.bookmakers.length !== 2) return 'bookmakers must hold exactly two bets (over first, then under)';
  for (const [i, b] of m.bookmakers.entries()) {
    if (!b || typeof b.bookmaker !== 'string' || !b.bookmaker) return `bookmakers[${i}].bookmaker is required`;
    if (typeof b.marketCode !== 'string' || !b.marketCode) return `bookmakers[${i}].marketCode is required`;
    if (!finite(b.odd) || b.odd <= 1) return `bookmakers[${i}].odd must be a decimal odd above 1`;
  }
  if (!finite(m.startAt)) return 'startAt must be a number (unix seconds)';
  if (!finite(m.profitMissPercent) || !finite(m.profitMiddlePercent)) return 'profitMissPercent and profitMiddlePercent must be numbers';
  if (!finiteOrNull(m.middleProbabilityPercent) || !finiteOrNull(m.expectedValuePercent)) return 'middleProbabilityPercent and expectedValuePercent must be numbers or null';
  if (m.values !== undefined && (!Array.isArray(m.values) || !m.values.every(finite))) return 'values must be a list of numbers';
  if (m.stakesPercent !== undefined && (!Array.isArray(m.stakesPercent) || !m.stakesPercent.every(finite))) return 'stakesPercent must be a list of numbers';
  if (m.scenarios !== undefined && !Array.isArray(m.scenarios)) return 'scenarios must be a list';
  return null;
}

/**
 * The exclusion rules of arbitrages, read for a middle: "arbId" is the middleId, "marketCode" matches either
 * bet's market code, "bookmaker" either bet's bookmaker; the other keys (scanId, sport, matchId, gameType) as is.
 */
export function middleMatchesRule(m: any, rule: any): boolean {
  if (!rule || typeof rule !== 'object') return false;
  const books: any[] = Array.isArray(m?.bookmakers) ? m.bookmakers : [];
  for (const key of Object.keys(rule)) {
    const value = rule[key];
    if (value === 'any') continue;
    if (key === 'bookmaker') { if (!books.some((b) => b?.bookmaker === value)) return false; }
    else if (key === 'marketCode') { if (!books.some((b) => b?.marketCode === value)) return false; }
    else if (key === 'arbId') { if (m?.middleId !== value) return false; }
    else if (m?.[key] !== value) return false;
  }
  return true;
}

export const filterMiddleList = (middles: any[], rules: any[]) => {
  const valid: any[] = [];
  const rejected: any[] = [];
  for (const m of middles) (rules.some((r) => middleMatchesRule(m, r)) ? rejected : valid).push(m);
  return { valid, rejected };
};

/** Active middles of one match, with their bookmakers (for expiry after a scan). */
export const activeMiddlesOf = (filter: Record<string, unknown>) =>
  MiddleModel.find({ ...filter, status: 1 }).select('_id middleId sport gameType bookmakers').lean<any[]>();

/** Middles for the lists, without their history (it can be long). */
export const findMiddles = (filter: Record<string, unknown>) =>
  MiddleModel.find(filter).select('-history').sort({ startAt: 1 }).lean<any[]>();

export const findMiddlesWithHistory = (filter: Record<string, unknown>) => MiddleModel.find(filter).lean<any[]>();

/**
 * Mark middles expired (status -1) and tell the browsers to remove them.
 * Used by the scanner's expiry (post-middles) and by the stale job, so both behave the same.
 */
export async function expireAndAnnounceMiddles(io: Emitter, middles: ExpiringMiddle[], extra: Record<string, unknown> = {}): Promise<number> {
  if (middles.length === 0) return 0;
  const result = await MiddleModel.updateMany(
    { _id: { $in: middles.map((m) => m._id) }, status: 1 }, // never touch hidden (0) or admin-hidden (2) ones
    { $set: { status: -1, ...extra } }
  ).exec();
  const rooms = new Map<string, string[]>();
  const add = (room: string, id: string) => rooms.set(room, [...(rooms.get(room) ?? []), id]);
  for (const m of middles) {
    add(`${m.sport}-${m.gameType}`, m.middleId);
    add(`All-${m.gameType}`, m.middleId);
  }
  for (const [room, ids] of rooms) io.emit(MIDDLE_ROOM(room), { status: 'remove', data: ids });
  return result.modifiedCount;
}

export type MiddleBatchResult = {
  created: number; updated: number; unchanged: number; ignored: number; excluded: number; expired: number;
  rejected: number; failed: number; errors: { middleId: string | null; error: string }[];
};

/**
 * Saves the complete list of middles of one match (POST /v1/bot/post-middles).
 *   rules:   the active exclusion rules (status 1)
 *   sportOn: false when the sport is off for everyone: middles are saved, but no live updates
 * Active middles of the match that are not in the list (or are now excluded) expire, but only those whose
 * bookmakers were all compared in this scan.
 */
export async function saveMiddleBatch(batch: any, io: Emitter, rules: any[], sportOn: boolean): Promise<MiddleBatchResult> {
  const { matchId, sport, gameType, scanId } = batch;
  const counts: MiddleBatchResult = { created: 0, updated: 0, unchanged: 0, ignored: 0, excluded: 0, expired: 0, rejected: 0, failed: 0, errors: [] };

  // 1. Check each middle: a bad one is reported and skipped, the others are still saved
  const accepted: any[] = [];
  for (const m of batch.middles as any[]) {
    const error = middleError(m, batch);
    if (error) {
      counts.rejected++;
      counts.errors.push({ middleId: typeof m?.middleId === 'string' ? m.middleId : null, error });
      continue;
    }
    accepted.push({ ...m, matchId, sport, gameType, scanId: m.scanId || scanId });
  }

  // 2. Exclusion rules (the arbitrage ones)
  const { valid, rejected } = filterMiddleList(accepted, rules);
  counts.excluded = rejected.length;

  // 3. Existing middles of this batch: one query
  const ids = Array.from(new Set(valid.map((m) => m.middleId)));
  const existing = ids.length ? await MiddleModel.find({ middleId: { $in: ids } }).lean<any[]>() : [];
  const byId = new Map<string, any>();
  for (const found of existing) byId.set(found.middleId, found);

  const live = (status: 'new' | 'update', m: any) => {
    if (!sportOn) return;
    io.emit(MIDDLE_ROOM(`${sport}-${gameType}`), { status, data: middleRef(m) });
    io.emit(MIDDLE_ROOM(`All-${gameType}`), { status, data: middleRef(m) });
  };

  // 4. Create or update
  for (const m of valid) {
    try {
      const found = byId.get(m.middleId);
      const fields = {
        hash: m.hash, middleType: m.middleType, matchId, sport, gameType,
        lastScanId: scanId || m.scanId, tournament: m.tournament ?? '', startAt: m.startAt,
        lastScannedAt: finite(m.lastScannedAt) ? m.lastScannedAt : Math.floor(Date.now() / 1000),
        variable: m.variable, overLine: m.overLine, underLine: m.underLine,
        values: m.values ?? [], bookmakers: m.bookmakers, stakesPercent: m.stakesPercent ?? [],
        profitMissPercent: m.profitMissPercent, profitMiddlePercent: m.profitMiddlePercent,
        middleProbabilityPercent: m.middleProbabilityPercent ?? null, expectedValuePercent: m.expectedValuePercent ?? null,
        scenarios: m.scenarios ?? [], bookingCodes: m.bookingCodes ?? {},
      };
      if (!found) {
        const created = await MiddleModel.create({
          ...fields, middleId: m.middleId, scanId: m.scanId,
          firstScannedAt: finite(m.firstScannedAt) ? m.firstScannedAt : fields.lastScannedAt,
          history: [], verified: 0, status: 1,
        });
        byId.set(m.middleId, created.toObject()); // the same middleId twice in a batch is created once
        counts.created++;
        live('new', created);
        continue;
      }
      if (found.status === 2) { counts.ignored++; continue; } // hidden by an admin
      if (found.status === 1 && found.hash === m.hash) {
        // Same odds, still active: only note that it was seen again (updatedAt moves, so the stale job keeps it)
        await MiddleModel.updateOne({ _id: found._id }, { $set: { lastScannedAt: fields.lastScannedAt, lastScanId: fields.lastScanId } });
        counts.unchanged++;
        continue;
      }
      const previous = {
        scannedAt: found.lastScannedAt, scanId: found.lastScanId, bookmakers: found.bookmakers,
        middleType: found.middleType, profitMissPercent: found.profitMissPercent, profitMiddlePercent: found.profitMiddlePercent,
        middleProbabilityPercent: found.middleProbabilityPercent, expectedValuePercent: found.expectedValuePercent,
        stakesPercent: found.stakesPercent, overLine: found.overLine, underLine: found.underLine,
      };
      const updated = await MiddleModel.findOneAndUpdate(
        { _id: found._id, status: { $ne: 2 } },
        { $set: { ...fields, status: 1 }, $push: { history: previous } },
        { new: true }
      ).lean();
      if (!updated) { counts.ignored++; continue; }
      byId.set(m.middleId, updated);
      counts.updated++;
      live('update', updated);
    } catch (err: any) {
      counts.failed++;
      counts.errors.push({ middleId: m.middleId, error: 'could not be saved' });
      logger.error(`postMiddles: ${m.middleId} of match ${matchId} failed: ${err?.message ?? err}`);
    }
  }

  // 5. Expire active middles of this match that are no longer found, or are now excluded
  const keep = new Set(valid.map((m) => m.middleId));
  const compared = new Set((Array.isArray(batch.comparedBookmakers) ? batch.comparedBookmakers : []).map((b: string) => String(b).toLowerCase()));
  const stillActive = await activeMiddlesOf({ matchId, sport, gameType });
  const gone = stillActive.filter((m) =>
    !keep.has(m.middleId) && (m.bookmakers ?? []).every((b: any) => compared.has(String(b.bookmaker).toLowerCase()))
  );
  counts.expired = await expireAndAnnounceMiddles(io, gone, { lastScanId: scanId });
  return counts;
}

// ---- Stale job: same limits as arbitrages (ARB_STALE_PREMATCH_MINUTES / ARB_STALE_LIVE_MINUTES)
const spellings = (type: string) => [type, type[0].toUpperCase() + type.slice(1), type.toUpperCase()];

export async function expireStaleMiddles(io: Emitter, now = new Date(), limits = config.arbStale) {
  const done: Record<string, number> = {};
  for (const [type, minutes] of [['prematch', limits.prematchMinutes], ['live', limits.liveMinutes]] as const) {
    const before = new Date(now.getTime() - minutes * 60_000);
    const stale = await MiddleModel.find({ status: 1, gameType: { $in: spellings(type) }, updatedAt: { $lt: before } })
      .select('_id middleId sport gameType').limit(5000).lean<ExpiringMiddle[]>();
    const expired = await expireAndAnnounceMiddles(io, stale);
    if (expired > 0) logger.info(`Stale middles: expired ${expired} ${type} (not seen for ${minutes} min)`);
    done[type] = expired;
  }
  return done;
}

/** First run 5 minutes after start, then every minute (runs never overlap). */
export function startStaleMiddleJob(io: Emitter) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try { await expireStaleMiddles(io); }
    catch (error: any) { logger.error(`Stale middle job failed: ${error?.message ?? error}`); }
    finally { running = false; }
  };
  setTimeout(() => { tick(); setInterval(tick, 60_000); }, 5 * 60_000);
}

/** Admin: apply exclusion rules to the active middles (status 2). Returns how many were hidden. */
export async function applyExclusionRulesToMiddles(rules: any[]): Promise<number> {
  const active = await MiddleModel.find({ status: 1 }).select('_id middleId matchId sport gameType scanId bookmakers').lean<any[]>();
  const { rejected } = filterMiddleList(active, rules);
  if (!rejected.length) return 0;
  const result = await MiddleModel.updateMany({ _id: { $in: rejected.map((m) => m._id) }, status: 1 }, { $set: { status: 2 } });
  return result.modifiedCount;
}

// ---- For the website

/**
 * Middles as the page shows them. Each bet gets its market name from its own market code (the two codes
 * differ), its bookmaker's proper name, icon and link, like arbitrages. Null estimates stay null ("unknown").
 */
export function formatMiddlesForWebView(middles: any[], definitions: Record<string, any>, timezone?: string) {
  return middles.map((raw) => {
    const m = JSON.parse(JSON.stringify(raw));
    // reuse the arbitrage formatting for the date and bookmakers (marketCode is only used for the top-level name)
    const [shaped] = formatArbitragesForWebView([{ ...m, arbId: `middle ${m.middleId}`, arbPercentage: 0, marketCode: m.bookmakers?.[0]?.marketCode }], definitions, timezone);
    delete shaped.arbId;
    delete shaped.arbPercentage;
    delete shaped.marketCode;
    delete shaped.market;
    shaped.bookmakers = shaped.bookmakers.map((b: any) => ({ ...b, marketName: definitions?.[b.marketCode]?.name ?? b.marketCode }));
    return shaped;
  });
}

/** Visitors see the figures but not the match, odds or links (as for arbitrages). */
export const anonymizeMiddles = (middles: any[]) =>
  middles.map((m) => ({
    ...m,
    matchId: 'xxxxx', // holds the team names
    tournament: 'xxxxx > xxxxx',
    startAt: 'xxxx',
    bookmakers: (m.bookmakers ?? []).map((b: any) => ({
      ...b, home: 'xxxxxx', away: 'xxxxxx', teams: 'xxxxxx vs xxxxxx', odd: 'xx', link: '#',
      odds: Object.fromEntries(Object.keys(b.odds ?? {}).map((k) => [k, 'xx'])),
      player: b.player ? { ...b.player, name: 'xxxxxx' } : undefined,
    })),
    bookingCodes: {},
  }));

/**
 * The 1XBet-group alternatives of arbitrages, for middles: two middles of the same match are one opportunity only
 * when both bets have the same market codes and lines. The arbitrage function is used unchanged, with a key in
 * marketCode that holds the codes and lines of both bets.
 */
export function applyMiddleAlternatives(middles: any[], aliases: Record<string, string>) {
  const keyed = middles.map((m) => ({
    ...m,
    marketCode: `${m.bookmakers?.[0]?.marketCode}@${m.overLine}|${m.bookmakers?.[1]?.marketCode}@${m.underLine}`,
  }));
  return applyAlternatives(keyed, aliases).map(({ marketCode, ...m }: any) => m);
}

/** Sort: expected value, best first, unknown last; then the start time. */
export const sortMiddles = (middles: any[]) =>
  [...middles].sort((a, b) => {
    const ea = finite(a.expectedValuePercent) ? a.expectedValuePercent : null;
    const eb = finite(b.expectedValuePercent) ? b.expectedValuePercent : null;
    if (ea === null && eb !== null) return 1;
    if (eb === null && ea !== null) return -1;
    if (ea !== null && eb !== null && ea !== eb) return eb - ea;
    return (Number(a.startAtTimestamp ?? a.startAt) || 0) - (Number(b.startAtTimestamp ?? b.startAt) || 0);
  });

export type { IMiddle };
