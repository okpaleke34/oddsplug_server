import db from '../infrastructure/index';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { ISubscription,ISubscriptionOptional } from '../infrastructure/mongodb/models/subscription.model';
import { IPlan,IPlanOptional } from '../infrastructure/mongodb/models/plan.model';
import { IResponse, IUserDTO } from '../types/global';
import { IActiveSubscription } from '../utils/types';


export default class SubscriptionService {

  public async createSubscription(subscription: ISubscriptionOptional): Promise<ISubscription> {
    return db.subscription.create(subscription);
  }

  public async getSubscriptionById(id: string): Promise<ISubscription | null> {
    return db.subscription.findById(id);
  }
  
  public async getSubscription(filter: ISubscriptionOptional): Promise<ISubscription[]> {
    return db.subscription.findSelection(filter);
  }

  public async getAllSubscription(): Promise<ISubscription[]> {
    return db.subscription.findAll();
  }

  public async getSubscriptionHistories(filter: ISubscriptionOptional): Promise<any> {
    const results = await this.getAggregate([
      {
        $match: filter,
      },
      {
        $sort: { createdAt: -1 }, // Sort by createdAt DESC
      },
      { $limit: 20 }, // Limit the result to 20 documents
      {
        $lookup: {
          from: 'plans',  // Plans collection name
          localField: 'planId',
          foreignField: '_id',
          as: 'plan',
        },
      },
      {
        $unwind: {
          path: '$plan',
          preserveNullAndEmptyArrays: true,
        },
      },
    ]);
    return results;
  }

  public async activeSubscriptionCount(): Promise<number> {
    const today = new Date();
    const aggregate = [
      {
        $match: {
          status: 1,
          endDate: { $gte: today }
        }
      },
      { $count: "activeSubscriptionCount" },
      {
        $project: {
          activeSubscriptionCount: { $ifNull: ["$activeSubscriptionCount", 0] }
        }
      }
    ]
    const result = await db.subscription.findByAggregate(aggregate) as any[];
    return result[0]?.activeSubscriptionCount ?? 0;
  }

  public async getAggregate(aggregate: any): Promise<ISubscription[]> {
    return db.subscription.findByAggregate(aggregate);
  }

  /** The running plan (with its start and end), and what the user has paid so far, for the dashboard. */
  public async getDashboardSummary(authId: any): Promise<{ current: any | null; payments: number; paid: Record<string, number> }> {
    const rows = await db.subscription.findByAggregate([
      { $match: { authId: new mongoose.Types.ObjectId(String(authId)), status: 1 } },
      { $sort: { endDate: -1 } },
      { $limit: 200 },
      { $lookup: { from: 'plans', localField: 'planId', foreignField: '_id', as: 'plan' } },
      { $unwind: { path: '$plan', preserveNullAndEmptyArrays: true } },
    ]) as any[];
    const now = new Date();
    const running = rows.find((r) => new Date(r.endDate) >= now);
    const paid: Record<string, number> = {};
    for (const r of rows) paid[r.currency] = (paid[r.currency] ?? 0) + (Number(r.amount) || 0);
    return {
      current: running ? {
        plan: running.plan?.name ?? 'Plan',
        startsAt: running.startDate,
        expiresAt: running.endDate,
        amount: running.amount,
        currency: running.currency,
        paymentMethod: running.paymentMethod,
      } : null,
      payments: rows.filter((r) => r.paymentMethod !== 'referral').length, // free referral days are not payments
      paid,
    };
  }

  public async getActiveSubscription(filter: ISubscriptionOptional): Promise<IActiveSubscription[]> {
    const aggregate = [
      // 1. Filter for this specific user + active status
      {
        $match: filter
      },

      // 2. Only keep subscriptions that have not expired yet
      {
        $match: {
          endDate: { $gte: new Date() }   // active today or in the future
        }
      },

      // 3. Lookup the plan details
      {
        $lookup: {
          from: "plans",
          localField: "planId",
          foreignField: "_id",
          as: "plan"
        }
      },

      // 4. Unwind the plan array (assuming 1-to-1 relationship)
      {
        $unwind: "$plan"
      },

      // 5. Shape the output exactly as requested
      {
        $project: {
          _id: 0,
          name: "$plan.name",          // "Arbitrage 7 days", etc.
          expiresAt: "$endDate"          // the endDate field
        }
      },

      // 6. Optional: sort by expiration date (oldest expiring first)
      {
        $sort: { expire: 1 }
      }
    ]
    const as = await db.subscription.findByAggregate(aggregate) as unknown as IActiveSubscription[];
    return as;
  }


  public async getWeeklyRevenueLastAndThisMonth(): Promise<Record<string, Record<string, number>>> {
    const now = new Date();

    const lastMonthStart = new Date(
      now.getFullYear(),
      now.getMonth() - 1,
      1
    );

    const result = await db.subscription.findByAggregate([
      {
        $match: {
          status: 1,
          createdAt: { $gte: lastMonthStart, $lte: now }
        }
      },
      {
        $project: {
          year: { $year: "$createdAt" },
          month: { $month: "$createdAt" },
          day: { $dayOfMonth: "$createdAt" },
          amount: 1
        }
      },
      {
        $addFields: {
          weekOfMonth: {
            $ceil: { $divide: ["$day", 7] }
          }
        }
      },
      {
        $group: {
          _id: {
            year: "$year",
            month: "$month",
            week: "$weekOfMonth"
          },
          totalAmount: { $sum: "$amount" }
        }
      },
      {
        $group: {
          _id: {
            year: "$_id.year",
            month: "$_id.month"
          },
          weeks: {
            $push: {
              week: "$_id.week",
              total: "$totalAmount"
            }
          }
        }
      },
      {
        $project: {
          month: "$_id.month",
          weeks: 1,
          _id: 0
        }
      },
      { $sort: { month: 1 } }
    ]) as any;

    const output: Record<string, Record<string, number>> = {};

    for (const entry of result) {
      const monthKey = entry.month.toString();

      const weekMap: Record<string, number> = {
        week1: 0,
        week2: 0,
        week3: 0,
        week4: 0,
        week5: 0
      };

      for (const w of entry.weeks) {
        const bucket = Math.min(w.week, 5); // safety cap
        weekMap[`week${bucket}`] += w.total;
      }

      output[monthKey] = weekMap;
    }

    const thisMonthNum = (now.getMonth() + 1).toString();
    const lastMonthNum =
      now.getMonth() === 0 ? "12" : now.getMonth().toString();

    const emptyWeeks = {
      week1: 0,
      week2: 0,
      week3: 0,
      week4: 0,
      week5: 0
    };

    if (!output[thisMonthNum]) output[thisMonthNum] = { ...emptyWeeks };
    if (!output[lastMonthNum]) output[lastMonthNum] = { ...emptyWeeks };

    return {
      [lastMonthNum]: output[lastMonthNum],
      [thisMonthNum]: output[thisMonthNum]
    };
  }

  public async updateSubscription(filter:any, subscription: ISubscriptionOptional): Promise<ISubscription | null> {
    return db.subscription.update(filter, subscription);
  }

  public async deleteSubscription(id: string): Promise<ISubscription | null> {
    return db.subscription.delete(id);
  }


  public async getAllActivePlans(): Promise<IPlan[]> {
    return db.plan.findSelection({status:1});
  }

}