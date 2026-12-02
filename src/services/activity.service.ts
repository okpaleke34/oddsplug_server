// src/services/activity.service.ts
// (or wherever you keep your services)

import db from '../infrastructure/index';
import { IActivity, IActivityOptional } from '../infrastructure/mongodb/models/activity.model'; // adjust path to your model

export default class ActivityService {
  /**
   * Create one or multiple activity events (supports batch insertion)
   */
  public async createActivity(
    activity: IActivity | IActivity[]
  ): Promise<IActivity | IActivity[]> {
    if (Array.isArray(activity)) {
      return db.activity.create(activity);
    }
    return db.activity.create(activity);
  }

  /**
   * Get a single activity by its MongoDB _id
   */
  public async getActivityById(id: string): Promise<IActivity | null> {
    return db.activity.findById(id);
  }

  /**
   * Run a custom MongoDB aggregation pipeline on activities
   * Useful for stats, grouping, daily active users, etc.
   */
  public async getActivityAggregate(aggregate: any[]): Promise<any> {
    return db.activity.findByAggregate(aggregate);
  }

  /**
   * Get ALL activities (use carefully – better with filters in production)
   */
  public async getAllActivities(): Promise<IActivity[]> {
    return db.activity.findAll();
  }

  /**
   * Get activities matching a filter (e.g. by userId, sessionId, type, date range)
   */
  public async getActivities(filter: IActivityOptional): Promise<IActivity[]> {
    return db.activity.findSelection(filter);
  }

  /**
   * Get detailed/enriched activities (if you later add a findDetailed method to repo)
   * For now – placeholder that uses findSelection
   */
  public async getDetailedActivities(filter: IActivityOptional): Promise<IActivity[]> {
    // If you later add .findDetailed() to the repository, replace here
    return db.activity.findSelection(filter);
    // Example future usage:
    // return db.activity.findDetailed(filter);
  }

  /**
   * Update a single activity document
   */
  public async updateActivity(
    filter: IActivityOptional,
    updateData: Partial<IActivity> | any
  ): Promise<IActivity | null> {
    return db.activity.update(filter, updateData);
  }

  /**
   * Update multiple activity documents (returns number of modified documents)
   */
  public async updateManyActivities(
    filter: IActivityOptional,
    updateData: Partial<IActivity> | any
  ): Promise<number | null> {
    return db.activity.updateMany(filter, updateData);
  }

  /**
   * Delete a single activity by _id
   */
  public async deleteActivity(id: string): Promise<IActivity | null> {
    return db.activity.delete(id);
  }

  // ────────────────────────────────────────────────────────────────
  // Optional: Convenience methods (you can remove or keep)
  // ────────────────────────────────────────────────────────────────

  /**
   * Get activities for a specific user
   */
  public async getUserActivities(
    userId: string,
    limit = 100,
    skip = 0
  ): Promise<IActivity[]> {
    return db.activity.findSelection({
      userId,
    })
      .then((activities) => activities.slice(skip, skip + limit));
    // In real usage → better to add sorting + limit in repository
  }

  /**
   * Get activities for a specific session
   */
  public async getSessionActivities(sessionId: string): Promise<IActivity[]> {
    return db.activity.findSelection({ sessionId });
  }

  /**
   * Count activities matching a filter (useful for dashboards)
   */
  public async countActivities(filter: IActivityOptional = {}): Promise<number> {
    return db.activity.findSelection(filter).then((docs) => docs.length);
    // Better: add a count method to repository later if needed
  }




  /**
   * ----------------------------------------------------------------
   * DASHBOARD ANALYTICS METHODS
   * ----------------------------------------------------------------
   */

  /**
   * 1. KPI Cards: Returns unique users for Today, Last 7 Days, Month, and Online Now.
   * Uses $facet to run 4 queries in a single database round-trip.
   */
  public async getDashboardKPIs1() {
    const now = new Date();
    const startOfDay = new Date(now.setHours(0, 0, 0, 0));
    const sevenDaysAgo = new Date(new Date().setDate(new Date().getDate() - 7));
    const startOfMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000);

