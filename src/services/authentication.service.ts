import db from '../infrastructure/index';
import AuthenticationModel from '../infrastructure/mongodb/models/authentication.model';
import { ActivePlans, fromPlanRows } from './access.service';
import bcrypt from 'bcryptjs';
import { IAuthentication,IAuthenticationOptional } from '../infrastructure/mongodb/models/authentication.model';
import { IResponse, IUserDTO } from '../types/global';


// Latest device of an account (`devices` is a list; older accounts may hold a single object)
export const LAST_DEVICE = { $cond: [{ $isArray: '$devices' }, { $arrayElemAt: ['$devices', -1] }, '$devices'] };

// Country of an account: the text after the last comma of its latest device location ("Lagos, Nigeria")
export const COUNTRY = {
  $let: {
    vars: {
      loc: { $cond: [{ $eq: [{ $type: '$_last.location' }, 'string'] }, { $trim: { input: '$_last.location' } }, ''] },
    },
    in: {
      $let: {
        vars: { last: { $trim: { input: { $arrayElemAt: [{ $split: ['$$loc', ','] }, -1] } } } },
        in: {
          $cond: [
            { $or: [{ $eq: ['$$last', ''] }, { $in: [{ $toLower: '$$last' }, ['anonymous', 'undefined', 'null']] }] },
            'Unknown',
            '$$last',
          ],
        },
      },
    },
  },
};

export default class AuthService {

  public async createAuthentication(authentication: IAuthenticationOptional): Promise<IAuthentication> {
    return db.authentication.create(authentication);
  }

  public async getAuthenticationById(id: string): Promise<IAuthentication | null> {
    return db.authentication.findById(id);
  }


  public async getAuthentication(filter: IAuthenticationOptional): Promise<IAuthentication[]> {
    return db.authentication.findSelection(filter);
  }

  public async getAllAuthentication(): Promise<IAuthentication[]> {
    return db.authentication.findAll();
  }

  public async getAggregate(aggregate: any): Promise<IAuthentication[]> {
    return db.authentication.findByAggregate(aggregate);
  }

  public async updateAuthentication(filter:any, authentication: IAuthenticationOptional): Promise<IAuthentication | null> {
    return db.authentication.update(filter, authentication);
  }

  public async deleteAuthentication(id: string): Promise<IAuthentication | null> {
    return db.authentication.delete(id);
  }

  /**
   * Devices that can receive a push right now: notifications on, and a paid plan that has not ended.
   * Each row carries the user's alert settings so the caller can decide (rules, or the old "alert at %" level).
   * Pass `authId` to look at one account only.
   */
  public async getAlertDevices(authId?: any): Promise<{ authId: string; subscription: any; arbitrageAlert: number | null; alertRules: any[]; timezone: string; settings: any; plans: ActivePlans }[]> {
    const aggregate: any[] = [
      ...(authId ? [{ $match: { _id: authId } }] : []),
      { $unwind: '$devices' }, // one row for each device
      {
        $match: {
          'devices.status': 1,
          'devices.notificationSubscription': { $nin: [null, ''] }
        }
      },
      {
        $lookup: {
          from: 'user_settings',
          localField: '_id',
          foreignField: 'authId',
          as: 'userSettings'
        }
      },
      { $unwind: '$userSettings' },
      // only users with a plan that is paid and still running (looked up, not unwound, so a user with
      // several plans does not get the same notification several times)
      {
        $lookup: {
          from: 'subscriptions',
          let: { authId: '$_id' },
          pipeline: [
            { $match: { $expr: { $eq: ['$authId', '$$authId'] }, status: 1, endDate: { $gte: new Date() } } },
            { $lookup: { from: 'plans', localField: 'planId', foreignField: '_id', as: 'plan' } },
            { $project: { region: { $ifNull: ['$region', 'NG'] }, endDate: 1, durationInDays: { $ifNull: [{ $arrayElemAt: ['$plan.durationInDays', 0] }, 0] } } },
          ],
          as: 'activePlan'
        }
      },
      { $match: { 'activePlan.0': { $exists: true } } },
      {
        $project: {
          _id: 1,
          'devices.notificationSubscription': 1,
          'userSettings.arbitrageAlert': 1,
          'userSettings.alertRules': 1,
          'userSettings.timezone': 1,
          'userSettings.region': 1,
          'userSettings.bookmakers': 1,
          'userSettings.disabledBookmakers': 1,
          'userSettings.borrowedBookmakers': 1,
          'userSettings.alternatives': 1, // the site they use of a group (SportyBet / Football.com)
          'userSettings.sports': 1, // sports they turned off (old list of those on, or disabledSports)
          'userSettings.disabledSports': 1,
          activePlan: 1,
        }
      }
    ];

    const results: any[] = await this.getAggregate(aggregate);
    return results
      .filter((doc) => doc.devices?.notificationSubscription)
      .map((doc) => ({
        authId: String(doc._id),
        subscription: doc.devices.notificationSubscription,
        arbitrageAlert: typeof doc.userSettings?.arbitrageAlert === 'number' ? doc.userSettings.arbitrageAlert : null,
        alertRules: Array.isArray(doc.userSettings?.alertRules) ? doc.userSettings.alertRules : [],
        timezone: typeof doc.userSettings?.timezone === 'string' ? doc.userSettings.timezone : 'UTC',
        settings: doc.userSettings ?? {},
        plans: fromPlanRows(doc.activePlan ?? []),
      }));
  }

