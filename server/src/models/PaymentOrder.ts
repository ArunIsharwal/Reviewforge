import mongoose, { Schema, Document, Model } from 'mongoose';

export type PaymentStatus =
  | 'Pending'
  | 'Processing'
  | 'Successful'
  | 'Failed'
  | 'Cancelled'
  | 'Refunded';

export type PaymentMethodType =
  | 'upi'
  | 'card'
  | 'netbanking'
  | 'wallet'
  | 'emi'
  | 'other'
  | null;

export type PaymentEventSource =
  | 'client_checkout'
  | 'server_verify'
  | 'webhook'
  | 'admin_refund'
  | 'gateway_sync';

export interface IPaymentStatusHistoryEntry {
  status: PaymentStatus;
  source: PaymentEventSource;
  actorId?: string;
  reason?: string;
  timestamp: Date;
}

export interface IPaymentOrderDetails {
  planName: string;
  planCategory: 'subscription' | 'addon';
  billingCycle: 'annual' | 'one_time';
  quantity: number;
  unitPricePaise: number;
  subtotalPaise: number;
  taxRatePercent: number;
  taxPaise: number;
  seatsGranted: number;
  durationDays: number;
  features: string[];
  companyName?: string;
  billingEmail?: string;
  gstin?: string;
  billingAddress?: string;
}

export interface IPaymentMethodDetails {
  bank?: string | null;
  wallet?: string | null;
  vpaMasked?: string | null;
  cardNetwork?: string | null;
  cardLast4?: string | null;
  cardType?: string | null;
}

export interface IPendingOnboarding {
  companyName: string;
  industry?: string;
  adminName: string;
  adminEmail: string;
  passwordHash: string;
}

export interface IPaymentOrder extends Document {
  id: string;
  organizationId: string;
  userId: string;
  userName: string;
  userEmail: string;
  planId: string;
  planName: string;
  planCategory: 'subscription' | 'addon';
  quantity: number;
  /** Final payable amount in integer paise (e.g., 589900 = ₹5,899.00) */
  amountPaise: number;
  /** Final payable amount in INR rupees (display value) */
  amount: number;
  subtotalPaise: number;
  taxPaise: number;
  taxRatePercent: number;
  currency: string;
  receipt: string;
  gateway: 'razorpay';
  razorpayOrderId: string;
  razorpayPaymentId?: string | null;
  gatewayTransactionId?: string | null;
  paymentMethod: PaymentMethodType;
  paymentMethodDetails?: IPaymentMethodDetails;
  status: PaymentStatus;
  idempotencyKey?: string | null;
  signatureVerified: boolean;
  gatewayVerified: boolean;
  subscriptionApplied: boolean;
  pendingOnboarding?: IPendingOnboarding;
  provisionedOrganizationId?: string | null;
  provisionedUserId?: string | null;
  verifiedAt?: Date | null;
  paidAt?: Date | null;
  failedAt?: Date | null;
  cancelledAt?: Date | null;
  refundedAt?: Date | null;
  refundId?: string | null;
  refundAmountPaise?: number | null;
  refundReason?: string | null;
  failureCode?: string | null;
  failureDescription?: string | null;
  cancellationReason?: string | null;
  transactionTimestamp: Date;
  orderDetails: IPaymentOrderDetails;
  statusHistory: IPaymentStatusHistoryEntry[];
  notes?: Record<string, string>;
  createdAt: Date;
  updatedAt: Date;
}

const StatusHistorySchema = new Schema<IPaymentStatusHistoryEntry>(
  {
    status: {
      type: String,
      enum: ['Pending', 'Processing', 'Successful', 'Failed', 'Cancelled', 'Refunded'],
      required: true,
    },
    source: {
      type: String,
      enum: ['client_checkout', 'server_verify', 'webhook', 'admin_refund', 'gateway_sync'],
      required: true,
    },
    actorId: { type: String, trim: true },
    reason: { type: String, trim: true },
    timestamp: { type: Date, required: true, default: () => new Date() },
  },
  { _id: false }
);

const OrderDetailsSchema = new Schema<IPaymentOrderDetails>(
  {
    planName: { type: String, required: true, trim: true },
    planCategory: { type: String, enum: ['subscription', 'addon'], required: true },
    billingCycle: { type: String, enum: ['annual', 'one_time'], required: true },
    quantity: { type: Number, required: true, min: 1 },
    unitPricePaise: { type: Number, required: true, min: 1 },
    subtotalPaise: { type: Number, required: true, min: 1 },
    taxRatePercent: { type: Number, required: true, min: 0 },
    taxPaise: { type: Number, required: true, min: 0 },
    seatsGranted: { type: Number, required: true, min: 1 },
    durationDays: { type: Number, required: true, min: 1 },
    features: { type: [String], default: [] },
    companyName: { type: String, trim: true },
    billingEmail: { type: String, trim: true, lowercase: true },
    gstin: { type: String, trim: true, uppercase: true },
    billingAddress: { type: String, trim: true },
  },
  { _id: false }
);

