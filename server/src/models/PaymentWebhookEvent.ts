import mongoose, { Schema, Document, Model } from 'mongoose';

export type WebhookProcessingStatus = 'processing' | 'processed' | 'ignored' | 'duplicate' | 'failed';

export interface IPaymentWebhookEvent extends Document {
  eventId: string;
  eventType: string;
  razorpayOrderId?: string | null;
  razorpayPaymentId?: string | null;
  signatureValid: boolean;
  processingStatus: WebhookProcessingStatus;
  errorMessage?: string | null;
  payloadSummary?: Record<string, unknown>;
  receivedAt: Date;
  processedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const PaymentWebhookEventSchema = new Schema<IPaymentWebhookEvent>(
  {
    eventId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      index: true,
    },
    eventType: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    razorpayOrderId: {
      type: String,
      trim: true,
      default: null,
      index: true,
    },
    razorpayPaymentId: {
      type: String,
      trim: true,
      default: null,
      index: true,
    },
    signatureValid: {
      type: Boolean,
      required: true,
      default: false,
    },
    processingStatus: {
      type: String,
      enum: ['processing', 'processed', 'ignored', 'duplicate', 'failed'],
      required: true,
      default: 'processing',
      index: true,
    },
    errorMessage: {
      type: String,
      trim: true,
      default: null,
    },
    payloadSummary: {
      type: Schema.Types.Mixed,
      default: {},
    },
    receivedAt: {
      type: Date,
      required: true,
      default: () => new Date(),
    },
    processedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

PaymentWebhookEventSchema.index({ createdAt: -1 });

export const PaymentWebhookEvent: Model<IPaymentWebhookEvent> =
  mongoose.models.PaymentWebhookEvent ||
  mongoose.model<IPaymentWebhookEvent>('PaymentWebhookEvent', PaymentWebhookEventSchema);

export default PaymentWebhookEvent;
