import db from '../infrastructure/index';
import { IUserBet,IUserBetOptional } from '../infrastructure/mongodb/models/user-bet.model';
import mongoose from 'mongoose';
import momentTZ from 'moment-timezone';


/** Stages that replace `field` (the arbitrage looked up) with the middle when the bet is a middle bet. */
const middleLookup = (field: string) => [
  { $lookup: { from: 'middles', localField: 'betId', foreignField: '_id', as: '_middle' } },
  {
    $addFields: {
      [field]: { $cond: [{ $eq: ['$betType', 'middlebet'] }, '$_middle', `$${field}`] },
    },
  },
  { $project: { _middle: 0 } },
];

export type ProfitTotals = { bets: number; staked: number; profit: number; percentage: number };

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
      // a middle bet (betType "middlebet") points into middles
      ...middleLookup("arbitrage"),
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
          currency: 1,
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


  /**
   * Expected profit of the bets a user tracked in the calculator, for the account dashboard.
   * Profit of one bet = the smallest return among its outcomes - everything staked, which is
   * what the user is sure to make if both bets are placed at the saved odds. It is NOT a record
   * of results: the system does not know if the bets were placed.
   */
  public async getProfitOverview(authId: any, timezone: string, subscriptionStart?: Date | null, days = 30, currency = 'NGN'): Promise<{
    total: ProfitTotals; last7Days: ProfitTotals; last30Days: ProfitTotals; sinceSubscription: ProfitTotals | null;
    daily: { date: string; profit: number; bets: number }[];
    currency: string; otherCurrencies: { currency: string; bets: number; staked: number; profit: number }[];
  }> {
    let zone = typeof timezone === 'string' && momentTZ.tz.zone(timezone) ? timezone : 'Africa/Lagos';
    const now = new Date();
    const ago = (n: number) => new Date(now.getTime() - n * 86400000);
    const sums = { $group: { _id: null, bets: { $sum: 1 }, staked: { $sum: '$stake' }, profit: { $sum: '$profit' } } };
    // Figures are for bets in the user's currency; other currencies are summed apart and never mixed in
    const mine = { $match: { cur: currency } };
    const facets: any = {
      total: [mine, sums],
      last7Days: [mine, { $match: { createdAt: { $gte: ago(7) } } }, sums],
      last30Days: [mine, { $match: { createdAt: { $gte: ago(30) } } }, sums],
      others: [{ $match: { cur: { $ne: currency } } }, { $group: { _id: '$cur', bets: { $sum: 1 }, staked: { $sum: '$stake' }, profit: { $sum: '$profit' } } }],
      daily: [
        mine,
        { $match: { createdAt: { $gte: ago(days + 1) } } },
        { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: zone } }, profit: { $sum: '$profit' }, bets: { $sum: 1 } } },
      ],
    };
    if (subscriptionStart) facets.sinceSubscription = [mine, { $match: { createdAt: { $gte: subscriptionStart } } }, sums];

    // Some saved bets hold odds and wagers as text ("2.10") or decimals: read them as numbers, anything unreadable as 0
    const num = (field: string) => ({ $convert: { input: field, to: 'double', onError: 0, onNull: 0 } });
    const wagers = { $map: { input: { $cond: [{ $isArray: '$calculatorValues' }, '$calculatorValues', []] }, as: 'c', in: num('$$c.wager') } };
    const returns = { $map: { input: { $cond: [{ $isArray: '$calculatorValues' }, '$calculatorValues', []] }, as: 'c', in: { $multiply: [num('$$c.odd'), num('$$c.wager')] } } };
    const [result] = await this.getAggregate([
      { $match: { authId: new mongoose.Types.ObjectId(String(authId)), status: 1 } },
      { $addFields: { stake: { $sum: wagers }, minReturn: { $min: returns }, cur: { $ifNull: ['$currency', 'NGN'] } } }, // old bets have no currency: naira
      { $addFields: { profit: { $subtract: [{ $ifNull: ['$minReturn', 0] }, '$stake'] } } },
      { $facet: facets },
    ]) as any[];

    const totals = (rows: any[] | undefined): ProfitTotals => {
      const row = rows?.[0];
      const staked = row?.staked ?? 0;
      const profit = row?.profit ?? 0;
      return { bets: row?.bets ?? 0, staked, profit, percentage: staked > 0 ? (profit / staked) * 100 : 0 };
    };

    // one entry for each of the last `days` days, also the days without bets, oldest first
    const byDay = new Map<string, any>((result?.daily ?? []).map((d: any) => [d._id, d]));
    const daily: { date: string; profit: number; bets: number }[] = [];
    for (let i = days - 1; i >= 0; i--) {
      const date = momentTZ(now).tz(zone).subtract(i, 'days').format('YYYY-MM-DD');
      const found = byDay.get(date);
      daily.push({ date, profit: found?.profit ?? 0, bets: found?.bets ?? 0 });
    }
    return {
      total: totals(result?.total),
      last7Days: totals(result?.last7Days),
      last30Days: totals(result?.last30Days),
      sinceSubscription: subscriptionStart ? totals(result?.sinceSubscription) : null,
      daily,
      currency,
      otherCurrencies: (result?.others ?? []).map((o: any) => ({ currency: o._id, bets: o.bets, staked: o.staked, profit: o.profit })),
    };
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
      // a middle bet (betType "middlebet") points into middles
      ...middleLookup('matchInfo'),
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
                      if: { $eq: ['$betType', 'middlebet'] },
                      then: '$$REMOVE',
                      else: { $cond: {
                      if: { $gt: ['$historyLength', 0] },
                      then: { $arrayElemAt: ['$matchInfo.history', '$historyLength'] },
                      else: { $arrayElemAt: ['$matchInfo.history', 0] },
                      } },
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
              currency: { $ifNull: ['$currency', 'NGN'] }, // old bets have none: naira
              matchInfo: {
                  tournament: 1,
                  marketCode: 1,
                  arbPercentage: 1,
                  bookmakers: 1,
                  firstScannedAt: 1,
                  sport: 1,
                  startAt: 1,
                  history: 1,
                  // middles
                  middleId: 1,
                  middleType: 1,
                  variable: 1,
                  overLine: 1,
                  underLine: 1,
                  values: 1,
                  profitMissPercent: 1,
                  profitMiddlePercent: 1,
                  middleProbabilityPercent: 1,
                  expectedValuePercent: 1,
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