    const pipeline = [
      {
        $facet: {
          today: [
            { $match: { createdAt: { $gte: startOfDay } } },
            { $group: { _id: '$userId' } }, // Group by User to ensure uniqueness
            { $count: 'count' }
          ],
          last7Days: [
            { $match: { createdAt: { $gte: sevenDaysAgo } } },
            { $group: { _id: '$userId' } },
            { $count: 'count' }
          ],
          thisMonth: [
            { $match: { createdAt: { $gte: startOfMonth } } },
            { $group: { _id: '$userId' } },
            { $count: 'count' }
          ],
          onlineNow: [
            { $match: { createdAt: { $gte: fiveMinutesAgo } } },
            { $group: { _id: '$userId' } },
            { $count: 'count' }
          ]
        }
      }
    ];

    const result = await db.activity.findByAggregate(pipeline);
    const stats = result[0];

    return {
      uniqueUsersToday: stats.today[0]?.count || 0,
      uniqueUsersLast7Days: stats.last7Days[0]?.count || 0,
      uniqueUsersMonth: stats.thisMonth[0]?.count || 0,
      currentlyOnline: stats.onlineNow[0]?.count || 0,
    };
  }

  public async getDashboardKPIs() {
    const now = new Date();
    const startOfDay = new Date(now.setHours(0, 0, 0, 0));
    const sevenDaysAgo = new Date(new Date().setDate(new Date().getDate() - 7));
    const startOfMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000);
    const startOfLastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const endOfLastMonth = new Date(now.getFullYear(), now.getMonth(), 0);

    const pipeline = [
      {
        $facet: {
          today: [
            { $match: { createdAt: { $gte: startOfDay } } },
            {
              $group: {
                _id: "$userId"           // string userId from activity
              }
            },
            {
              $lookup: {
                from: "authentications",
                let: { uidStr: "$_id" },
                pipeline: [
                  {
                    $match: {
                      $expr: { $eq: [{ $toString: "$_id" }, "$$uidStr"] }
                    }
                  },
                  { $limit: 1 }
                ],
                as: "auth"
              }
            },
            { $unwind: { path: "$auth", preserveNullAndEmptyArrays: true } }, // keep user even if no match
            {
              $project: {
                userId:   "$_id",
                username: "$auth.username",
                email:    "$auth.email",
                _id:      0
              }
            },
            { $sort: { userId: 1 } } // optional – nicer output order
          ],

          last7Days: [ /* same structure as today, just different $match */ 
            { $match: { createdAt: { $gte: sevenDaysAgo } } },
            { $group: { _id: "$userId" } },
            {
              $lookup: {
                from: "authentications",
                let: { uidStr: "$_id" },
                pipeline: [
                  { $match: { $expr: { $eq: [{ $toString: "$_id" }, "$$uidStr"] } } },
                  { $limit: 1 }
                ],
                as: "auth"
              }
            },
            { $unwind: { path: "$auth", preserveNullAndEmptyArrays: true } },
            {
              $project: {
                userId:   "$_id",
                username: "$auth.username",
                email:    "$auth.email",
                _id:      0
              }
            },
            { $sort: { userId: 1 } }
          ],

          thisMonth: [
            { $match: { createdAt: { $gte: startOfMonth } } },
            { $group: { _id: "$userId" } },
            {
              $lookup: {
                from: "authentications",
                let: { uidStr: "$_id" },
                pipeline: [
                  { $match: { $expr: { $eq: [{ $toString: "$_id" }, "$$uidStr"] } } },
                  { $limit: 1 }
                ],
                as: "auth"
              }
            },
            { $unwind: { path: "$auth", preserveNullAndEmptyArrays: true } },
            {
              $project: {
                userId:   "$_id",
                username: "$auth.username",
                email:    "$auth.email",
                _id:      0
              }
            },
            { $sort: { userId: 1 } }
          ],
          lastMonth: [
            { $match: { createdAt: { $gte: startOfLastMonth, $lte: endOfLastMonth } } },
            { $group: { _id: "$userId" } },
            {
              $lookup: {
                from: "authentications",
                let: { uidStr: "$_id" },
                pipeline: [
                  { $match: { $expr: { $eq: [{ $toString: "$_id" }, "$$uidStr"] } } },
                  { $limit: 1 }
                ],
                as: "auth"
              }
            },
            { $unwind: { path: "$auth", preserveNullAndEmptyArrays: true } },
            {
              $project: {
                userId:   "$_id",
                username: "$auth.username",
                email:    "$auth.email",
                _id:      0
              }
            },
            { $sort: { userId: 1 } }
          ],

          onlineNow: [
            { $match: { createdAt: { $gte: fiveMinutesAgo } } },
            { $group: { _id: "$userId" } },
            {
              $lookup: {
                from: "authentications",
                let: { uidStr: "$_id" },
                pipeline: [
                  { $match: { $expr: { $eq: [{ $toString: "$_id" }, "$$uidStr"] } } },
                  { $limit: 1 }
                ],
                as: "auth"
              }
            },
            { $unwind: { path: "$auth", preserveNullAndEmptyArrays: true } },
            {
              $project: {
                userId:   "$_id",
                username: "$auth.username",
                email:    "$auth.email",
                _id:      0
              }
            },
            { $sort: { userId: 1 } }
          ]
        }
      }
    ];

    const result = await db.activity.findByAggregate(pipeline)//.toArray();  // or .next() if you expect one doc
    const stats = result[0];

    return {
      uniqueUsersToday: stats.today || [],
      uniqueUsersLast7Days: stats.last7Days|| [],
      uniqueUsersThisMonth: stats.thisMonth || [],
      uniqueUsersLastMonth: stats.lastMonth || [],
      currentlyOnline: stats.onlineNow || []
    };
    // return {
    //   uniqueUsersToday: stats.today[0]?.count || 0,
    //   uniqueUsersLast7Days: stats.last7Days[0]?.count || 0,
    //   uniqueUsersMonth: stats.thisMonth[0]?.count || 0,
    //   currentlyOnline: stats.onlineNow[0]?.count || 0,
    // };
  }
  
  /**
   * 2. Weekly Graph: Unique users per day for a given date range.
   * @param startDate - The beginning of the week (e.g., Monday)
   * @param endDate - The end of the week (e.g., Sunday)
   */
  public async getWeeklyUserGraph1(startDate: Date, endDate: Date) {
    const pipeline = [
      {
        $match: {
          createdAt: { $gte: startDate, $lte: endDate }
        }
      },
      {
        $group: {
          _id: { 
            date: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } },
            // Extract day name (1=Sun, 2=Mon... usually requires logic or client-side formatting)
            // Here we just keep the date for grouping
          },
          users: { $addToSet: "$userId" } // Collect unique User IDs
        }
      },
      {
        $project: {
          date: "$_id.date",
          count: { $size: "$users" },
          _id: 0
        }
      },
      { $sort: { date: 1 } }
    ];

    const data = await db.activity.findByAggregate(pipeline);
    
    // Post-process to add Day Name (Mon, Tue) in JS, as Mongo's $dayOfWeek returns numbers
    const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    return data.map((item: any) => {
      const d = new Date(item.date);
      return {
        date: item.date,
        day: days[d.getDay()],
        count: item.count
      };
    });
  }

  public async getWeeklyUserGraph(startDate: Date, endDate: Date) {
    const pipeline = [
      {
        $match: {
          createdAt: { $gte: startDate, $lte: endDate }
        }
      },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } },
          userIds: { $addToSet: "$userId" }
        }
      },
      { $unwind: "$userIds" }, // explode so we can lookup per user
      {
        $lookup: {
          from: "authentications",
          let: { uidStr: "$userIds" },
          pipeline: [
            {
              $match: {
                $expr: { $eq: [{ $toString: "$_id" }, "$$uidStr"] }
              }
            },
            { $project: { username: 1, email: 1, _id: 0 } },
            { $limit: 1 }
          ],
          as: "auth"
        }
      },
      { $unwind: { path: "$auth", preserveNullAndEmptyArrays: true } },
      {
        $group: {
          _id: "$_id", // date
          users: {
            $push: {
              userId: "$userIds",
              username: "$auth.username",
              email: "$auth.email"
            }
          }
        }
      },
      {
        $project: {
          date: "$_id",
          count: { $size: "$users" },
          users: 1,
          _id: 0
        }
      },
      { $sort: { date: 1 } }
    ];

    const data = await db.activity.findByAggregate(pipeline);

    const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    return data.map(item => {
      const d = new Date(item.date);
      return {
        date: item.date,
        day: days[d.getDay()],
        count: item.count,
        users: item.users
      };
    });
  }

  /**
   * 3. Yearly Graph: Unique users per month for a specific year.
   * @param year - e.g., 2026
   */
  public async getYearlyUserGraph(year: number) {
    const startOfYear = new Date(year, 0, 1);
    const endOfYear = new Date(year, 11, 31, 23, 59, 59);

    const pipeline =[
      {
        $match: {
          createdAt: { $gte: startOfYear, $lt: endOfYear }
        }
      },
      {
        $group: {
          _id: {
            month: { $month: "$createdAt" },
            user: "$userId"
          }
        }
      },
      {
        $group: {
          _id: "$_id.month",
          count: { $sum: 1 }
        }
      },
      {
        $project: {
          _id: 0,
          month: "$_id",
          count: 1
        }
      },
      { $sort: { month: 1 } }
    ]

    const data = await db.activity.findByAggregate(pipeline);
    return data
  }

  /**
   * 4. Daily Active Users (Detailed List)
   * Fetches users active TODAY, joins with 'authentications' collection to get email/username.
   */
  public async getDailyActiveUsersDetails() {
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000);

    const pipeline = [
      { $match: { createdAt: { $gte: startOfDay } } },
      // Sort by latest first so we capture their most recent activity
      { $sort: { createdAt: -1 } },
      // Group by user to get distinct users, but keep their LAST activity time
      {
        $group: {
          _id: "$userId",
          lastActive: { $first: "$createdAt" }
        }
      },
      // Convert String ID to ObjectId if your authentications collection uses ObjectIds
      // If your userId is stored as string in activity but ObjectId in auth, use $toObjectId. 
      // Assuming string-to-string match here for simplicity:
      {
        $lookup: {
          from: "authentications", // NAME OF YOUR AUTH COLLECTION IN MONGODB
          localField: "_id",       // The userId from activity
          foreignField: "_id",     // The _id in authentications
          as: "userInfo"
        }
      },
      { $unwind: "$userInfo" }, // Flatten the array
      {
        $project: {
          userid: "$_id",
          username: "$userInfo.username",
          email: "$userInfo.email",
          lastActive: 1,
          // Determine if online (activity within last 5 mins)
          isOnline: { $gte: ["$lastActive", fiveMinutesAgo] }
        }
      }
    ];

    return db.activity.findByAggregate(pipeline);
  }

  /**
   * 5. Unique Activity Types Today
   * Returns: [{ type: "LOGIN", count: 50 }, { type: "POST_CREATED", count: 12 }]
   */
  public async getDailyActivityTypes() {
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);

    const pipeline = [
      { $match: { createdAt: { $gte: startOfDay } } },
      {
        $group: {
          _id: "$type",
          count: { $sum: 1 }
        }
      },
      {
        $project: {
          type: "$_id",
          count: 1,
          _id: 0
        }
      }
    ];

    return db.activity.findByAggregate(pipeline);
  }

  /**
   * 6. List activities by Type OR by User (Consolidated function)
   * Supports pagination.
   */
  public async getActivityHistory(
    filter: { type?: string; userId?: string },
    limit = 20,
    page = 1
  ) {
    const query: any = {};
    if (filter.type) query.type = filter.type;
    if (filter.userId) query.userId = filter.userId;

    const skip = (page - 1) * limit;

    // We use findSelection here as it's a standard fetch, 
    // but you might want to add sorting in your repository findSelection if not present.
    // Assuming findSelection returns a mongoose query or promise:
    
    // Note: To support pagination properly, you might need to add a specific method 
    // to your repository that handles skip/limit/sort. 
    // Since I must use existing repo methods, I will use findSelection
    // and slice in memory (NOT OPTIMAL for large datasets) 
    // OR create a pipeline. Pipeline is safer for large data.
    
    const pipeline = [
      { $match: query },
      { $sort: { createdAt: -1 } },
      { $skip: skip },
      { $limit: limit }
    ];

    return db.activity.findByAggregate(pipeline);
  }
}