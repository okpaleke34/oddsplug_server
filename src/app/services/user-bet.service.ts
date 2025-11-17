import db from '../infrastructure/index';
import { IUserBet,IUserBetOptional } from '../infrastructure/mongodb/models/user-bet.model';


export default class UserBetService {

  public async createUserBet(userBet: IUserBetOptional): Promise<IUserBet> {
    return db.userBet.create(userBet);
  }

  public async getUserBetById(id: string): Promise<IUserBet | null> {
    return db.userBet.findById(id);
  }


  public async getMonthlyProfit(filter: IUserBetOptional, year: number, month: number): Promise<any> {
    // const results = await this.getAggregate([
    //   {
    //     $match: {
    //       ...filter,
    //       createdAt: {
    //         $gte: new Date(year, month - 1, 1),
    //         $lt: new Date(year, month, 1),
    //       },
    //     },
    //   },
    //   {
    //     $group: {
    //       _id: null,
    //       totalProfit: { $sum: { $cond: [{ $eq: ['$status', 'won'] }, '$profit', 0] } },
    //       totalLoss: { $sum: { $cond: [{ $eq: ['$status', 'lost'] }, '$loss', 0] } },
    //     },
    //   },
    // ]);
    // return results[0] || { totalProfit: 0, totalLoss: 0 };

    const results = await this.getAggregate([
      {
        $match: {
          ...filter,
          createdAt: {
            $gte: new Date(year, month - 1, 1), // e.g., 2025-07-01
            $lt: new Date(year, month, 1)       // e.g., 2025-08-01
          }
        }
      },
      {
        $lookup: {
          from: "arbitrages",
          localField: "betId",
          foreignField: "_id",
          as: "arbitrage"
        }
      },
      {
        $unwind: {
          path: "$arbitrage",
          preserveNullAndEmptyArrays: true
        }
      },
      // {
      //   $match: {
      //     "arbitrage.won": { $ne: 0 }
      //   }
      // },
      {
        $addFields: {
          "arbitrage.history": {
            $cond: {
              if: { $gt: ["$historyLength", 0] },
              then: { $arrayElemAt: ["$arbitrage.history", { $subtract: ["$historyLength", 1] }] },
              else: { $arrayElemAt: ["$arbitrage.history", 0] }
            }
          }
        }
      },
      {
        $project: {
          authId: 1,
          betId: 1,
          betType: 1,
          historyLength: 1,
          calculatorValues: 1,
          status: 1,
          createdAt: 1,
          updatedAt: 1,
          won: "$arbitrage.won",
          "arbitrage.tournament": 1,
          "arbitrage.marketCode": 1,
          "arbitrage.arbPercentage": 1,
          "arbitrage.bookmakers": 1,
          "arbitrage.firstScannedAt": 1,
          "arbitrage.sport": 1,
          "arbitrage.startAt": 1,
          "arbitrage.history": 1
        }
      }
    ]);
    return results;
  }

  public async getBetHistories(filter: IUserBetOptional, limit: number): Promise<any> {
    const results = await this.getAggregate([
      {
        $match: filter,
      },
      {
        $sort: { createdAt: -1 }, // Sort by createdAt DESC
      },
      { $limit: limit }, // Limit the result to 10 documents
      {
        $lookup: {
          from: 'arbitrages',  // Arbitrage collection name
          localField: 'betId',
          foreignField: '_id',
          as: 'matchInfo',
        },
      },
      {
        $unwind: {
          path: '$matchInfo',
          preserveNullAndEmptyArrays: true,
        },
      },
      {
          $addFields: {
              'matchInfo.history': {
                  $cond: {
                      if: { $gt: ['$historyLength', 0] },
                      then: { $arrayElemAt: ['$matchInfo.history', '$historyLength'] },
                      else: { $arrayElemAt: ['$matchInfo.history', 0] },
                  },
              },
          },
      },
      {
          $project: {
              _id: 1,
              authId: 1,
              betId: 1,
              betType: 1,
              historyLength: 1,
              calculatorValues: 1,
              status: 1,              
              createdAt: 1,
              matchInfo: {
                  tournament: 1,
                  marketCode: 1,
                  arbPercentage: 1,
                  bookmakers: 1,
                  firstScannedAt: 1,
                  sport: 1,
                  startAt: 1,
                  history: 1,
              },
          },
      },
      {
        $sort: {
          createdAt: -1,
        },
      },
    ]);
    return results;
  }

  public async getUserBet(filter: IUserBetOptional): Promise<IUserBet[]> {
    return db.userBet.findSelection(filter);
  }

  public async getAllUserBet(): Promise<IUserBet[]> {
    return db.userBet.findAll();
  }

  public async getAggregate(aggregate: any): Promise<IUserBet[]> {
    return db.userBet.findByAggregate(aggregate);
  }

  public async updateUserBet(filter:any, userBet: IUserBetOptional): Promise<IUserBet | null> {
    return db.userBet.update(filter, userBet);
  }

  public async deleteUserBet(id: string): Promise<IUserBet | null> {
    return db.userBet.delete(id);
  }
}