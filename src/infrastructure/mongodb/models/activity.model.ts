import mongoose, { Document, Schema } from 'mongoose';

// Optional: Type for partial documents (useful in updates or queries)
export type IActivityOptional = Partial<IActivity>;

// Main interface for TypeScript usage
export interface IActivity extends Document {
  type: ActivityType;
  timestamp: Date;
  sessionId: string;
  userId?: string;              // can be null/undefined for anonymous users
  pathname: string;
  url: string;
  referrer?: string;
  target?: {
    tag?: string;
    id?: string;
    className?: string;
    text?: string;
    href?: string;
  };
  value?: string;               // e.g. input value on blur
  info?: any;                   // generic field for misc / calculator data / custom payloads
  ipAddress?: string;           // optional: capture server-side IP
  userAgent?: string;           // optional: capture server-side if you want
  country?: string;             // optional: if you add geoip later
}

// Enum-like type for better type safety (matches frontend ActivityType)
type ActivityType =
  | 'page_view'
  | 'navigation'
  | 'external_link_click'
  | 'internal_link_click'
  | 'button_click'
  | 'input_blur'
  | 'input_focus'
  | 'misc';                     // for calculator events, custom events, etc.

const activitySchema: Schema<IActivity> = new Schema(
  {
    type: {
      type: String,
      enum: [
        'page_view',
        'navigation',
        'external_link_click',
        'internal_link_click',
        'button_click',
        'input_blur',
        'input_focus',
        'misc',
      ],
      required: true,
      index: true,                // good for filtering by event type
    },

    timestamp: {
      type: Date,
      required: true,
      default: Date.now,
      index: true,                // useful for time-based queries
    },

    sessionId: {
      type: String,
      required: true,
      index: true,                // group events by session
    },

    userId: {
      type: String,
      required: false,
      index: true,                // allow fast lookup by logged-in user
      sparse: true,               // allows null values without index errors
    },

    pathname: {
      type: String,
      required: true,
      index: true,
    },

    url: {
      type: String,
      required: true,
    },

    referrer: {
      type: String,
      required: false,
    },

    target: {
      type: {
        tag: { type: String },
        id: { type: String },
        className: { type: String },
        text: { type: String },
        href: { type: String },
      },
      required: false,
      _id: false,                 // no sub-document _id
    },

    value: {
      type: String,
      required: false,            // e.g. input content on blur
    },

    info: {
      type: Schema.Types.Mixed,   // flexible — store calculator data, JSON objects, etc.
      required: false,
    },

    // Optional server-side enriched fields (add these in your API route)
    ipAddress: {
      type: String,
      required: false,
    },

    userAgent: {
      type: String,
      required: false,
    },

    country: {
      type: String,
      required: false,
      index: true,                // useful for geo-based analytics
    },
  },
  {
    timestamps: true,             // adds createdAt & updatedAt
    collection: 'activities',     // explicit collection name (optional)
  }
);

// Compound indexes for common queries
activitySchema.index({ sessionId: 1, timestamp: -1 });          // session timeline
activitySchema.index({ userId: 1, type: 1, timestamp: -1 });    // user activity feed
activitySchema.index({ type: 1, timestamp: -1 });               // global event type over time

// Optional: pre-save hook to ensure timestamp is always set correctly
activitySchema.pre('save', function (next) {
  if (!this.timestamp) {
    this.timestamp = new Date();
  }
  next();
});

export default mongoose.model<IActivity>('Activity', activitySchema);