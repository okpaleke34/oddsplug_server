import db from '../infrastructure/index';
import { IBroadcast,IBroadcastOptional } from '../infrastructure/mongodb/models/broadcast.model';


export default class BroadcastService {

  public async createBroadcast(broadcast: IBroadcastOptional): Promise<IBroadcast> {
    return db.broadcast.create(broadcast);
  }

  public async getBroadcastById(id: string): Promise<IBroadcast | null> {
    return db.broadcast.findById(id);
  }


  public async getBroadcast(filter: IBroadcastOptional): Promise<IBroadcast[]> {
    return db.broadcast.findSelection(filter);
  }

  public async getAllBroadcast(): Promise<IBroadcast[]> {
    return db.broadcast.findAll();
  }

  public async getBroadcastStatistics(): Promise<any> {
    const broadcastStatisticsAggregate = [
      // 1. Join recipients
      {
        $lookup: {
          from: "broadcast_recipients",
          localField: "_id",
          foreignField: "broadcastId",
          as: "recipients"
        }
      },

      // 2. Unwind - keep only documents that actually have recipients
      {
        $unwind: "$recipients"   // ← removed preserveNullAndEmptyArrays
                                //    → broadcasts with 0 recipients disappear here
      },

      // 3. Project + flags
      {
        $project: {
          // The service that actually sent the email. Rows saved before the switch to SES have none: their
          // broadcast's provider then says it (they were all sent through Namecheap webmail).
          provider: {
            $ifNull: ["$recipients.provider", { $cond: [{ $eq: ["$provider", 2] }, "ses", "webmail"] }]
          },
          status: "$recipients.status",
          type: "$type",
          // createdAt: "$createdAt",           // not needed anymore
          // 4 (complained) was delivered, then marked as spam; 3 (bounced) never arrived
          isDelivered:     { $in: ["$recipients.status", [1, 2, 4]] },
          isFailed:        { $in: ["$recipients.status", [0, 3]] },
          isToday: {
            $gte: ["$recipients.createdAt", { $dateTrunc: { date: "$$NOW", unit: "day" } }]
          },
          isThisMonth: {
            $gte: ["$recipients.createdAt", { $dateTrunc: { date: "$$NOW", unit: "month" } }]
          }
        }
      },

      // 4. Facet with grouping
      {
        $facet: {
          providers: [
            {
              $group: {
                _id: "$provider",
                totalSent:           { $sum: 1 },
                totalSentThisMonth:  { $sum: { $cond: ["$isThisMonth",  1, 0] } },
                totalSentToday:      { $sum: { $cond: ["$isToday",      1, 0] } },
                totalFailedToday:    { $sum: { $cond: [{ $and: ["$isToday", "$isFailed"] }, 1, 0] } }
              }
            },
            {
              $project: {
                name: {
                  $switch: {
                    branches: [
                      { case: { $eq: ["$_id", "ses"] }, then: "AMAZON SES" },
                      { case: { $eq: ["$_id", "webmail"] }, then: "NAMECHEAP" }
                    ],
                    default: "Unknown"
                  }
                },
                totalSent:           1,
                totalSentThisMonth:  1,
                totalSentToday:      1,
                totalFailedToday:    1,
                _id:                 0
              }
            },
            { $sort: { name: 1 } }
          ],

          // This month's emails by what happened to them (0 failed, 1 delivered, 2 delivered on a later try,
          // 3 bounced, 4 complained)
          statuses: [
            { $match: { isThisMonth: true } },
            { $group: { _id: "$status", count: { $sum: 1 } } },
            { $project: { _id: 0, status: "$_id", count: 1 } },
            { $sort: { status: 1 } }
          ],

          types: [
            {
              $group: {
                _id: "$type",
                totalSent:           { $sum: 1 },
                totalSentThisMonth:  { $sum: { $cond: ["$isThisMonth",  1, 0] } },
                totalSentToday:      { $sum: { $cond: ["$isToday",      1, 0] } },
                totalFailedToday:    { $sum: { $cond: [{ $and: ["$isToday", "$isFailed"] }, 1, 0] } }
              }
            },
            {
              $project: {
                name: {
                  $switch: {
                    branches: [
                      { case: { $eq: ["$_id", 1] }, then: "Transactional" },
                      { case: { $eq: ["$_id", 2] }, then: "Broadcast" }
                    ],
                    default: "Unknown"
                  }
                },
                totalSent:           1,
                totalSentThisMonth:  1,
                totalSentToday:      1,
                totalFailedToday:    1,
                _id:                 0
              }
            },
            { $sort: { name: 1 } }
          ]
        }
      },

      // 5. Final output shape
      {
        $project: {
          providers: "$providers",
          types:     "$types",
          statuses:  "$statuses"
        }
      }
    ];
    return db.broadcast.findByAggregate(broadcastStatisticsAggregate)
  }

  public async updateBroadcast(filter:any, broadcast: IBroadcastOptional): Promise<IBroadcast | null> {
    return db.broadcast.update(filter, broadcast);
  }

  public async deleteBroadcast(id: string): Promise<IBroadcast | null> {
    return db.broadcast.delete(id);
  }
}