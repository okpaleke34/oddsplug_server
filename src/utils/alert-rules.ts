import crypto from 'crypto';

/**
 * Push alert rules. A user can keep a few rules ("Football, live, 3% or more, only Bet9ja and MSport").
 * A device is notified about an arbitrage when ANY active rule matches it.
 */
export const MAX_ALERT_RULES = 5;

export type AlertRule = {
  id: string;
  name: string;
  active: boolean;
  minProfit: number;            // arbitrage % must be at or above this
  sports: string[];             // empty = every sport
  bookmakers: string[];         // empty = any; otherwise EVERY bookmaker in the arbitrage must be in this list
  gameType: 'both' | 'prematch' | 'live';
  startsWithinHours: number | null; // prematch only: kick-off within N hours; null = any
  quietFrom: number | null;     // hour 0-23 in the user's timezone; both null = no quiet hours
  quietTo: number | null;
  maxPerHour: number | null;    // null = no limit
};

export type AlertArbitrage = {
  arbPercentage: number;
  sport: string;
  gameType: string;
  startAt?: number | string;    // unix seconds
  bookmakers: { bookmaker: string }[];
};

const num = (v: any, min: number, max: number): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.min(max, Math.max(min, n));
};

const strList = (v: any): string[] =>
  Array.isArray(v) ? Array.from(new Set(v.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()))).slice(0, 100) : [];

/** Clean what the browser sent. Throws a readable message when it is not acceptable. */
export const sanitizeAlertRules = (input: any): AlertRule[] => {
  if (!Array.isArray(input)) throw new Error('Alert rules must be a list');
  if (input.length > MAX_ALERT_RULES) throw new Error(`You can keep at most ${MAX_ALERT_RULES} alert rules`);
  return input.map((raw, i) => {
    const minProfit = num(raw?.minProfit, 0, 99);
    if (minProfit === null) throw new Error(`Rule ${i + 1}: enter the minimum profit %`);
    const gameType = ['prematch', 'live'].includes(raw?.gameType) ? raw.gameType : 'both';
    const quietFrom = num(raw?.quietFrom, 0, 23);
    const quietTo = num(raw?.quietTo, 0, 23);
    const hasQuiet = quietFrom !== null && quietTo !== null && quietFrom !== quietTo;
    const name = typeof raw?.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 40) : `Rule ${i + 1}`;
    return {
      id: typeof raw?.id === 'string' && /^[a-f0-9]{8,32}$/.test(raw.id) ? raw.id : crypto.randomBytes(6).toString('hex'),
      name,
      active: raw?.active !== false,
      minProfit,
      sports: strList(raw?.sports),
      bookmakers: strList(raw?.bookmakers),
      gameType,
      startsWithinHours: gameType === 'live' ? null : num(raw?.startsWithinHours, 1, 720),
      quietFrom: hasQuiet ? quietFrom : null,
      quietTo: hasQuiet ? quietTo : null,
      maxPerHour: num(raw?.maxPerHour, 1, 100),
    };
  });
};

const hourIn = (timezone: string, nowMs: number): number => {
  try {
    const h = new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone: timezone }).format(new Date(nowMs));
    return Number(h);
  } catch {
    return new Date(nowMs).getUTCHours();
  }
};

/** Does this one rule want this arbitrage? (Does not look at maxPerHour; that is counted when sending.) */
export const ruleMatches = (rule: AlertRule, arb: AlertArbitrage, timezone: string, nowMs = Date.now()): boolean => {
  if (!rule.active) return false;
  if (!(arb.arbPercentage >= rule.minProfit)) return false;

  const lc = (s: string) => s.toLowerCase();
  if (rule.sports.length && !rule.sports.map(lc).includes(lc(arb.sport))) return false;

  const type = lc(arb.gameType || '');
  if (rule.gameType !== 'both' && rule.gameType !== type) return false;

  if (rule.bookmakers.length) {
    const wanted = new Set(rule.bookmakers.map(lc));
    if (!arb.bookmakers.every((b) => wanted.has(lc(b.bookmaker)))) return false;
  }

  if (rule.startsWithinHours !== null && type !== 'live') {
    const start = Number(arb.startAt);
    if (Number.isFinite(start) && start > 0) {
      const hoursAway = (start * 1000 - nowMs) / 3600000;
      if (hoursAway > rule.startsWithinHours) return false;
    }
  }

  if (rule.quietFrom !== null && rule.quietTo !== null) {
    const h = hourIn(timezone, nowMs);
    const inQuiet = rule.quietFrom < rule.quietTo
      ? h >= rule.quietFrom && h < rule.quietTo
      : h >= rule.quietFrom || h < rule.quietTo; // crosses midnight, e.g. 22 -> 7
    if (inQuiet) return false;
  }
  return true;
};

// pushes sent in the last hour for each user+rule (kept in memory; restarts reset it)
const sent = new Map<string, number[]>();

/** Returns true (and counts it) when the rule is still under its hourly limit. */
export const takeHourlySlot = (key: string, maxPerHour: number | null, nowMs = Date.now()): boolean => {
  if (maxPerHour === null) return true;
  const recent = (sent.get(key) ?? []).filter((t) => nowMs - t < 3600000);
  if (recent.length >= maxPerHour) {
    sent.set(key, recent);
    return false;
  }
  recent.push(nowMs);
  sent.set(key, recent);
  return true;
};
