/**
 * Where a user came from before signing up: the first visit the browser remembered (utm_* tags of the link,
 * the referring site, the first page). Saved once on the account (authentication.referral.firstTouch), never
 * by the user. It is only what the browser reported, so it is a marketing hint, not a proof.
 */
export type FirstTouch = {
  source: string | null;    // utm_source, e.g. "facebook", "telegram"
  medium: string | null;    // utm_medium, e.g. "cpc", "social", "email"
  campaign: string | null;  // utm_campaign
  referrer: string | null;  // the referring site, host only, e.g. "google.com"
  landingPage: string | null;
  at: Date | null;          // when the first visit happened
};

export const SOURCES = ['user', 'ads', 'social', 'search', 'email', 'referral', 'direct', 'unknown'] as const;

const text = (v: unknown, max: number) =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;

/** Keep only short, known fields from what the browser sent. */
export function sanitizeFirstTouch(input: any): FirstTouch | null {
  if (!input || typeof input !== 'object') return null;
  let referrer = text(input.referrer, 200);
  if (referrer) {
    try { referrer = new URL(referrer.includes('://') ? referrer : `https://${referrer}`).hostname.replace(/^www\./, ''); }
    catch { referrer = null; }
  }
  const at = input.at ? new Date(input.at) : null;
  const ft: FirstTouch = {
    source: text(input.source, 60)?.toLowerCase() ?? null,
    medium: text(input.medium, 60)?.toLowerCase() ?? null,
    campaign: text(input.campaign, 100),
    referrer,
    landingPage: text(input.landingPage, 200),
    at: at && !isNaN(at.getTime()) && at.getTime() <= Date.now() + 60_000 ? at : null,
  };
  return Object.values(ft).some((v) => v !== null) ? ft : null;
}

const SOCIAL = /(^|\.)(facebook|fb|instagram|t\.co|twitter|x|tiktok|telegram|t\.me|whatsapp|wa\.me|youtube|youtu\.be|linkedin|snapchat|reddit|threads|pinterest)\./;
const SOCIAL_NAMES = /^(facebook|fb|instagram|twitter|x|tiktok|telegram|whatsapp|youtube|linkedin|snapchat|reddit|threads|pinterest)$/;
const SEARCH = /(^|\.)(google|bing|yahoo|duckduckgo|yandex|baidu|ecosia|brave)\./;
const EMAIL = /(^|\.)(mail\.google|outlook|mail\.yahoo|mail)\./;

/** One word for reports: how this user found the site. */
export function classifySource(ft: FirstTouch | null, invited: boolean): (typeof SOURCES)[number] {
  if (invited) return 'user';
  if (!ft) return 'unknown';
  const medium = ft.medium ?? '';
  const source = ft.source ?? '';
  const host = ft.referrer ? `${ft.referrer}.` : '';
  if (/^(cpc|ppc|paid|ads?|paid[_-]?social|display|banner|sponsored)$/.test(medium)) return 'ads';
  if (medium === 'email' || source === 'email' || source === 'newsletter') return 'email';
  if (/^(social|social[_-]?media|bot|organic[_-]?social)$/.test(medium) || SOCIAL_NAMES.test(source)) return 'social';
  if (source === 'google' || source === 'bing' || medium === 'organic') return 'search';
  if (host) {
    if (EMAIL.test(host)) return 'email'; // before search: mail.google.com is email, not Google search
    if (SEARCH.test(host)) return 'search';
    if (SOCIAL.test(host)) return 'social';
    return 'referral'; // another website linked to us
  }
  if (source) return 'referral';
  return 'direct'; // typed the address, a bookmark, or an app that hides where it came from
}
