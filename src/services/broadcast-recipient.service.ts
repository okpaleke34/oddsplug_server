import db from '../infrastructure/index';
import { IBroadcastRecipient,IBroadcastRecipientOptional } from '../infrastructure/mongodb/models/broadcast-recipient.model';


export default class BroadcastRecipientService {

  public async createBroadcastRecipient(broadcastRecipient: IBroadcastRecipientOptional): Promise<IBroadcastRecipient> {
    return db.broadcastRecipient.create(broadcastRecipient);
  }

  public async getBroadcastRecipientById(id: string): Promise<IBroadcastRecipient | null> {
    return db.broadcastRecipient.findById(id);
  }

  public async getBroadcastRecipient(filter: IBroadcastRecipientOptional): Promise<IBroadcastRecipient[]> {
    return db.broadcastRecipient.findSelection(filter);
  }

  public async getAggregate(aggregate: any): Promise<IBroadcastRecipient[]> {
    return db.broadcastRecipient.findByAggregate(aggregate);
  }

  public async getAllBroadcastRecipient(): Promise<IBroadcastRecipient[]> {
    return db.broadcastRecipient.findAll();
  }

  public async updateBroadcastRecipient(filter:any, broadcastRecipient: IBroadcastRecipientOptional): Promise<IBroadcastRecipient | null> {
    return db.broadcastRecipient.update(filter, broadcastRecipient);
  }

  public async deleteBroadcastRecipient(id: string): Promise<IBroadcastRecipient | null> {
    return db.broadcastRecipient.delete(id);
  }
}