  /** Forget a device's push subscription once the browser says it is gone (404/410). */
  public async removeDeadSubscription(authId: string, endpoint: string): Promise<void> {
    await AuthenticationModel.updateOne(
      { _id: authId },
      { $set: { 'devices.$[d].notificationSubscription': null } },
      { arrayFilters: [{ 'd.notificationSubscription.endpoint': endpoint }] }
    ).exec();
  }

  public async usersSubscriptions(): Promise<any> {
    const aggregate = [
      { $unwind: '$devices' }, // Deconstruct devices array to filter individual documents
      { 
        $match: {
          'devices.status': 1,
          'devices.notificationSubscription': { $ne: null } 
        } 
      },
      { 
        $project: { 
          _id: 1, 
          'devices.notificationSubscription': 1 ,
          // 'email': 1 
        } 
      }
    ];

    const results = await this.getAggregate(aggregate);
    if(results.length > 0){
      return results.map(doc => {
        if(doc.devices !== undefined){ 
          const devices: any = doc.devices
          return devices.notificationSubscription
        }
      });

    }
    return [];
  }

  public async changePassword(oldPassword: string, newPassword: string, confirmPassword: string, user: IUserDTO): Promise<IResponse> {
    try{
      if(!oldPassword || !newPassword || !confirmPassword){
        return {status:false, message: "All fields are required"}
      }
      if(newPassword !== confirmPassword){
        return {status:false, message: "Passwords do not match"}
      }
      const oldPasswordIsAccurate = await bcrypt.compare(oldPassword, user.password as string)
      if(oldPasswordIsAccurate){
        const hashedPassword = await bcrypt.hash(newPassword, 10);
        const update = await db.authentication.update({_id:user._id}, {password:hashedPassword})
        if(update){
          return {status:true, message:"Password changed successfully"}
        }
        else{
          return {status:false, message:"Error: your password was not changed, try again or use other means of support to reach us out"}
        }
      }
      else{
        return {status:false, message:"Old password is incorrect"}
      }
    }
    catch(error: any){
      return {status:false, message: error.message}
    }
  }

  public async isEmailVerified(email: string, verifications: any[] = []): Promise<boolean> {
    let userVerifications = verifications;

    // If no verifications were passed → fetch from DB
    if (userVerifications.length === 0) {
      const aggregate = [
        { $match: { email } },
        { $project: { _id: 0, verifications: 1 } }
      ];

      const users = await db.authentication.findByAggregate(aggregate);

      if (users.length === 0) {
        return false; // no user → not verified
      }

      if (users.length > 1) {
        console.warn(`Multiple users found for email: ${email}`);
      }

      userVerifications = users[0]?.verifications ?? [];
    }

    // Now check if there's a matching email verification that is verified
    const emailVerification = userVerifications.find(
      v => v.type === "email" && v.value === email
    );

    // Verified = has a real Date in verifiedOn
    return emailVerification?.verifiedOn instanceof Date;
  }


  async getWeeklyNewUsersLastAndThisMonth(): Promise<Record<string, Record<string, number>>> {
  const now = new Date();

  const lastMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);

