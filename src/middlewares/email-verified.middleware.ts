import { NextFunction, Response } from 'express';
import mongoose from 'mongoose';
import SubscriptionService from '../services/subscription.service';
import { emailIsVerified, isLockedForVerification } from '../services/email-verification.service';
import logger from '../utils/logger';

// What a locked account may still do on the user routes: see and fix its profile (a mistyped address is
// changed there) and finish a payment that was already started
const OPEN_WHEN_LOCKED: { method: string; path: RegExp }[] = [
  { method: 'GET', path: /^\/profile\/?$/ },
  { method: 'POST', path: /^\/update-profile\/?$/ },
  { method: 'POST', path: /^\/payments\/[^/]+\/confirm\/?$/ },
];

/**
 * After `authenticateUserToken`: refuses the request while the account must verify its email and has not.
 * The website shows the "Verify your email" screen for the same rule (status.verifyBy in the login token).
 */
export const requireVerifiedEmail = async (req: any, res: Response, next: NextFunction) => {
  try {
    const auth = req.auth;
    if (!auth || emailIsVerified(auth)) return next();
    if (OPEN_WHEN_LOCKED.some((o) => o.method === req.method && o.path.test(req.path))) return next();
    // Not locked yet (still within the grace days): no need to look at plans
    if (!isLockedForVerification(auth, false)) return next();
    const plans = await new SubscriptionService().getActiveSubscription({ authId: new mongoose.Types.ObjectId(String(auth._id)), status: 1 } as any);
    if (!isLockedForVerification(auth, (plans?.length ?? 0) > 0)) return next();
    return res.status(403).json({
      status: false,
      code: 'EMAIL_NOT_VERIFIED',
      message: 'Please verify your email address to continue. Open the verification email we sent you, or ask for a new one.',
    });
  } catch (error) {
    // A failure of this check must not lock anyone out
    logger.error(`Email verification check failed: ${error}`);
    return next();
  }
};
