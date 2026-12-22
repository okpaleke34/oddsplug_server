import db from '../infrastructure/index';
import { IArbitrage } from '../infrastructure/mongodb/models/arbitrage.model';

export default class ArbitrageService{
  public async createArbitrage(arbitrage: IArbitrage): Promise<IArbitrage> {
    return db.arbitrage.create(arbitrage);
  }

  public async getArbitrageById(id: string): Promise<IArbitrage | null> {
    return db.arbitrage.findById(id);
  }


  public async getAggregate(aggregate: any): Promise<any> {
    return db.arbitrage.findByAggregate(aggregate);
  }

  public async getAllArbitrages(): Promise<IArbitrage[]> {
    return db.arbitrage.findAll();
  }

  public async getActiveArbitrages(filter:any): Promise<IArbitrage[]> {
    // return db.arbitrage.findAll({sports,gameType});
    return db.arbitrage.findSelection(filter);
  }

  public async getDetailedArbitrages(filter:any): Promise<IArbitrage[]> {
    return db.arbitrage.findDetailed(filter);
  }
  
  

  public async updateBookingCode(filter:any, updates: object): Promise<any> {
    return db.arbitrage.updateBookingCode(filter, updates);
  }

  public async updateArbitrage(filter:any, arbitrage: Partial<IArbitrage> | any): Promise<IArbitrage | null> {
    return db.arbitrage.update(filter, arbitrage);
  }

  public async updateManyArbitrage(filter:any, arbitrage: Partial<IArbitrage> | any): Promise<number | null> {
    const updatedIds = await db.arbitrage.updateMany(filter, arbitrage);
    return updatedIds;
  }

  /** Active arbitrages the user can use: their sports, and only bookmakers they have turned on. */
  public async getLiveSummary(sports: string[], bookmakers: string[]): Promise<Record<string, { count: number; best: number }>> {
    const rows = await db.arbitrage.findByAggregate([
      { $match: {
          status: 1,
          sport: { $in: sports },
          bookmakers: { $not: { $elemMatch: { bookmaker: { $nin: bookmakers } } } },
      } },
      { $group: { _id: { $toLower: '$gameType' }, count: { $sum: 1 }, best: { $max: '$arbPercentage' } } },
    ]) as any[];
    const summary: Record<string, { count: number; best: number }> = { prematch: { count: 0, best: 0 }, live: { count: 0, best: 0 } };
    for (const row of rows) summary[row._id] = { count: row.count, best: Number(row.best) || 0 };
    return summary;
  }

  public async deleteArbitrage(id: string): Promise<IArbitrage | null> {
    return db.arbitrage.delete(id);
  }
}
