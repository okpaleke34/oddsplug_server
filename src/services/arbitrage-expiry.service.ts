import ArbitrageModel from '../infrastructure/mongodb/models/arbitrage.model';
import config from '../utils/config';
import logger from '../utils/logger';

type Emitter = { emit: (event: string, payload: unknown) => unknown };
type ExpiringArb = { _id: unknown; arbId: string; sport: string; gameType: string };

/**
 * Mark arbitrages expired (status -1) and tell the browsers to remove them.
 * Used by the scanner's own expiry (post-arbitrages) and by the stale job below, so both behave the same.
 * The browser expects { status: "remove", data: [arbId, ...] } on "<sport>-<gameType>" and "all-<gameType>".
 * Sent under "live:<room>" for the current website and under the plain room name for pages opened before it.
 */
export async function expireAndAnnounce(io: Emitter, arbs: ExpiringArb[], extra: Record<string, unknown> = {}): Promise<number> {
  if (arbs.length === 0) return 0;
  const result = await ArbitrageModel.updateMany(
    { _id: { $in: arbs.map((a) => a._id) }, status: 1 }, // never touch hidden (0) or admin-hidden (2) ones
    { $set: { status: -1, ...extra } }
  ).exec();

  const rooms = new Map<string, string[]>();
  const add = (room: string, arbId: string) => {
    const list = rooms.get(room) ?? [];
    list.push(arbId);
    rooms.set(room, list);
  };
  for (const a of arbs) {
    add(`${a.sport}-${a.gameType}`.toLowerCase(), a.arbId);
    add(`All-${a.gameType}`.toLowerCase(), a.arbId);
  }
  for (const [room, arbIds] of rooms) {
    io.emit(room, { status: 'remove', data: arbIds });
    io.emit(`live:${room}`, { status: 'remove', data: arbIds });
  }
  return result.modifiedCount;
}

// gameType is saved as the scanner sends it; accept the usual spellings without a slow case-insensitive search
const spellings = (type: string) => [type, type[0].toUpperCase() + type.slice(1), type.toUpperCase()];

/**
 * Safety net: expire active arbitrages that no scan has touched for a while (judged by updatedAt, which the
 * server sets on every update, also when a scan only confirms an arbitrage is unchanged).
 * Without it an arbitrage stays forever when the scanner stops or sends no comparedBookmakers.
 */
export async function expireStaleArbitrages(io: Emitter, now = new Date(), limits = config.arbStale) {
  const done: Record<string, number> = {};
  for (const [type, minutes] of [['prematch', limits.prematchMinutes], ['live', limits.liveMinutes]] as const) {
    const before = new Date(now.getTime() - minutes * 60_000);
    const stale = await ArbitrageModel.find({ status: 1, gameType: { $in: spellings(type) }, updatedAt: { $lt: before } })
      .select('_id arbId sport gameType')
      .limit(5000)
      .lean<ExpiringArb[]>();
    const expired = await expireAndAnnounce(io, stale);
    if (expired > 0) {
      const sports = Array.from(new Set(stale.map((a) => a.sport))).join(', ');
      logger.info(`Stale arbitrages: expired ${expired} ${type} (not seen for ${minutes} min) in ${sports}`);
    }
    done[type] = expired;
  }
  return done;
}

const START_AFTER_MS = 5 * 60_000; // after a restart, give the scanner time to post again first
const EVERY_MS = 60_000;

/** Starts the stale arbitrage job: first run 5 minutes after start, then every minute (runs never overlap). */
export function startStaleArbitrageJob(io: Emitter) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await expireStaleArbitrages(io);
    } catch (error: any) {
      logger.error(`Stale arbitrage job failed: ${error?.message ?? error}`);
    } finally {
      running = false;
    }
  };
  logger.info(`Stale arbitrage job: prematch after ${config.arbStale.prematchMinutes} min, live after ${config.arbStale.liveMinutes} min`);
  setTimeout(() => {
    tick();
    setInterval(tick, EVERY_MS);
  }, START_AFTER_MS);
}

// ---- Warning when the scanner posts a batch without comparedBookmakers (it can then never expire anything)
const WARN_EVERY_MS = 10 * 60_000;
let missing = { calls: 0, sports: new Set<string>(), lastWarn: 0 };

export function noteMissingComparedBookmakers(sport: string, now = Date.now()) {
  missing.calls++;
  missing.sports.add(String(sport));
  if (now - missing.lastWarn >= WARN_EVERY_MS) {
    logger.warn(
      `post-arbitrages: ${missing.calls} call(s) without comparedBookmakers since the last warning (${Array.from(missing.sports).join(', ')}). ` +
      `The scanner cannot expire their arbitrages; only the stale job will.`
    );
    missing = { calls: 0, sports: new Set(), lastWarn: now };
  }
}
