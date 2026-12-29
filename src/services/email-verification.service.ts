import config from '../utils/config';

/** Days an older unverified account may keep using the app after EMAIL_VERIFICATION_START. */
export const VERIFICATION_GRACE_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
// Only customer accounts must verify (staff accounts are made by hand)
const MUST_VERIFY_ROLES = ['user', 'affiliate'];

export function emailIsVerified(auth: any): boolean {
  const entry = (auth?.verifications ?? []).find((v: any) => v?.type === 'email' && v?.value === auth?.email);
  return entry?.verifiedOn instanceof Date;
}

/** The general deadline for accounts made before the rule (EMAIL_VERIFICATION_START + 7 days). */
export function generalDeadline(): Date {
  const start = new Date(config.emailVerificationStart);
  const base = Number.isNaN(start.getTime()) ? new Date('2027-01-01T00:00:00Z') : start;
  return new Date(base.getTime() + VERIFICATION_GRACE_DAYS * DAY_MS);
}

/**
 * From when the app is locked for this account until its email is verified; null = never locked
 * (verified, a staff account, or an active plan: paying users are never locked out).
 */
export function verifyEmailBy(auth: any, hasActivePlan: boolean): Date | null {
  if (!auth || emailIsVerified(auth) || hasActivePlan) return null;
  if (!MUST_VERIFY_ROLES.includes(String(auth.role))) return null;
  return auth.verifyEmailBy instanceof Date ? auth.verifyEmailBy : generalDeadline();
}

export function isLockedForVerification(auth: any, hasActivePlan: boolean, now = Date.now()): boolean {
  const by = verifyEmailBy(auth, hasActivePlan);
  return by !== null && now >= by.getTime();
}
