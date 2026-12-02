import db from '../infrastructure/index';
import bcrypt from 'bcryptjs';
import { IAuthentication,IAuthenticationOptional } from '../infrastructure/mongodb/models/authentication.model';
import { IResponse, IUserDTO } from '../types/global';


// Latest device of an account (`devices` is a list; older accounts may hold a single object)
const LAST_DEVICE = { $cond: [{ $isArray: '$devices' }, { $arrayElemAt: ['$devices', -1] }, '$devices'] };

// Country of an account: the text after the last comma of its latest device location ("Lagos, Nigeria")
const COUNTRY = {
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

  public async getArbitrageUsersSubscriptions(minimumAlert: number): Promise<any> {
    // Aggregate pipeline to get users with active devices, active subscriptions and minimum alert greater than or equal to the minimumAlert
    const aggregate = [
      { $unwind: '$devices' }, // Deconstruct devices array to filter individual documents
      { 
        $match: {
          'devices.status': 1,
          'devices.notificationSubscription': { $ne: null } 
        } 
      },
      // Lookup to join Authentication documents with UserSetting documents
      {
        $lookup: {
          from: 'usersettings', // Name of the UserSetting collection (make sure it's correct)
          localField: '_id', // Field from Authentication collection
          foreignField: 'authId', // Field from UserSetting collection
          as: 'userSettings' // Output array field
        }
      },
      // Unwind the userSettings array to work with individual user settings
      {
        $unwind: '$userSettings'
      },
      // Match to filter only those userSettings where arbitrageAlert is greater than or equal to minimumAlert
      {
        $match: {
          'userSettings.arbitrageAlert': { $gte: minimumAlert }
        }
      },
      // Lookup to join Authentication documents with Subscription documents
      {
        $lookup: {
          from: 'subscriptions', // Name of the Subscription collection
          localField: '_id', // Field from Authentication collection
          foreignField: 'authId', // Field from Subscription collection
          as: 'subscriptions' // Output array field
        }
      },
      // Unwind the subscriptions array to work with individual subscriptions
      {
        $unwind: '$subscriptions'
      },
      // Match to filter only those subscriptions where status is 1
      {
        $match: {
          'subscriptions.status': 1
        }
      },
      // Project the required fields
      { 
        $project: { 
          _id: 1, 
          'devices.notificationSubscription': 1,
          // email: 1,
        } 
      }
    ];
    
    
    const results = await this.getAggregate(aggregate);
    // console.log(results)
    if(results.length > 0){
      const subscriptions = results.map(doc => {
        if(doc.devices !== undefined){ 
          const devices: any = doc.devices
          return devices.notificationSubscription
        }
      });
      // console.log(subscriptions)
      return subscriptions;
    }
    return [];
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
        },
      },
    ];
    if (search) {
      const re = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      pipeline.push({
        $match: { $or: ['username', 'email', 'country', 'location', 'device_type', 'device_model'].map((f) => ({ [f]: re })) },
      });
    }
    pipeline.push(
      { $sort: { [sortField]: direction, _id: 1 } },
      { $facet: { rows: [{ $skip: (page - 1) * limit }, { $limit: limit }], total: [{ $count: 'n' }] } }
    );
    const [result]: any[] = await this.getAggregate(pipeline);
    return { rows: result?.rows ?? [], total: result?.total?.[0]?.n ?? 0 };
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