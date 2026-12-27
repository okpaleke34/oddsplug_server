import db from '../infrastructure/index';
import { toIdName } from './sport.service';
import { IMatchedMarket,IMatchedMarketOptional } from '../infrastructure/mongodb/models/matched-market.model';


export default class MatchedMarketService {

  public async createMatchedMarket(matchedMarket: IMatchedMarketOptional): Promise<IMatchedMarket> {
    return db.matchedMarket.create(matchedMarket);
  }

  public async getMatchedMarketById(id: string): Promise<IMatchedMarket | null> {
    return db.matchedMarket.findById(id);
  }

  public async getBetHistories(filter: IMatchedMarketOptional, limit: number): Promise<any> {
    const results = await this.getAggregate([
      {
        $match: filter,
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

  public async getMatchedMarket(filter: IMatchedMarketOptional): Promise<IMatchedMarket[]> {
    return db.matchedMarket.findSelection(filter);
  }

  public async getMatchedMarketData(filter: IMatchedMarketOptional): Promise<IMatchedMarket[]> {
    return db.matchedMarket.findSelection(filter);
  }

  /**
   * Records are found by sport written in any way: some are saved as "ice-hockey", the page asks for "ice_hockey".
   * The stored sport is never changed. An exact spelling wins when two records would be the same.
   * Records with no bookmaker or no sport are left out (one such empty record exists).
   */
  public async findForSport(sport: string, bookmaker?: string): Promise<IMatchedMarket[]> {
    const wanted = toIdName(sport);
    if (!wanted) return [];
    const docs: any[] = bookmaker ? await db.matchedMarket.findSelection({ bookmaker }) : await db.matchedMarket.findAll();
    return docs
      .filter((doc) => doc?.bookmaker && doc?.sport && toIdName(doc.sport) === wanted)
      .sort((a, b) => Number(b.sport === sport) - Number(a.sport === sport));
  }

  public async findOneFor(bookmaker: string, sport: string): Promise<IMatchedMarket | null> {
    if (!bookmaker) return null;
    return (await this.findForSport(sport, bookmaker))[0] ?? null;
  }

  public async getAllMatchedMarket(): Promise<IMatchedMarket[]> {
    return db.matchedMarket.findAll();
  }

  public async getAggregate(aggregate: any): Promise<IMatchedMarket[]> {
    return db.matchedMarket.findByAggregate(aggregate);
  }

  public async updateMatchedMarket(filter:any, matchedMarket: IMatchedMarketOptional): Promise<IMatchedMarket | null> {
    return db.matchedMarket.update(filter, matchedMarket);
  }

  public async deleteMatchedMarket(id: string): Promise<IMatchedMarket | null> {
    return db.matchedMarket.delete(id);
  }
}