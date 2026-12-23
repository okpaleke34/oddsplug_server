import mongoose from 'mongoose';
import crypto from 'crypto';
import AuthenticationModel from '../infrastructure/mongodb/models/authentication.model';
import SubscriptionModel from '../infrastructure/mongodb/models/subscription.model';
import logger from '../utils/logger';

/**
 * Referrals use the `referral` field that already exists on `authentications`:
 *   myReferralCode  this user's own code, shared as a link
 *   referralCode    the code of the user who invited them (set at registration)
 *   referralSource  'user' when they came from someone's link
 *   rewardedAt / rewardDays  set when the inviter has been paid for this user (so it happens once)
 */
export const REFERRAL = {
  rewardDays: 7,          // free days the inviter gets when a friend pays for the first time
  maxRewardedFriends: 20, // most friends that can earn the inviter days (stops abuse)
  siteUrl: 'https://oddsplug.com',
};

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O/1/I/L, easy to read out loud
const newCode = () => Array.from(crypto.randomBytes(8), (b) => ALPHABET[b % ALPHABET.length]).join('');
export const normalizeCode = (code: unknown) => (typeof code === 'string' ? code.trim().toUpperCase().slice(0, 16) : '');

export default class ReferralService {
  /** A code nobody else has. */
  async uniqueCode(): Promise<string> {
    for (let i = 0; i < 10; i++) {
      const code = newCode();
      if (!(await AuthenticationModel.exists({ 'referral.myReferralCode': code }))) return code;
    }
    throw new Error('Could not make a unique referral code');
  }

  /** The `referral` value for a new account; `inviterCode` is what came with the sign up link (may be empty or wrong). */
  async forNewUser(inviterCode: unknown) {
    const myReferralCode = await this.uniqueCode();
    const code = normalizeCode(inviterCode);
    const inviter = code ? await AuthenticationModel.exists({ 'referral.myReferralCode': code }) : null;
    return {
      myReferralCode,
      referralCode: inviter ? code : null,
      affiliateUsed: null,
      referralSource: inviter ? 'user' : null,
    };
  }

  /** The user's code; older accounts get one the first time they ask. */
  async ensureCode(authId: any): Promise<string> {
    const auth: any = await AuthenticationModel.findById(authId).select('referral').lean();
    if (auth?.referral?.myReferralCode) return auth.referral.myReferralCode;
    const code = await this.uniqueCode();
    const referral = { referralCode: null, affiliateUsed: null, referralSource: null, ...(auth?.referral ?? {}), myReferralCode: code };
    await AuthenticationModel.updateOne({ _id: authId }, { $set: { referral } });
    return code;
  }

  /** Numbers and the latest friends for the dashboard box. */
  async overview(authId: any) {
    const code = await this.ensureCode(authId);
    const friends: any[] = await AuthenticationModel.find({ 'referral.referralCode': code })
      .select('username createdAt referral.rewardedAt')
      .sort({ createdAt: -1 })
      .limit(200)
      .lean();
    const paid = friends.filter((f) => f.referral?.rewardedAt).length;
    return {
      code,
      link: `${REFERRAL.siteUrl}/register?ref=${code}`,
      rewardDays: REFERRAL.rewardDays,
      maxRewardedFriends: REFERRAL.maxRewardedFriends,
      signedUp: friends.length,
      paid,
      daysEarned: paid * REFERRAL.rewardDays,
      recent: friends.slice(0, 5).map((f) => ({
        name: `${String(f.username ?? '').slice(0, 2)}***`, // never show a full username
        joinedAt: f.createdAt,
        paid: !!f.referral?.rewardedAt,
      })),
    };
  }

  /**
   * Call after a successful payment. The first paid plan of an invited user gives their inviter free days, once.
   * Never throws: a failure here must not hurt the payment.
   */
  async rewardInviter(invitedAuthId: any, subscription: { _id?: any; planId: any; currency: string; amount: number; status: number }) {
    try {
      if (subscription.status !== 1 || !(Number(subscription.amount) > 0)) return null;
      const invited: any = await AuthenticationModel.findById(invitedAuthId).select('referral username').lean();
      const code = invited?.referral?.referralCode;
      if (!code || invited.referral.rewardedAt) return null;

      const inviter: any = await AuthenticationModel.findOne({ 'referral.myReferralCode': code }).select('_id username').lean();
      if (!inviter || String(inviter._id) === String(invitedAuthId)) return null;

      // only the first paid plan counts
      const earlier = await SubscriptionModel.countDocuments({
        authId: new mongoose.Types.ObjectId(String(invitedAuthId)),
        status: 1,
        amount: { $gt: 0 },
        paymentMethod: { $ne: 'referral' },
        ...(subscription._id ? { _id: { $ne: subscription._id } } : {}),
      });
      if (earlier > 0) return null;

      const rewarded = await AuthenticationModel.countDocuments({ 'referral.referralCode': code, 'referral.rewardedAt': { $exists: true } });
      if (rewarded >= REFERRAL.maxRewardedFriends) return null;

      // claim it: only one request can flip rewardedAt from missing to set
      const claim = await AuthenticationModel.updateOne(
        { _id: invitedAuthId, 'referral.rewardedAt': { $exists: false } },
        { $set: { 'referral.rewardedAt': new Date(), 'referral.rewardDays': REFERRAL.rewardDays } }
      );
      if (claim.modifiedCount !== 1) return null;

      await this.giveDays(inviter._id, REFERRAL.rewardDays, subscription);
      logger.info(`Referral: ${inviter.username} got ${REFERRAL.rewardDays} free days for ${invited.username}`);
      return { inviter: inviter.username as string, days: REFERRAL.rewardDays };
    } catch (error: any) {
      logger.error(`Referral reward failed: ${error?.message ?? error}`);
      return null;
    }
  }

  /** Add days to the plan that is running, or start a free one now when there is none. */
  private async giveDays(authId: any, days: number, from: { planId: any; currency: string }) {
    const now = new Date();
    const running: any = await SubscriptionModel.findOne({ authId, status: 1, endDate: { $gte: now } }).sort({ endDate: -1 });
    if (running) {
      const end = new Date(running.endDate);
      end.setDate(end.getDate() + days);
      running.endDate = end;
      await running.save();
      return;
    }
    const end = new Date(now);
    end.setDate(end.getDate() + days);
    await SubscriptionModel.create({
      authId, planId: from.planId, amount: 0, currency: from.currency,
      startDate: now, endDate: end, paymentDate: now,
      paymentMethod: 'referral', transactionId: `referral-${crypto.randomBytes(6).toString('hex')}`, status: 1,
    });
  }
}
