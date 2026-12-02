import {  IActivity, IActivityOptional} from "../mongodb/models/activity.model";

export interface IActivityRepository {
  create(activity: IActivity | IActivity[]): Promise<IActivity | IActivity[]>;
  findById(id: string): Promise<IActivity | null>;
  findAll(): Promise<IActivity[]>;
  findByAggregate(aggregate: any[]): Promise<any[]>;
  findSelection(filter: IActivityOptional): Promise<IActivity[]>;
  update(filter: IActivityOptional, updateData: IActivityOptional): Promise<IActivity | null>;
  updateMany(filter: IActivityOptional, updateData: IActivityOptional): Promise<number | null>;
  delete(id: string): Promise<IActivity | null>;
  deleteMany(filter: IActivityOptional): Promise<number | null>;
}