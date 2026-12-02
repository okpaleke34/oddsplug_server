import BroadcastRecipient, { IBroadcastRecipient, IBroadcastRecipientOptional } from '../models/broadcast-recipient.model';
import { FilterQuery } from 'mongoose';
import { IBroadcastRecipientRepository } from '../../repositories/broadcast-recipient.interface';

export class BroadcastRecipientRepository implements IBroadcastRecipientRepository {
  
  public async create(broadcastRecipient: IBroadcastRecipient): Promise<IBroadcastRecipient> {
    const newBroadcastRecipient = await BroadcastRecipient.create(broadcastRecipient);
    return newBroadcastRecipient
  }

  public async findById(id: string): Promise<IBroadcastRecipient | null> {
    return BroadcastRecipient.findById(id).exec();
  }

  public async findAll(): Promise<IBroadcastRecipient[]> {
    return BroadcastRecipient.find().exec();
  }

  public async findByAggregate(aggregate: any): Promise<IBroadcastRecipient[]> {
    return BroadcastRecipient.aggregate(aggregate).exec();
  }


  public async countSelection(filter: IBroadcastRecipientOptional): Promise<number> {
    const filterQuery: FilterQuery<IBroadcastRecipient> = filter as FilterQuery<IBroadcastRecipient>;
    return BroadcastRecipient.countDocuments(filterQuery);
  }

  public async findSelection(filter:IBroadcastRecipientOptional): Promise<IBroadcastRecipient[]> {
    const filterQuery: FilterQuery<IBroadcastRecipient> = filter as FilterQuery<IBroadcastRecipient>;
    return BroadcastRecipient.find(filterQuery).exec();
  }

  public async update(filter:IBroadcastRecipientOptional, broadcastRecipient: IBroadcastRecipientOptional): Promise<IBroadcastRecipient | null> {   
    const filterQuery: FilterQuery<IBroadcastRecipient> = filter as FilterQuery<IBroadcastRecipient>; 
    const updated = await BroadcastRecipient.findOneAndUpdate(filterQuery, broadcastRecipient, { new: true }).exec();
    return updated;
  }


  public async updateMany(filter:IBroadcastRecipientOptional, broadcastRecipient: IBroadcastRecipientOptional): Promise<number | null> {
    const filterQuery: FilterQuery<IBroadcastRecipient> = filter as FilterQuery<IBroadcastRecipient>; 
    const updated = await BroadcastRecipient.updateMany(filterQuery, broadcastRecipient).exec();
    return updated.modifiedCount;
  }

  public async delete(id: string): Promise<IBroadcastRecipient | null> {
    return BroadcastRecipient.findByIdAndDelete(id).exec();
  }
}

