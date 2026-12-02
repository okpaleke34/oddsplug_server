import Broadcast, { IBroadcast, IBroadcastOptional } from '../models/broadcast.model';
import { FilterQuery } from 'mongoose';
import { IBroadcastRepository } from '../../repositories/broadcast.interface';


export class BroadcastRepository implements IBroadcastRepository {
  
  public async create(broadcast: IBroadcast): Promise<IBroadcast> {
    const newBroadcast = await Broadcast.create(broadcast);
    return newBroadcast
  }

  public async findById(id: string): Promise<IBroadcast | null> {
    return Broadcast.findById(id).exec();
  }

  public async findAll(): Promise<IBroadcast[]> {
    return Broadcast.find().exec();
  }

  public async findByAggregate(aggregate: any): Promise<IBroadcast[]> {
    return Broadcast.aggregate(aggregate).exec();
  }

  public async findSelection(filter:IBroadcastOptional): Promise<IBroadcast[]> {
    const filterQuery: FilterQuery<IBroadcast> = filter as FilterQuery<IBroadcast>;
    return Broadcast.find(filterQuery).exec();
  }

  public async update(filter:IBroadcastOptional, auth: IBroadcastOptional): Promise<IBroadcast | null> {   
    const filterQuery: FilterQuery<IBroadcast> = filter as FilterQuery<IBroadcast>; 
    const updated = await Broadcast.findOneAndUpdate(filterQuery, auth, { new: true }).exec();
    return updated;
  }


  public async updateMany(filter:IBroadcastOptional, auth: IBroadcastOptional): Promise<number | null> {
    const filterQuery: FilterQuery<IBroadcast> = filter as FilterQuery<IBroadcast>; 
    const updated = await Broadcast.updateMany(filterQuery, auth).exec();
    return updated.modifiedCount;
  }

  public async delete(id: string): Promise<IBroadcast | null> {
    return Broadcast.findByIdAndDelete(id).exec();
  }
}