const PaymentMethodDetailsSchema = new Schema<IPaymentMethodDetails>(
  {
    bank: { type: String, trim: true, default: null },
    wallet: { type: String, trim: true, default: null },
    vpaMasked: { type: String, trim: true, default: null },
    cardNetwork: { type: String, trim: true, default: null },
    cardLast4: { type: String, trim: true, default: null },
    cardType: { type: String, trim: true, default: null },
  },
  { _id: false }
);

const PaymentOrderSchema = new Schema<IPaymentOrder>(
  {
    id: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      index: true,
    },
    organizationId: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    userId: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    userName: {
      type: String,
      required: true,
      trim: true,
    },
    userEmail: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
    },
    planId: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    planName: {
      type: String,
      required: true,
      trim: true,
    },
    planCategory: {
      type: String,
      enum: ['subscription', 'addon'],
      required: true,
    },
    quantity: {
      type: Number,
      required: true,
      min: 1,
      default: 1,
    },
    amountPaise: {
      type: Number,
      required: true,
      min: 100, // Razorpay minimum 100 paise (₹1)
    },
    amount: {
      type: Number,
      required: true,
      min: 1,
    },
    subtotalPaise: {
      type: Number,
      required: true,
      min: 100,
    },
    taxPaise: {
      type: Number,
      required: true,
      min: 0,
    },
    taxRatePercent: {
      type: Number,
      required: true,
      default: 18,
    },
    currency: {
      type: String,
      required: true,
      uppercase: true,
      trim: true,
      default: 'INR',
    },
    receipt: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      maxlength: 40,
    },
    gateway: {
      type: String,
      enum: ['razorpay'],
      default: 'razorpay',
      required: true,
    },
    razorpayOrderId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      index: true,
    },
    razorpayPaymentId: {
      type: String,
      trim: true,
      default: undefined,
    },
    gatewayTransactionId: {
      type: String,
      trim: true,
      default: null,
    },
    paymentMethod: {
      type: String,
      enum: ['upi', 'card', 'netbanking', 'wallet', 'emi', 'other', null],
      default: null,
    },
    paymentMethodDetails: {
      type: PaymentMethodDetailsSchema,
      default: undefined,
    },
    status: {
      type: String,
      enum: ['Pending', 'Processing', 'Successful', 'Failed', 'Cancelled', 'Refunded'],
      default: 'Pending',
      required: true,
      index: true,
    },
    idempotencyKey: {
      type: String,
      trim: true,
      default: undefined,
    },
    signatureVerified: {
      type: Boolean,
      default: false,
    },
    gatewayVerified: {
      type: Boolean,
      default: false,
    },
    subscriptionApplied: {
      type: Boolean,
      default: false,
    },
    pendingOnboarding: {
      type: new Schema<IPendingOnboarding>(
        {
          companyName: { type: String, required: true, trim: true },
          industry: { type: String, trim: true, default: 'Technology & SaaS' },
          adminName: { type: String, required: true, trim: true },
          adminEmail: { type: String, required: true, trim: true, lowercase: true },
          passwordHash: { type: String, required: true },
        },
        { _id: false }
      ),
      default: undefined,
    },
    provisionedOrganizationId: { type: String, trim: true, default: null },
    provisionedUserId: { type: String, trim: true, default: null },
    verifiedAt: { type: Date, default: null },
    paidAt: { type: Date, default: null },
    failedAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },
    refundedAt: { type: Date, default: null },
    refundId: { type: String, trim: true, default: null },
    refundAmountPaise: { type: Number, default: null },
    refundReason: { type: String, trim: true, default: null },
    failureCode: { type: String, trim: true, default: null },
    failureDescription: { type: String, trim: true, default: null },
    cancellationReason: { type: String, trim: true, default: null },
    transactionTimestamp: {
      type: Date,
      required: true,
      default: () => new Date(),
    },
    orderDetails: {
      type: OrderDetailsSchema,
      required: true,
    },
    statusHistory: {
      type: [StatusHistorySchema],
      default: [],
    },
    notes: {
      type: Map,
      of: String,
      default: {},
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform(_doc, ret) {
        delete (ret as any)._id;
        delete (ret as any).__v;
        // Never expose stored password hash in any API response
        delete (ret as any).pendingOnboarding;
        if (ret.notes instanceof Map) {
          (ret as any).notes = Object.fromEntries(ret.notes);
        }
        return ret;
      },
    },
  }
);

// Prevent duplicate transactions for the same Razorpay payment ID
// Note: MongoDB forbids combining `sparse` with `partialFilterExpression`.
PaymentOrderSchema.index(
  { razorpayPaymentId: 1 },
  {
    unique: true,
    partialFilterExpression: { razorpayPaymentId: { $type: 'string' } },
  }
);

// Prevent duplicate order creation for the same idempotency key within an organization
PaymentOrderSchema.index(
  { organizationId: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: 'string' } },
  }
);

// Fast listing & filtering
PaymentOrderSchema.index({ organizationId: 1, createdAt: -1 });
PaymentOrderSchema.index({ organizationId: 1, status: 1, createdAt: -1 });
PaymentOrderSchema.index({ organizationId: 1, userId: 1, createdAt: -1 });

export const PaymentOrder: Model<IPaymentOrder> =
  mongoose.models.PaymentOrder || mongoose.model<IPaymentOrder>('PaymentOrder', PaymentOrderSchema);

export default PaymentOrder;
