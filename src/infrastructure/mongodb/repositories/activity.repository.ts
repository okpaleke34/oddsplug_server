import Activity, { IActivity, IActivityOptional } from '../models/activity.model';
import { FilterQuery } from 'mongoose';
import { IActivityRepository } from '../../repositories/activity.interface';

export class ActivityRepository implements IActivityRepository {
  
  public async create(activity: IActivity | IActivity[]): Promise<IActivity | IActivity[]> {
    if (Array.isArray(activity)) {
      return Activity.insertMany(activity);
    }
    const newActivity = await Activity.create(activity);
    return newActivity;
  }

  public async findById(id: string): Promise<IActivity | null> {
    return Activity.findById(id).exec();
  }

  public async findAll(): Promise<IActivity[]> {
    return Activity.find().exec();
  }

  public async findByAggregate(aggregate: any[]): Promise<any[]> {
    return Activity.aggregate(aggregate).exec();
  }

  public async findSelection(filter: IActivityOptional): Promise<IActivity[]> {
    const filterQuery: FilterQuery<IActivity> = filter as FilterQuery<IActivity>;
    return Activity.find(filterQuery).exec();
  }

  public async update(
    filter: IActivityOptional,
    updateData: IActivityOptional
  ): Promise<IActivity | null> {
    const filterQuery: FilterQuery<IActivity> = filter as FilterQuery<IActivity>;
    const updated = await Activity.findOneAndUpdate(filterQuery, updateData, { new: true }).exec();
    return updated;
  }

  public async updateMany(
    filter: IActivityOptional,
    updateData: IActivityOptional
  ): Promise<number | null> {
    const filterQuery: FilterQuery<IActivity> = filter as FilterQuery<IActivity>;
    const result = await Activity.updateMany(filterQuery, updateData).exec();
    return result.modifiedCount;
  }

  public async delete(id: string): Promise<IActivity | null> {
    return Activity.findByIdAndDelete(id).exec();
  }

  public async deleteMany(filter: IActivityOptional): Promise<number | null> {
    const filterQuery: FilterQuery<IActivity> = filter as FilterQuery<IActivity>;
    const result = await Activity.deleteMany(filterQuery).exec();
    return result.deletedCount;
  }
}