  const result = await db.authentication.findByAggregate([
    {
      $match: {
        createdAt: { $gte: lastMonthStart, $lte: now }
      }
    },
    {
      $project: {
        year: { $year: "$createdAt" },
        month: { $month: "$createdAt" },
        day: { $dayOfMonth: "$createdAt" }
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
        count: { $sum: 1 }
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
            count: "$count"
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
      weekMap[`week${bucket}`] += w.count;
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

  // ---- Users page: counts, one page of accounts, and countries (done by the database) ----

  /** Number of accounts per group: users, affiliates and everyone else (administrators). */
  async roleCounts(): Promise<{ users: number; affiliates: number; administrators: number }> {
    const rows: any[] = await this.getAggregate([{ $group: { _id: '$role', n: { $sum: 1 } } }]);
    const counts = { users: 0, affiliates: 0, administrators: 0 };
    for (const row of rows) {
      if (row._id === 'user') counts.users += row.n;
      else if (row._id === 'affiliate') counts.affiliates += row.n;
      else counts.administrators += row.n;
    }
    return counts;
  }

  /**
   * One page of accounts of a role, searched, sorted and counted in the database.
   * Search looks in username, email, country, location and device.
   */
  async usersPage(params: {
    role?: string;
    page?: number;
    limit?: number;
    search?: string;
    sortKey?: string;
    sortDir?: string;
  }): Promise<{ rows: any[]; total: number }> {
    const role = params.role === 'affiliate' ? 'affiliate' : 'user';
    const limit = Math.min(Math.max(Math.floor(Number(params.limit)) || 10, 1), 100);
    const page = Math.max(Math.floor(Number(params.page)) || 1, 1);
    const sortFields: Record<string, string> = {
      username: 'username',
      email: 'email',
      country: 'country',
      location: 'location',
      device_type: 'device_type',
      device_model: 'device_model',
      source: 'source',
      registered_on: 'createdAt',
    };
    const sortField = sortFields[String(params.sortKey)] ?? 'createdAt';
    const direction = params.sortDir === 'asc' ? 1 : -1;
    const search = String(params.search ?? '').trim().slice(0, 100);

    const pipeline: any[] = [
      { $match: { role } },
      { $addFields: { _last: LAST_DEVICE } },
      // keep only what the table shows, so sorting never carries whole account documents
      {
        $project: {
          username: 1,
          email: 1,
          createdAt: 1,
          country: COUNTRY,
          location: '$_last.location',
          device_type: '$_last.type',
          device_model: '$_last.model',
          source: { $ifNull: ['$referral.referralSource', 'unknown'] }, // how they found the site (set at sign up)
        },
      },
    ];
    if (search) {
      const re = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      pipeline.push({
        $match: { $or: ['username', 'email', 'country', 'location', 'device_type', 'device_model', 'source'].map((f) => ({ [f]: re })) },
      });
    }
    pipeline.push(
      { $sort: { [sortField]: direction, _id: 1 } },
      { $facet: { rows: [{ $skip: (page - 1) * limit }, { $limit: limit }], total: [{ $count: 'n' }] } }
    );
    const [result]: any[] = await this.getAggregate(pipeline);
    return { rows: result?.rows ?? [], total: result?.total?.[0]?.n ?? 0 };
  }

  /** How many accounts of a role came from each source (user invite, ads, social, search...), and the top campaigns. */
  async sourceCounts(role = 'user'): Promise<{ sources: { source: string; users: number }[]; campaigns: { source: string; campaign: string; users: number }[] }> {
    const [result]: any[] = await this.getAggregate([
      { $match: { role: role === 'affiliate' ? 'affiliate' : 'user' } },
      {
        $facet: {
          sources: [
            { $group: { _id: { $ifNull: ['$referral.referralSource', 'unknown'] }, users: { $sum: 1 } } },
            { $sort: { users: -1 } },
          ],
          campaigns: [
            { $match: { 'referral.firstTouch.source': { $nin: [null, ''] } } },
            { $group: { _id: { source: '$referral.firstTouch.source', campaign: { $ifNull: ['$referral.firstTouch.campaign', ''] } }, users: { $sum: 1 } } },
            { $sort: { users: -1 } },
            { $limit: 20 },
          ],
        },
      },
    ]);
    return {
      sources: (result?.sources ?? []).map((r: any) => ({ source: r._id, users: r.users })),
      campaigns: (result?.campaigns ?? []).map((r: any) => ({ source: r._id.source, campaign: r._id.campaign, users: r.users })),
    };
  }

  /** How many accounts of a role come from each country (most first). */
  async countryCounts(role = 'user'): Promise<{ country: string; users: number }[]> {
    const rows: any[] = await this.getAggregate([
      { $match: { role: role === 'affiliate' ? 'affiliate' : 'user' } },
      { $addFields: { _last: LAST_DEVICE } },
      { $group: { _id: COUNTRY, users: { $sum: 1 } } },
      { $sort: { users: -1, _id: 1 } },
    ]);
    return rows.map((row) => ({ country: row._id, users: row.users }));
  }

}