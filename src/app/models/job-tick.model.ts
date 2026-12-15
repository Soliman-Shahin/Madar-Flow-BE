import { Document, Schema, model } from 'mongoose';

/**
 * One row per (job, scheduled minute). Every server instance tries to insert the row when its
 * cron fires; the unique index lets exactly one succeed, and only that instance runs the job.
 * Rows expire on their own, so nothing needs cleaning up.
 */
export interface IJobTick extends Document {
  name: string;
  slot: Date;
  createdAt: Date;
}

const jobTickSchema = new Schema<IJobTick>(
  {
    name: { type: String, required: true, maxlength: 80 },
    slot: { type: Date, required: true },
    createdAt: { type: Date, default: Date.now, expires: 2 * 24 * 60 * 60 },
  },
  { collection: 'job_ticks' }
);

jobTickSchema.index({ name: 1, slot: 1 }, { unique: true });

export const JobTick = model<IJobTick>('JobTick', jobTickSchema);
