import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import {
  PaymentOrder,
  IPaymentOrder,
  PaymentStatus,
  PaymentEventSource,
} from '../models/PaymentOrder.js';
import { PaymentWebhookEvent } from '../models/PaymentWebhookEvent.js';
import { Organization, IOrganization } from '../models/Organization.js';
import { User, IUser } from '../models/User.js';
import { AuditLog } from '../models/AuditLog.js';
import { Notification } from '../models/Notification.js';
import { generateAccessToken, generateRefreshToken } from '../utils/token.js';
import { AppError } from '../middleware/errorHandler.js';
import {
  calculateServerOrderAmount,
  getBillingPlanById,
  getPublicPlansCatalog,
} from '../config/billing-plans.js';
import {
  isRazorpayConfigured,
  isWebhookSecretConfigured,
  getRazorpayKeyId,
  getGatewayStatus,
  createGatewayOrder,
  fetchGatewayPayment,
  fetchGatewayOrderPayments,
  createGatewayRefund,
  verifyPaymentSignature,
  verifyWebhookSignature,
  computeWebhookEventId,
  extractGatewayPaymentDetails,
  canTransitionPaymentStatus,
  RazorpayPaymentEntity,
} from '../services/razorpay.service.js';

const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;

// Strict schema: rejects unknown fields like client-supplied `amount`, `price`, `currency`, `status`
const createOrderSchema = z
  .object({
    planId: z.string().trim().min(2, 'Plan ID is required').max(64),
    quantity: z.coerce.number().int().min(1).max(25).optional().default(1),
    idempotencyKey: z.string().trim().min(8).max(128).optional(),
    billingDetails: z
      .object({
        companyName: z.string().trim().max(120).optional(),
        billingEmail: z.string().trim().email('Invalid billing email').max(150).optional(),
        gstin: z
          .string()
          .trim()
          .toUpperCase()
          .refine((val) => val === '' || GSTIN_REGEX.test(val), 'Invalid GSTIN format (15 characters)')
          .optional(),
        billingAddress: z.string().trim().max(300).optional(),
      })
      .optional(),
  })
  .strict();

const verifyPaymentSchema = z
  .object({
    orderId: z.string().trim().min(4, 'Internal orderId is required').max(80),
    razorpayOrderId: z.string().trim().min(4, 'razorpayOrderId is required').max(80),
    razorpayPaymentId: z.string().trim().min(4, 'razorpayPaymentId is required').max(80),
    razorpaySignature: z.string().trim().min(16, 'razorpaySignature is required').max(256),
  })
  .strict();

const cancelOrderSchema = z
  .object({
    reason: z.string().trim().max(300).optional(),
  })
  .strict();

const failureReportSchema = z
  .object({
    razorpayPaymentId: z.string().trim().max(80).optional(),
    errorCode: z.string().trim().max(80).optional(),
    errorDescription: z.string().trim().max(400).optional(),
  })
  .strict();

const refundOrderSchema = z
  .object({
    reason: z.string().trim().min(3, 'Please provide a brief refund reason').max(300),
    amountPaise: z.coerce.number().int().min(100).optional(),
  })
  .strict();

function getParamId(raw: string | string[] | undefined): string {
  return (Array.isArray(raw) ? raw[0] : raw || '').trim();
}

function getClientIpSafe(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) return fwd.split(',')[0].trim();
  return req.socket?.remoteAddress || '127.0.0.1';
}

async function writePaymentAuditLog(params: {
  organizationId: string;
  actorId: string;
  actorName: string;
  actorRole: string;
  action: string;
  target: string;
  details: string;
  ipAddress?: string;
}): Promise<void> {
  try {
    await AuditLog.create({
      id: `audit-${crypto.randomUUID()}`,
      organizationId: params.organizationId,
      actorId: params.actorId,
      actorName: params.actorName,
      actorRole: params.actorRole,
      action: params.action,
      target: params.target,
      details: params.details,
      ipAddress: params.ipAddress || '127.0.0.1',
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    console.warn('Payment audit log write warning:', err.message);
  }
}

async function writePaymentNotification(params: {
  organizationId: string;
  userId: string;
  title: string;
  message: string;
  link?: string;
}): Promise<void> {
  try {
    await Notification.create({
      id: `notif-${crypto.randomUUID()}`,
      organizationId: params.organizationId,
      userId: params.userId,
      title: params.title,
      message: params.message,
      type: 'system',
      link: params.link || '/billing',
      isRead: false,
    });
  } catch (err: any) {
    console.warn('Payment notification write warning:', err.message);
  }
}

async function notifySuperAdminsOfPurchase(params: {
  order: IPaymentOrder;
  companyName: string;
  buyerName: string;
  buyerEmail: string;
  isNewCompany: boolean;
  seatsGranted: number;
}): Promise<void> {
  try {
    const owners = await User.find({ isSuperAdmin: true }).select('_id organizationId email').lean();
    if (!owners.length) return;

    const amountInr = (Number(params.order.amountPaise || 0) / 100).toLocaleString('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    const label = params.isNewCompany ? 'New Company Purchase' : 'Plan / Seat Purchase';

    for (const owner of owners) {
      await writePaymentNotification({
        organizationId: owner.organizationId || 'org-reviewforge-default',
        userId: String(owner._id),
        title: `${label}: ${params.companyName} (₹${amountInr})`,
        message: `${params.buyerName} (${params.buyerEmail}) purchased ${params.order.planName} (+${params.seatsGranted} seats). Order: ${params.order.id}${params.order.razorpayPaymentId ? ` • Payment: ${params.order.razorpayPaymentId}` : ''}.`,
        link: '/super-admin',
      });
    }
  } catch (err) {
    console.warn('Super admin purchase alert warning:', (err as Error).message);
  }
}

/**
 * Atomically applies a verified payment order to the Organization's subscription.
 * Guarded by `appliedOrderIds` so duplicate `/verify` + webhook calls never double-credit seats.
 */
async function applySubscriptionForOrder(order: IPaymentOrder): Promise<void> {
  const plan = getBillingPlanById(order.planId);
  if (!plan) return;

  const existingOrg = await Organization.findOne({ id: order.organizationId });
  if (!existingOrg) return;

  const currentSub = existingOrg.subscription;
  const alreadyApplied = currentSub?.appliedOrderIds?.includes(order.id);
  if (alreadyApplied) {
    if (!order.subscriptionApplied) {
      await PaymentOrder.updateOne({ id: order.id }, { $set: { subscriptionApplied: true } });
    }
    return;
  }

  const now = new Date();
  const baseEnd =
    currentSub?.currentPeriodEnd && new Date(currentSub.currentPeriodEnd) > now
      ? new Date(currentSub.currentPeriodEnd)
      : now;

  const newPeriodEnd = new Date(baseEnd.getTime() + plan.durationDays * 24 * 60 * 60 * 1000);
  const seatsGranted = order.orderDetails?.seatsGranted || plan.seatsPerUnit * order.quantity;

  const updateOp: Record<string, any> =
    plan.category === 'addon'
      ? {
          $inc: { 'subscription.seatLimit': seatsGranted },
          $set: {
            'subscription.lastPaymentOrderId': order.id,
            'subscription.lastPaidAt': order.paidAt || now,
          },
          $addToSet: { 'subscription.appliedOrderIds': order.id },
        }
      : {
          $set: {
            'subscription.planId': plan.id,
            'subscription.planName': plan.name,
            'subscription.status': 'active',
            'subscription.seatLimit': Math.max(currentSub?.seatLimit || 0, seatsGranted),
            'subscription.currentPeriodStart': now,
            'subscription.currentPeriodEnd': newPeriodEnd,
            'subscription.lastPaymentOrderId': order.id,
            'subscription.lastPaidAt': order.paidAt || now,
          },
          $addToSet: { 'subscription.appliedOrderIds': order.id },
        };

  const updatedOrg = await Organization.findOneAndUpdate(
    {
      id: order.organizationId,
      'subscription.appliedOrderIds': { $ne: order.id },
    },
    updateOp,
    { new: true }
  );

  if (updatedOrg) {
    await PaymentOrder.updateOne({ id: order.id }, { $set: { subscriptionApplied: true } });
    await notifySuperAdminsOfPurchase({
      order,
      companyName: updatedOrg.name,
      buyerName: order.userName,
      buyerEmail: order.orderDetails?.billingEmail || order.userEmail,
      isNewCompany: false,
      seatsGranted,
    });
  }
}

interface FinalizeResult {
  order: IPaymentOrder;
  transitioned: boolean;
  alreadyProcessed: boolean;
}

/**
 * Authoritative gateway reconciliation helper shared by:
 * - POST /payments/verify
 * - POST /payments/webhook (payment.authorized, payment.captured, order.paid, payment.failed)
 * - POST /payments/orders/:id/sync
 *
 * Strictly validates order_id, exact paise amount, currency, and allowed state transitions.
 */
async function reconcileOrderWithGatewayPayment(params: {
  order: IPaymentOrder;
  payment: RazorpayPaymentEntity;
  source: PaymentEventSource;
  signatureVerified?: boolean;
  actorId?: string;
}): Promise<FinalizeResult> {
  const { order, payment, source, signatureVerified = false, actorId } = params;

  // 1. Verify order binding (prevents order-swap attacks)
  if (payment.order_id && payment.order_id !== order.razorpayOrderId) {
    throw new AppError(
      'Payment order mismatch: gateway payment does not belong to this order.',
      400,
      { code: 'ORDER_ID_MISMATCH' }
    );
  }

  // 2. Verify exact amount & currency match (server-authoritative integrity check)
  if (Number(payment.amount) !== Number(order.amountPaise)) {
    throw new AppError(
      'Payment amount mismatch detected against server-calculated order total.',
      400,
      {
        code: 'AMOUNT_MISMATCH',
        expectedPaise: order.amountPaise,
        receivedPaise: Number(payment.amount),
      }
    );
  }

  if ((payment.currency || '').toUpperCase() !== order.currency.toUpperCase()) {
    throw new AppError(
      'Payment currency mismatch detected against order currency.',
      400,
      {
        code: 'CURRENCY_MISMATCH',
        expectedCurrency: order.currency,
        receivedCurrency: payment.currency,
      }
    );
  }

  // 3. Determine authoritative target status
  let targetStatus: PaymentStatus = order.status;
  if (payment.status === 'captured') {
    targetStatus = 'Successful';
  } else if (payment.status === 'authorized') {
    targetStatus = 'Processing';
  } else if (payment.status === 'refunded') {
    targetStatus = 'Refunded';
  } else if (payment.status === 'failed') {
    targetStatus = 'Failed';
  } else if (payment.status === 'created') {
    targetStatus = 'Processing';
  }

  // 4. Reject illegal state downgrades (e.g. Successful -> Failed)
  if (!canTransitionPaymentStatus(order.status, targetStatus)) {
    return {
      order,
      transitioned: false,
      alreadyProcessed: true,
    };
  }

  // 5. Idempotency check if already at target status with same payment ID
  if (
    order.status === targetStatus &&
    order.razorpayPaymentId === payment.id &&
    (targetStatus !== 'Successful' || order.subscriptionApplied)
  ) {
    return {
      order,
      transitioned: false,
      alreadyProcessed: true,
    };
  }

  const details = extractGatewayPaymentDetails(payment);
  const now = new Date();

  const allowedSourceStatuses: PaymentStatus[] = (
    ['Pending', 'Processing', 'Successful', 'Failed', 'Cancelled', 'Refunded'] as PaymentStatus[]
  ).filter((st) => canTransitionPaymentStatus(st, targetStatus));

  const setFields: Record<string, any> = {
    status: targetStatus,
    razorpayPaymentId: payment.id,
    gatewayTransactionId: details.gatewayTransactionId,
    paymentMethod: details.paymentMethod,
    paymentMethodDetails: details.paymentMethodDetails,
    gatewayVerified: true,
    transactionTimestamp: payment.created_at ? new Date(payment.created_at * 1000) : now,
  };

  if (signatureVerified) {
    setFields.signatureVerified = true;
    setFields.verifiedAt = order.verifiedAt || now;
  }

  if (targetStatus === 'Successful') {
    setFields.paidAt = order.paidAt || now;
    setFields.verifiedAt = order.verifiedAt || now;
    setFields.failureCode = null;
    setFields.failureDescription = null;
  } else if (targetStatus === 'Failed') {
    setFields.failedAt = now;
    setFields.failureCode = payment.error_code || 'PAYMENT_FAILED';
    setFields.failureDescription =
      payment.error_description || 'Payment was declined or failed at the payment gateway.';
  } else if (targetStatus === 'Refunded') {
    setFields.refundedAt = order.refundedAt || now;
    setFields.refundAmountPaise = payment.amount_refunded ?? order.amountPaise;
  }

  const reasonMap: Record<PaymentStatus, string> = {
    Pending: 'Order awaiting payment',
    Processing: `Payment authorized at gateway (${payment.id}), awaiting capture`,
    Successful: `Payment captured and verified via ${source} (${payment.id})`,
    Failed: payment.error_description || `Payment failed at gateway (${payment.error_code || 'UNKNOWN'})`,
    Cancelled: 'Payment cancelled',
    Refunded: `Payment refunded (${payment.id})`,
  };

  let updatedOrder: IPaymentOrder | null = null;
  try {
    updatedOrder = await PaymentOrder.findOneAndUpdate(
      {
        id: order.id,
        organizationId: order.organizationId,
        status: { $in: allowedSourceStatuses },
      },
      {
        $set: setFields,
        $push: {
          statusHistory: {
            status: targetStatus,
            source,
            actorId: actorId || order.userId,
            reason: reasonMap[targetStatus],
            timestamp: now,
          },
        },
      },
      { new: true }
    );
  } catch (err: any) {
    // Duplicate razorpayPaymentId attached to another order -> block duplicate transaction!
    if (err?.code === 11000) {
      throw new AppError(
        'Duplicate transaction rejected: this payment ID is already associated with another order.',
        409,
        { code: 'DUPLICATE_PAYMENT_ID' }
      );
    }
    throw err;
  }

  if (!updatedOrder) {
    // Concurrent update won the race (e.g., webhook processed first) - return fresh state
    const fresh = await PaymentOrder.findOne({ id: order.id, organizationId: order.organizationId });
    if (fresh && fresh.status === 'Successful' && !fresh.subscriptionApplied) {
      await applySubscriptionForOrder(fresh);
      const synced = await PaymentOrder.findOne({ id: order.id, organizationId: order.organizationId });
      return { order: synced || fresh, transitioned: false, alreadyProcessed: true };
    }
    return { order: fresh || order, transitioned: false, alreadyProcessed: true };
  }

  if (updatedOrder.status === 'Successful') {
    await applySubscriptionForOrder(updatedOrder);
    const refreshed = await PaymentOrder.findOne({ id: updatedOrder.id });
    updatedOrder = refreshed || updatedOrder;

    await writePaymentNotification({
      organizationId: updatedOrder.organizationId,
      userId: updatedOrder.userId,
      title: 'Payment Verified & Plan Activated',
      message: `Your payment of ₹${updatedOrder.amount.toLocaleString('en-IN')} for ${updatedOrder.planName} has been confirmed (Order ${updatedOrder.id}).`,
    });
  }

  return {
    order: updatedOrder,
    transitioned: order.status !== updatedOrder.status,
    alreadyProcessed: false,
  };
}

/**
 * GET /api/v1/payments/plans
 * Returns server-authoritative billing plan catalog, active org subscription, and gateway readiness.
 */
export async function getBillingPlans(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const orgId = req.user?.organizationId || 'org-reviewforge-default';
    const org = await Organization.findOne({ id: orgId }).lean();

    res.status(200).json({
      success: true,
      data: {
        plans: getPublicPlansCatalog(),
        subscription: org?.subscription || {
          planId: 'free_trial',
          planName: 'Sandbox Evaluation',
          status: 'trial',
          seatLimit: 25,
          currentPeriodStart: null,
          currentPeriodEnd: null,
          lastPaymentOrderId: null,
          lastPaidAt: null,
        },
        gateway: getGatewayStatus(),
      },
    });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/v1/payments/status
 * Safe gateway configuration status check (never exposes secrets).
 */
export async function getPaymentGatewayStatus(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const orgId = req.user?.organizationId || 'org-reviewforge-default';
    const [org, orderStats] = await Promise.all([
      Organization.findOne({ id: orgId }).lean(),
      PaymentOrder.aggregate([
        { $match: { organizationId: orgId } },
        {
          $group: {
            _id: '$status',
            count: { $sum: 1 },
            totalAmountPaise: { $sum: '$amountPaise' },
          },
        },
      ]),
    ]);

    const summary = {
      totalOrders: 0,
      successfulOrders: 0,
      pendingOrders: 0,
      processingOrders: 0,
      failedOrders: 0,
      cancelledOrders: 0,
      refundedOrders: 0,
      totalPaidPaise: 0,
      totalPaidInr: 0,
    };

    for (const row of orderStats) {
      summary.totalOrders += row.count;
      if (row._id === 'Successful') {
        summary.successfulOrders = row.count;
        summary.totalPaidPaise = row.totalAmountPaise;
        summary.totalPaidInr = Number((row.totalAmountPaise / 100).toFixed(2));
      } else if (row._id === 'Pending') {
        summary.pendingOrders = row.count;
      } else if (row._id === 'Processing') {
        summary.processingOrders = row.count;
      } else if (row._id === 'Failed') {
        summary.failedOrders = row.count;
      } else if (row._id === 'Cancelled') {
        summary.cancelledOrders = row.count;
      } else if (row._id === 'Refunded') {
        summary.refundedOrders = row.count;
      }
    }

    res.status(200).json({
      success: true,
      data: {
        gateway: getGatewayStatus(),
        subscription: org?.subscription || {
          planId: 'free_trial',
          planName: 'Sandbox Evaluation',
          status: 'trial',
          seatLimit: 25,
        },
        summary,
      },
    });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /api/v1/payments/orders
 * Creates a server-calculated payment order via the official Razorpay Orders API.
 * Enforces idempotency via `Idempotency-Key` header or `idempotencyKey` body field.
 */
export async function createPaymentOrder(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const user = req.user;
    if (!user) {
      throw new AppError('Authentication required.', 401);
    }

    if (!isRazorpayConfigured()) {
      res.status(503).json({
        success: false,
        code: 'PAYMENT_GATEWAY_NOT_CONFIGURED',
        error:
          'Razorpay payment gateway is not configured on the server. Add valid RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET to server/.env and restart the server.',
      });
      return;
    }

    const parsed = createOrderSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        code: 'VALIDATION_ERROR',
        error: 'Invalid order request payload.',
        issues: parsed.error.issues.map((i) => ({
          field: i.path.join('.') || 'body',
          message: i.message,
        })),
      });
      return;
    }

    const { planId, quantity, billingDetails } = parsed.data;
    const headerKey =
      typeof req.headers['idempotency-key'] === 'string'
        ? req.headers['idempotency-key'].trim()
        : undefined;
    const idempotencyKey = parsed.data.idempotencyKey || headerKey || undefined;
    const orgId = user.organizationId || 'org-reviewforge-default';

    // Server-side authoritative pricing calculation
    let pricing;
    try {
      pricing = calculateServerOrderAmount(planId, quantity);
    } catch (err: any) {
      throw new AppError(err.message, 400, { code: 'INVALID_PLAN_OR_QUANTITY' });
    }

    // Check idempotency key to prevent duplicate orders on double-click / network retry
    if (idempotencyKey) {
      const existingOrder = await PaymentOrder.findOne({
        organizationId: orgId,
        idempotencyKey,
      });

      if (existingOrder) {
        if (existingOrder.planId !== planId || existingOrder.quantity !== quantity) {
          throw new AppError(
            'Idempotency key already used with different order parameters.',
            409,
            { code: 'IDEMPOTENCY_KEY_CONFLICT' }
          );
        }

        const keyId = getRazorpayKeyId();
        res.status(200).json({
          success: true,
          idempotentReplay: true,
          data: {
            order: existingOrder.toJSON(),
            checkout: {
              keyId,
              razorpayOrderId: existingOrder.razorpayOrderId,
              amount: existingOrder.amountPaise,
              currency: existingOrder.currency,
              name: 'ReviewForge',
              description: `${existingOrder.planName}${existingOrder.quantity > 1 ? ` (x${existingOrder.quantity})` : ''}`,
              prefill: {
                name: existingOrder.userName,
                email: billingDetails?.billingEmail || existingOrder.userEmail,
              },
              notes: {
                internalOrderId: existingOrder.id,
                organizationId: orgId,
                planId: existingOrder.planId,
              },
            },
          },
        });
        return;
      }
    }

    const internalOrderId = `ord_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
    const receipt = `rf_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`.slice(0, 40);

    // Fetch org info for invoice snapshot
    const org = await Organization.findOne({ id: orgId }).lean();
    const companyName = billingDetails?.companyName || org?.name || 'ReviewForge Organization';
    const billingEmail = (billingDetails?.billingEmail || user.email).toLowerCase();

    // Create real order with Razorpay API
    let gatewayOrder;
    try {
      gatewayOrder = await createGatewayOrder({
        amount: pricing.amountPaise,
        currency: pricing.currency,
        receipt,
        notes: {
          internalOrderId,
          organizationId: orgId,
          userId: String(user._id),
          planId: pricing.plan.id,
          quantity: String(pricing.quantity),
        },
      });
    } catch (gatewayErr: any) {
      const description =
        gatewayErr?.error?.description || gatewayErr?.message || 'Failed to create order with Razorpay.';
      console.error('Razorpay order creation error:', description);
      throw new AppError(`Payment gateway error: ${description}`, 502, {
        code: 'GATEWAY_ORDER_FAILED',
      });
    }

    const now = new Date();
    const orderDoc = await PaymentOrder.create({
      id: internalOrderId,
      organizationId: orgId,
      userId: String(user._id),
      userName: user.name,
      userEmail: user.email,
      planId: pricing.plan.id,
      planName: pricing.plan.name,
      planCategory: pricing.plan.category,
      quantity: pricing.quantity,
      amountPaise: pricing.amountPaise,
      amount: pricing.amountInr,
      subtotalPaise: pricing.subtotalPaise,
      taxPaise: pricing.taxPaise,
      taxRatePercent: pricing.taxRatePercent,
      currency: pricing.currency,
      receipt,
      gateway: 'razorpay',
      razorpayOrderId: gatewayOrder.id,
      paymentMethod: null,
      status: 'Pending',
      ...(idempotencyKey ? { idempotencyKey } : {}),
      signatureVerified: false,
      gatewayVerified: false,
      subscriptionApplied: false,
      transactionTimestamp: now,
      orderDetails: {
        planName: pricing.plan.name,
        planCategory: pricing.plan.category,
        billingCycle: pricing.plan.billingCycle,
        quantity: pricing.quantity,
        unitPricePaise: pricing.unitPricePaise,
        subtotalPaise: pricing.subtotalPaise,
        taxRatePercent: pricing.taxRatePercent,
        taxPaise: pricing.taxPaise,
        seatsGranted: pricing.seatsGranted,
        durationDays: pricing.plan.durationDays,
        features: pricing.plan.features,
        companyName,
        billingEmail,
        ...(billingDetails?.gstin ? { gstin: billingDetails.gstin } : {}),
        ...(billingDetails?.billingAddress ? { billingAddress: billingDetails.billingAddress } : {}),
      },
      statusHistory: [
        {
          status: 'Pending',
          source: 'client_checkout',
          actorId: String(user._id),
          reason: `Created Razorpay order ${gatewayOrder.id} for ₹${pricing.amountInr.toLocaleString('en-IN')}`,
          timestamp: now,
        },
      ],
      notes: {
        organizationId: orgId,
        planId: pricing.plan.id,
      },
    });

    await writePaymentAuditLog({
      organizationId: orgId,
      actorId: String(user._id),
      actorName: user.name,
      actorRole: user.role,
      action: 'PAYMENT_ORDER_CREATED',
      target: `${pricing.plan.name} (${orderDoc.id})`,
      details: `Initiated ₹${pricing.amountInr.toLocaleString('en-IN')} (${pricing.currency}) order via Razorpay (${gatewayOrder.id}).`,
      ipAddress: getClientIpSafe(req),
    });

    res.status(201).json({
      success: true,
      data: {
        order: orderDoc.toJSON(),
        checkout: {
          keyId: getRazorpayKeyId(),
          razorpayOrderId: gatewayOrder.id,
          amount: pricing.amountPaise,
          currency: pricing.currency,
          name: 'ReviewForge',
          description: `${pricing.plan.name}${pricing.quantity > 1 ? ` (x${pricing.quantity})` : ''} • Incl. ${pricing.taxRatePercent}% GST`,
          prefill: {
            name: user.name,
            email: billingEmail,
          },
          notes: {
            internalOrderId: orderDoc.id,
            organizationId: orgId,
            planId: pricing.plan.id,
          },
        },
      },
    });
  } catch (error: any) {
    // Handle concurrent idempotency race condition gracefully
    if (error?.code === 11000 && req.body?.idempotencyKey) {
      const orgId = req.user?.organizationId || 'org-reviewforge-default';
      const existing = await PaymentOrder.findOne({
        organizationId: orgId,
        idempotencyKey: req.body.idempotencyKey,
      });
      if (existing) {
        res.status(200).json({
          success: true,
          idempotentReplay: true,
          data: {
            order: existing.toJSON(),
            checkout: {
              keyId: getRazorpayKeyId(),
              razorpayOrderId: existing.razorpayOrderId,
              amount: existing.amountPaise,
              currency: existing.currency,
              name: 'ReviewForge',
              description: existing.planName,
              prefill: {
                name: existing.userName,
                email: existing.orderDetails?.billingEmail || existing.userEmail,
              },
            },
          },
        });
        return;
      }
    }
    next(error);
  }
}

/**
 * POST /api/v1/payments/verify
 * Securely verifies Razorpay payment signature (HMAC-SHA256) AND double-verifies
 * the live payment status, order_id, amount, and currency with Razorpay's API.
 */
export async function verifyPayment(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const user = req.user;
    if (!user) throw new AppError('Authentication required.', 401);

    if (!isRazorpayConfigured()) {
      res.status(503).json({
        success: false,
        code: 'PAYMENT_GATEWAY_NOT_CONFIGURED',
        error: 'Razorpay credentials are not configured on the server.',
      });
      return;
    }

    const parsed = verifyPaymentSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        code: 'VALIDATION_ERROR',
        error: 'Invalid payment verification payload.',
        issues: parsed.error.issues.map((i) => ({
          field: i.path.join('.'),
          message: i.message,
        })),
      });
      return;
    }

    const { orderId, razorpayOrderId, razorpayPaymentId, razorpaySignature } = parsed.data;
    const orgId = user.organizationId || 'org-reviewforge-default';

    const order = await PaymentOrder.findOne({ id: orderId, organizationId: orgId });
    if (!order) {
      throw new AppError('Payment order not found.', 404, { code: 'ORDER_NOT_FOUND' });
    }

    // Prevent order-swap attack
    if (order.razorpayOrderId !== razorpayOrderId) {
      await writePaymentAuditLog({
        organizationId: orgId,
        actorId: String(user._id),
        actorName: user.name,
        actorRole: user.role,
        action: 'PAYMENT_ORDER_MISMATCH',
        target: order.id,
        details: `Rejected verification due to razorpayOrderId mismatch (${razorpayOrderId}).`,
        ipAddress: getClientIpSafe(req),
      });
      throw new AppError('Order ID mismatch detected during verification.', 400, {
        code: 'ORDER_ID_MISMATCH',
      });
    }

    if (order.status === 'Refunded') {
      throw new AppError('This order has already been refunded.', 409, {
        code: 'ORDER_REFUNDED',
      });
    }

    // Idempotent replay check
    if (order.status === 'Successful' && order.razorpayPaymentId === razorpayPaymentId) {
      if (!order.subscriptionApplied) {
        await applySubscriptionForOrder(order);
      }
      res.status(200).json({
        success: true,
        alreadyVerified: true,
        message: 'Payment has already been verified and confirmed.',
        data: { order: order.toJSON() },
      });
      return;
    }

    // 1. Cryptographic HMAC-SHA256 signature verification (constant-time)
    const isValidSignature = verifyPaymentSignature({
      razorpayOrderId,
      razorpayPaymentId,
      razorpaySignature,
    });

    if (!isValidSignature) {
      await writePaymentAuditLog({
        organizationId: orgId,
        actorId: String(user._id),
        actorName: user.name,
        actorRole: user.role,
        action: 'PAYMENT_SIGNATURE_INVALID',
        target: order.id,
        details: `Invalid HMAC-SHA256 signature rejected for payment ${razorpayPaymentId}.`,
        ipAddress: getClientIpSafe(req),
      });
      res.status(400).json({
        success: false,
        code: 'INVALID_PAYMENT_SIGNATURE',
        error: 'Payment signature verification failed. Order has NOT been marked as paid.',
      });
      return;
    }

    // 2. Live gateway confirmation (never rely solely on client response)
    let gatewayPayment: RazorpayPaymentEntity;
    try {
      gatewayPayment = await fetchGatewayPayment(razorpayPaymentId);
    } catch (gatewayErr: any) {
      const msg = gatewayErr?.error?.description || gatewayErr?.message || 'Unable to confirm payment with Razorpay.';
      throw new AppError(`Gateway verification failed: ${msg}`, 502, {
        code: 'GATEWAY_VERIFY_FAILED',
      });
    }

    const result = await reconcileOrderWithGatewayPayment({
      order,
      payment: gatewayPayment,
      source: 'server_verify',
      signatureVerified: true,
      actorId: String(user._id),
    });

    if (result.order.status === 'Failed') {
      res.status(400).json({
        success: false,
        code: 'PAYMENT_FAILED',
        error: result.order.failureDescription || 'Payment failed at the gateway.',
        data: { order: result.order.toJSON() },
      });
      return;
    }

    await writePaymentAuditLog({
      organizationId: orgId,
      actorId: String(user._id),
      actorName: user.name,
      actorRole: user.role,
      action:
        result.order.status === 'Successful' ? 'PAYMENT_VERIFIED' : 'PAYMENT_PROCESSING',
      target: `${result.order.planName} (${result.order.id})`,
      details: `Verified Razorpay payment ${razorpayPaymentId} (${result.order.status}, method: ${result.order.paymentMethod || 'unknown'}).`,
      ipAddress: getClientIpSafe(req),
    });

    res.status(200).json({
      success: true,
      alreadyVerified: result.alreadyProcessed,
      message:
        result.order.status === 'Successful'
          ? 'Payment verified and subscription activated successfully.'
          : 'Payment signature verified and authorized. Final capture is processing.',
      data: {
        order: result.order.toJSON(),
      },
    });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /api/v1/payments/orders/:id/cancel
 * Marks a Pending or Processing order as Cancelled. Never downgrades Successful/Refunded.
 */
export async function cancelPaymentOrder(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const user = req.user;
    if (!user) throw new AppError('Authentication required.', 401);

    const orderId = getParamId(req.params.id);
    const parsed = cancelOrderSchema.safeParse(req.body || {});
    const reason = (parsed.success && parsed.data.reason) || 'Checkout dismissed by user';
    const orgId = user.organizationId || 'org-reviewforge-default';

    const order = await PaymentOrder.findOne({ id: orderId, organizationId: orgId });
    if (!order) {
      throw new AppError('Payment order not found.', 404, { code: 'ORDER_NOT_FOUND' });
    }

    if (order.status === 'Successful' || order.status === 'Refunded') {
      throw new AppError(
        `Cannot cancel an order that is already ${order.status}.`,
        409,
        { code: 'INVALID_STATUS_TRANSITION' }
      );
    }

    if (order.status === 'Cancelled') {
      res.status(200).json({
        success: true,
        message: 'Order is already cancelled.',
        data: { order: order.toJSON() },
      });
      return;
    }

    const now = new Date();
    const updated = await PaymentOrder.findOneAndUpdate(
      {
        id: orderId,
        organizationId: orgId,
        status: { $in: ['Pending', 'Processing', 'Failed'] },
      },
      {
        $set: {
          status: 'Cancelled',
          cancelledAt: now,
          cancellationReason: reason,
        },
        $push: {
          statusHistory: {
            status: 'Cancelled',
            source: 'client_checkout',
            actorId: String(user._id),
            reason,
            timestamp: now,
          },
        },
      },
      { new: true }
    );

    if (!updated) {
      const fresh = await PaymentOrder.findOne({ id: orderId, organizationId: orgId });
      throw new AppError(
        `Order status changed to '${fresh?.status}' and could not be cancelled.`,
        409,
        { code: 'INVALID_STATUS_TRANSITION' }
      );
    }

    await writePaymentAuditLog({
      organizationId: orgId,
      actorId: String(user._id),
      actorName: user.name,
      actorRole: user.role,
      action: 'PAYMENT_CANCELLED',
      target: orderId,
      details: reason,
      ipAddress: getClientIpSafe(req),
    });

    res.status(200).json({
      success: true,
      message: 'Payment order cancelled.',
      data: { order: updated.toJSON() },
    });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /api/v1/payments/orders/:id/failure
 * Safely records a failed payment attempt reported from checkout.
 * Never downgrades a Successful or Refunded order; checks gateway when payment ID is supplied.
 */
export async function recordPaymentFailure(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const user = req.user;
    if (!user) throw new AppError('Authentication required.', 401);

    const orderId = getParamId(req.params.id);
    const parsed = failureReportSchema.safeParse(req.body || {});
    if (!parsed.success) {
      throw new AppError('Invalid failure payload.', 400, { code: 'VALIDATION_ERROR' });
    }

    const orgId = user.organizationId || 'org-reviewforge-default';
    const order = await PaymentOrder.findOne({ id: orderId, organizationId: orgId });
    if (!order) {
      throw new AppError('Payment order not found.', 404, { code: 'ORDER_NOT_FOUND' });
    }

    // Never allow client failure reports to overwrite paid/refunded orders
    if (order.status === 'Successful' || order.status === 'Refunded') {
      res.status(200).json({
        success: true,
        message: `Ignored failure report because order is already ${order.status}.`,
        data: { order: order.toJSON() },
      });
      return;
    }

    // If gateway payment ID provided and Razorpay is configured, verify truth at gateway
    if (parsed.data.razorpayPaymentId && isRazorpayConfigured()) {
      try {
        const payment = await fetchGatewayPayment(parsed.data.razorpayPaymentId);
        if (payment.order_id === order.razorpayOrderId) {
          const reconciled = await reconcileOrderWithGatewayPayment({
            order,
            payment,
            source: 'client_checkout',
            actorId: String(user._id),
          });
          res.status(200).json({
            success: true,
            message:
              reconciled.order.status === 'Failed'
                ? 'Payment failure recorded.'
                : `Gateway reports order status as ${reconciled.order.status}.`,
            data: { order: reconciled.order.toJSON() },
          });
          return;
        }
      } catch {
        // Fall back to recording reported checkout error on Pending/Processing order
      }
    }

    const now = new Date();
    const errorCode = parsed.data.errorCode || 'PAYMENT_FAILED';
    const errorDescription =
      parsed.data.errorDescription || 'The payment could not be completed. Please try again.';

    const updated = await PaymentOrder.findOneAndUpdate(
      {
        id: orderId,
        organizationId: orgId,
        status: { $in: ['Pending', 'Processing', 'Failed'] },
      },
      {
        $set: {
          status: 'Failed',
          failedAt: now,
          failureCode: errorCode,
          failureDescription: errorDescription,
          ...(parsed.data.razorpayPaymentId ? { razorpayPaymentId: parsed.data.razorpayPaymentId } : {}),
        },
        $push: {
          statusHistory: {
            status: 'Failed',
            source: 'client_checkout',
            actorId: String(user._id),
            reason: `${errorCode}: ${errorDescription}`,
            timestamp: now,
          },
        },
      },
      { new: true }
    );

    if (!updated) {
      const fresh = await PaymentOrder.findOne({ id: orderId, organizationId: orgId });
      res.status(200).json({
        success: true,
        data: { order: (fresh || order).toJSON() },
      });
      return;
    }

    await writePaymentAuditLog({
      organizationId: orgId,
      actorId: String(user._id),
      actorName: user.name,
      actorRole: user.role,
      action: 'PAYMENT_FAILED',
      target: orderId,
      details: `${errorCode}: ${errorDescription}`,
      ipAddress: getClientIpSafe(req),
    });

    res.status(200).json({
      success: true,
      message: 'Payment failure recorded.',
      data: { order: updated.toJSON() },
    });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /api/v1/payments/orders/:id/sync
 * Reconciles order state directly with Razorpay (used after page refresh or network drops).
 */
export async function syncPaymentOrder(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const user = req.user;
    if (!user) throw new AppError('Authentication required.', 401);

    if (!isRazorpayConfigured()) {
      res.status(503).json({
        success: false,
        code: 'PAYMENT_GATEWAY_NOT_CONFIGURED',
        error: 'Razorpay credentials are not configured on the server.',
      });
      return;
    }

    const orderId = getParamId(req.params.id);
    const orgId = user.organizationId || 'org-reviewforge-default';

    const order = await PaymentOrder.findOne({ id: orderId, organizationId: orgId });
    if (!order) {
      throw new AppError('Payment order not found.', 404, { code: 'ORDER_NOT_FOUND' });
    }

    const payments = await fetchGatewayOrderPayments(order.razorpayOrderId);
    if (!payments.length) {
      res.status(200).json({
        success: true,
        message: 'No payment attempts recorded at the gateway yet.',
        data: { order: order.toJSON(), gatewayAttempts: 0 },
      });
      return;
    }

    // Prioritize captured -> refunded -> authorized -> created -> failed
    const priority: Record<string, number> = {
      captured: 5,
      refunded: 4,
      authorized: 3,
      created: 2,
      failed: 1,
    };

    const bestPayment = [...payments].sort(
      (a, b) => (priority[b.status] || 0) - (priority[a.status] || 0) || (b.created_at || 0) - (a.created_at || 0)
    )[0];

    const result = await reconcileOrderWithGatewayPayment({
      order,
      payment: bestPayment,
      source: 'gateway_sync',
      actorId: String(user._id),
    });

    res.status(200).json({
      success: true,
      synced: result.transitioned,
      message: `Synchronized order status with Razorpay: ${result.order.status}.`,
      data: {
        order: result.order.toJSON(),
        gatewayAttempts: payments.length,
      },
    });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /api/v1/payments/orders/:id/refund
 * Initiates a verified refund via the official Razorpay Refunds API (HR Admin only).
 */
export async function refundPaymentOrder(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const user = req.user;
    if (!user) throw new AppError('Authentication required.', 401);

    if (!isRazorpayConfigured()) {
      res.status(503).json({
        success: false,
        code: 'PAYMENT_GATEWAY_NOT_CONFIGURED',
        error: 'Razorpay credentials are not configured on the server.',
      });
      return;
    }

    const orderId = getParamId(req.params.id);
    const parsed = refundOrderSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        code: 'VALIDATION_ERROR',
        error: 'Invalid refund request.',
        issues: parsed.error.issues.map((i) => ({
          field: i.path.join('.'),
          message: i.message,
        })),
      });
      return;
    }

    const orgId = user.organizationId || 'org-reviewforge-default';
    const order = await PaymentOrder.findOne({ id: orderId, organizationId: orgId });
    if (!order) {
      throw new AppError('Payment order not found.', 404, { code: 'ORDER_NOT_FOUND' });
    }

    if (order.status !== 'Successful' || !order.razorpayPaymentId) {
      throw new AppError(
        `Only Successful verified orders with a payment ID can be refunded (current status: ${order.status}).`,
        409,
        { code: 'ORDER_NOT_REFUNDABLE' }
      );
    }

    const refundAmount = parsed.data.amountPaise ?? order.amountPaise;
    if (refundAmount > order.amountPaise) {
      throw new AppError('Refund amount cannot exceed the original paid amount.', 400, {
        code: 'INVALID_REFUND_AMOUNT',
      });
    }

    const refund = await createGatewayRefund(order.razorpayPaymentId, {
      amount: refundAmount,
      notes: {
        internalOrderId: order.id,
        organizationId: orgId,
        reason: parsed.data.reason,
        initiatedBy: String(user._id),
      },
    });

    const now = new Date();
    const isFullRefund = refundAmount >= order.amountPaise;
    const nextStatus: PaymentStatus = isFullRefund ? 'Refunded' : 'Successful';

    const updated = await PaymentOrder.findOneAndUpdate(
      { id: order.id, organizationId: orgId, status: 'Successful' },
      {
        $set: {
          status: nextStatus,
          refundedAt: now,
          refundId: refund.id,
          refundAmountPaise: refund.amount || refundAmount,
          refundReason: parsed.data.reason,
        },
        $push: {
          statusHistory: {
            status: nextStatus,
            source: 'admin_refund',
            actorId: String(user._id),
            reason: `Refund ${refund.id} initiated (₹${(refundAmount / 100).toLocaleString('en-IN')}): ${parsed.data.reason}`,
            timestamp: now,
          },
        },
      },
      { new: true }
    );

    await writePaymentAuditLog({
      organizationId: orgId,
      actorId: String(user._id),
      actorName: user.name,
      actorRole: user.role,
      action: 'PAYMENT_REFUNDED',
      target: order.id,
      details: `Issued refund ${refund.id} for ₹${(refundAmount / 100).toLocaleString('en-IN')}. Reason: ${parsed.data.reason}`,
      ipAddress: getClientIpSafe(req),
    });

    await writePaymentNotification({
      organizationId: orgId,
      userId: order.userId,
      title: isFullRefund ? 'Payment Refunded' : 'Partial Refund Issued',
      message: `Refund ${refund.id} of ₹${(refundAmount / 100).toLocaleString('en-IN')} has been initiated for Order ${order.id}.`,
    });

    res.status(200).json({
      success: true,
      message: isFullRefund ? 'Full refund processed successfully.' : 'Partial refund initiated.',
      data: {
        order: (updated || order).toJSON(),
        refund,
      },
    });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/v1/payments/orders
 * Lists organization payment orders with optional status filtering & pagination.
 */
export async function listPaymentOrders(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const orgId = req.user?.organizationId || 'org-reviewforge-default';
    const { status, page = '1', limit = '25' } = req.query;

    const filter: Record<string, any> = { organizationId: orgId };
    const allowedStatuses = ['Pending', 'Processing', 'Successful', 'Failed', 'Cancelled', 'Refunded'];
    if (typeof status === 'string' && allowedStatuses.includes(status)) {
      filter.status = status;
    }

    const pageNum = Math.max(1, parseInt(String(page), 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(String(limit), 10) || 25));
    const skip = (pageNum - 1) * limitNum;

    const [orders, total] = await Promise.all([
      PaymentOrder.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limitNum),
      PaymentOrder.countDocuments(filter),
    ]);

    res.status(200).json({
      success: true,
      data: orders.map((o) => o.toJSON()),
      pagination: {
        page: pageNum,
        limit: limitNum,
        total,
        totalPages: Math.max(1, Math.ceil(total / limitNum)),
      },
    });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/v1/payments/orders/:id
 * Retrieves a single payment order scoped to the caller's organization.
 */
export async function getPaymentOrderById(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const orderId = getParamId(req.params.id);
    const orgId = req.user?.organizationId || 'org-reviewforge-default';

    const order = await PaymentOrder.findOne({ id: orderId, organizationId: orgId });
    if (!order) {
      throw new AppError('Payment order not found.', 404, { code: 'ORDER_NOT_FOUND' });
    }

    res.status(200).json({
      success: true,
      data: order.toJSON(),
    });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /api/v1/payments/webhook
 * Public server-to-server webhook endpoint for Razorpay events.
 * Security:
 * 1. Verifies HMAC-SHA256 signature (`x-razorpay-signature`) against exact raw body bytes.
 * 2. Deduplicates webhook events atomically using `PaymentWebhookEvent.eventId` unique index.
 * 3. Reuses the exact same strict amount/currency/order reconciliation logic as `/verify`.
 */
export async function handleRazorpayWebhook(
  req: Request,
  res: Response
): Promise<void> {
  const rawBody: Buffer | string =
    (req as any).rawBody || (typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {}));
  const signatureHeader =
    typeof req.headers['x-razorpay-signature'] === 'string'
      ? req.headers['x-razorpay-signature']
      : undefined;
  const eventIdHeader =
    typeof req.headers['x-razorpay-event-id'] === 'string'
      ? req.headers['x-razorpay-event-id']
      : undefined;

  if (!isWebhookSecretConfigured()) {
    res.status(503).json({
      success: false,
      code: 'WEBHOOK_SECRET_NOT_CONFIGURED',
      error: 'RAZORPAY_WEBHOOK_SECRET is not configured on the server.',
    });
    return;
  }

  // 1. Mandatory cryptographic signature check
  const isValid = verifyWebhookSignature({ rawBody, signature: signatureHeader });
  if (!isValid) {
    res.status(401).json({
      success: false,
      code: 'INVALID_WEBHOOK_SIGNATURE',
      error: 'Invalid or missing Razorpay webhook signature.',
    });
    return;
  }

  // 2. Parse verified payload
  let payload: any;
  try {
    payload = Buffer.isBuffer(rawBody) ? JSON.parse(rawBody.toString('utf8')) : req.body;
  } catch {
    res.status(400).json({
      success: false,
      code: 'INVALID_WEBHOOK_PAYLOAD',
      error: 'Unable to parse webhook JSON payload.',
    });
    return;
  }

  const eventType = String(payload?.event || 'unknown');
  const paymentEntity: RazorpayPaymentEntity | undefined = payload?.payload?.payment?.entity;
  const orderEntity = payload?.payload?.order?.entity;
  const refundEntity = payload?.payload?.refund?.entity;
  const razorpayOrderId: string | null = paymentEntity?.order_id || orderEntity?.id || null;
  const razorpayPaymentId: string | null = paymentEntity?.id || refundEntity?.payment_id || null;
  const eventId = computeWebhookEventId(eventIdHeader, rawBody);

  // 3. Atomic idempotency guard
  try {
    await PaymentWebhookEvent.create({
      eventId,
      eventType,
      razorpayOrderId,
      razorpayPaymentId,
      signatureValid: true,
      processingStatus: 'processing',
      payloadSummary: {
        eventType,
        razorpayOrderId,
        razorpayPaymentId,
        amount: paymentEntity?.amount ?? orderEntity?.amount ?? refundEntity?.amount ?? null,
        currency: paymentEntity?.currency ?? orderEntity?.currency ?? refundEntity?.currency ?? null,
        status: paymentEntity?.status ?? orderEntity?.status ?? refundEntity?.status ?? null,
      },
      receivedAt: new Date(),
    });
  } catch (err: any) {
    if (err?.code === 11000) {
      // Duplicate webhook event - return 200 so Razorpay stops retrying
      res.status(200).json({
        success: true,
        duplicate: true,
        eventId,
        message: 'Duplicate webhook event ignored safely (idempotent).',
      });
      return;
    }
    console.error('Webhook idempotency record error:', err);
    res.status(500).json({ success: false, error: 'Failed recording webhook event.' });
    return;
  }

  // 4. Process verified event
  try {
    let order = razorpayOrderId
      ? await PaymentOrder.findOne({ razorpayOrderId })
      : razorpayPaymentId
      ? await PaymentOrder.findOne({ razorpayPaymentId })
      : null;

    if (!order) {
      await PaymentWebhookEvent.updateOne(
        { eventId },
        { $set: { processingStatus: 'ignored', processedAt: new Date(), errorMessage: 'No matching local order found' } }
      );
      res.status(200).json({
        success: true,
        ignored: true,
        eventId,
        message: 'Webhook verified; no matching local order found.',
      });
      return;
    }

    let activeOrder: IPaymentOrder = order;

    if (
      (eventType === 'payment.authorized' ||
        eventType === 'payment.captured' ||
        eventType === 'payment.failed' ||
        eventType === 'order.paid') &&
      paymentEntity
    ) {
      // Ensure order.paid treats captured payment as Successful
      const effectivePayment: RazorpayPaymentEntity =
        eventType === 'order.paid' && paymentEntity.status !== 'captured'
          ? { ...paymentEntity, status: 'captured' }
          : paymentEntity;

      const reconciled = await reconcileOrderWithGatewayPayment({
        order: activeOrder,
        payment: effectivePayment,
        source: 'webhook',
        signatureVerified: true,
      });
      activeOrder = reconciled.order;

      // Auto-provision brand-new customer company if webhook arrived before/instead of browser /verify
      if (activeOrder.status === 'Successful' && activeOrder.pendingOnboarding) {
        try {
          const prov = await provisionTenantFromOrder(activeOrder);
          activeOrder = prov.order;
        } catch (provErr: any) {
          console.error('Webhook tenant auto-provisioning error:', provErr?.message || provErr);
        }
      }

      await writePaymentAuditLog({
        organizationId: activeOrder.organizationId,
        actorId: 'razorpay_webhook',
        actorName: 'Razorpay Webhook',
        actorRole: 'system',
        action: `WEBHOOK_${eventType.replace(/\./g, '_').toUpperCase()}`,
        target: activeOrder.id,
        details: `Processed ${eventType} (eventId: ${eventId}). Order status: ${activeOrder.status}.`,
      });
    } else if ((eventType === 'refund.created' || eventType === 'refund.processed') && refundEntity) {
      const now = new Date();
      const refundAmount = Number(refundEntity.amount || 0);
      const isFullRefund = refundAmount >= activeOrder.amountPaise;
      const nextStatus: PaymentStatus = isFullRefund ? 'Refunded' : activeOrder.status;

      const updated = await PaymentOrder.findOneAndUpdate(
        { id: activeOrder.id, organizationId: activeOrder.organizationId },
        {
          $set: {
            status: nextStatus,
            refundedAt: activeOrder.refundedAt || now,
            refundId: refundEntity.id || activeOrder.refundId,
            refundAmountPaise: refundAmount || activeOrder.refundAmountPaise,
          },
          $push: {
            statusHistory: {
              status: nextStatus,
              source: 'webhook',
              actorId: 'razorpay_webhook',
              reason: `Webhook ${eventType}: refund ${refundEntity.id} (₹${(refundAmount / 100).toLocaleString('en-IN')})`,
              timestamp: now,
            },
          },
        },
        { new: true }
      );
      if (updated) activeOrder = updated;

      await writePaymentAuditLog({
        organizationId: activeOrder.organizationId,
        actorId: 'razorpay_webhook',
        actorName: 'Razorpay Webhook',
        actorRole: 'system',
        action: `WEBHOOK_${eventType.replace(/\./g, '_').toUpperCase()}`,
        target: activeOrder.id,
        details: `Processed refund event ${eventType} (${refundEntity.id}). Status: ${activeOrder.status}.`,
      });
    } else {
      await PaymentWebhookEvent.updateOne(
        { eventId },
        { $set: { processingStatus: 'ignored', processedAt: new Date() } }
      );
      res.status(200).json({
        success: true,
        ignored: true,
        eventId,
        message: `Event '${eventType}' verified and acknowledged.`,
      });
      return;
    }

    await PaymentWebhookEvent.updateOne(
      { eventId },
      { $set: { processingStatus: 'processed', processedAt: new Date() } }
    );

    res.status(200).json({
      success: true,
      eventId,
      eventType,
      orderId: activeOrder.id,
      status: activeOrder.status,
    });
  } catch (err: any) {
    console.error(`Webhook processing failed for ${eventId}:`, err);
    await PaymentWebhookEvent.updateOne(
      { eventId },
      {
        $set: {
          processingStatus: 'failed',
          errorMessage: err?.message || 'Unknown processing error',
          processedAt: new Date(),
        },
      }
    );
    res.status(500).json({
      success: false,
      error: 'Webhook processing error.',
    });
  }
}

/* =========================================================================
 * PUBLIC MULTI-TENANT SAAS PURCHASE & AUTO-ONBOARDING FLOW
 * Allows brand-new companies to purchase a plan and receive their own
 * completely isolated ReviewForge Organization + HR Admin workspace.
 * They NEVER access the website owner's organization or credentials.
 * ========================================================================= */

const publicCheckoutOrderSchema = z
  .object({
    planId: z.enum(['starter_cycle', 'growth_annual', 'enterprise_annual']),
    companyName: z.string().trim().min(2, 'Company name must be at least 2 characters').max(120),
    industry: z.string().trim().max(100).optional().default('Technology & SaaS'),
    adminName: z.string().trim().min(2, 'Full name must be at least 2 characters').max(100),
    adminEmail: z.string().trim().email('Please provide a valid work email address').max(150),
    password: z.string().min(8, 'Password must be at least 8 characters long').max(128),
    gstin: z
      .string()
      .trim()
      .toUpperCase()
      .refine((val) => val === '' || GSTIN_REGEX.test(val), 'Invalid GSTIN format (15 characters)')
      .optional(),
    billingAddress: z.string().trim().max(300).optional(),
    idempotencyKey: z.string().trim().min(8).max(128).optional(),
  })
  .strict();

const publicCancelFailureSchema = z
  .object({
    razorpayOrderId: z.string().trim().min(4).max(80),
    razorpayPaymentId: z.string().trim().max(80).optional(),
    errorCode: z.string().trim().max(80).optional(),
    errorDescription: z.string().trim().max(400).optional(),
    reason: z.string().trim().max(300).optional(),
  })
  .strict();

function slugifyOrgName(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return base || 'company';
}

/**
 * Idempotently provisions an isolated Organization + HR Admin User for a verified
 * public checkout PaymentOrder. Safe under concurrent `/verify` + webhook delivery.
 */
async function provisionTenantFromOrder(order: IPaymentOrder): Promise<{
  order: IPaymentOrder;
  organization: IOrganization | null;
  user: IUser | null;
}> {
  // Already provisioned? Return existing entities cleanly
  if (order.provisionedOrganizationId && order.provisionedUserId) {
    const [existingOrg, existingUser] = await Promise.all([
      Organization.findOne({ id: order.provisionedOrganizationId }),
      User.findById(order.provisionedUserId),
    ]);
    return { order, organization: existingOrg, user: existingUser };
  }

  const onboarding = order.pendingOnboarding;
  if (!onboarding) {
    return { order, organization: null, user: null };
  }

  const normalizedEmail = onboarding.adminEmail.toLowerCase().trim();
  const plan = getBillingPlanById(order.planId);
  const now = new Date();
  const durationDays = plan?.durationDays || 365;
  const periodEnd = new Date(now.getTime() + durationDays * 24 * 60 * 60 * 1000);
  const seatLimit = order.orderDetails?.seatsGranted || plan?.seatsPerUnit || 25;

  // Check if user already provisioned by a racing webhook/verify call
  let user = await User.findOne({ email: normalizedEmail });
  let org: IOrganization | null = null;

  if (user) {
    org = await Organization.findOne({ id: user.organizationId });
  } else {
    const suffix = crypto.randomBytes(4).toString('hex');
    const orgSlug = `${slugifyOrgName(onboarding.companyName)}-${suffix}`;
    const orgId = `org_${orgSlug}`;

    org = await Organization.create({
      id: orgId,
      name: onboarding.companyName,
      slug: orgSlug,
      industry: onboarding.industry || 'Technology & SaaS',
      subscription: {
        planId: plan?.id || order.planId,
        planName: plan?.name || order.planName,
        status: 'active',
        seatLimit,
        currentPeriodStart: now,
        currentPeriodEnd: periodEnd,
        lastPaymentOrderId: order.id,
        lastPaidAt: order.paidAt || now,
        appliedOrderIds: [order.id],
      },
    });

    try {
      user = await User.create({
        name: onboarding.adminName,
        email: normalizedEmail,
        passwordHash: onboarding.passwordHash,
        role: 'hr_admin',
        organizationId: org.id,
        status: 'active',
        lastLoginAt: now,
      });
    } catch (err: any) {
      if (err?.code === 11000) {
        // Race condition: fetch user created by concurrent call and clean up unused org
        await Organization.deleteOne({ id: org.id }).catch(() => {});
        user = await User.findOne({ email: normalizedEmail });
        if (user) org = await Organization.findOne({ id: user.organizationId });
      } else {
        throw err;
      }
    }
  }

  if (org && user) {
    const updatedOrder = await PaymentOrder.findOneAndUpdate(
      { id: order.id },
      {
        $set: {
          organizationId: org.id,
          userId: String(user._id),
          provisionedOrganizationId: org.id,
          provisionedUserId: String(user._id),
          subscriptionApplied: true,
        },
        $unset: { pendingOnboarding: 1 },
      },
      { new: true }
    );

    await writePaymentAuditLog({
      organizationId: org.id,
      actorId: String(user._id),
      actorName: user.name,
      actorRole: 'hr_admin',
      action: 'TENANT_PROVISIONED_ON_PAYMENT',
      target: `${org.name} (${org.id})`,
      details: `Provisioned isolated workspace on ${order.planName} after verified Razorpay payment (${order.razorpayPaymentId || order.id}).`,
    });

    await writePaymentNotification({
      organizationId: org.id,
      userId: String(user._id),
      title: `Welcome to ReviewForge, ${org.name}!`,
      message: `Your ${order.planName} subscription (${seatLimit} seats) is now active. Start by adding departments and employees.`,
    });

    await notifySuperAdminsOfPurchase({
      order: updatedOrder || order,
      companyName: org.name,
      buyerName: user.name,
      buyerEmail: user.email,
      isNewCompany: true,
      seatsGranted: seatLimit,
    });

    return { order: updatedOrder || order, organization: org, user };
  }

  return { order, organization: org, user };
}

/**
 * GET /api/v1/payments/public/plans
 * Public SaaS pricing catalog for prospective new companies (excludes seat add-ons).
 */
export async function getPublicBillingPlans(
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const plans = getPublicPlansCatalog().filter((p) => p.category === 'subscription');
    res.status(200).json({
      success: true,
      data: {
        plans,
        gateway: getGatewayStatus(),
      },
    });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /api/v1/payments/public/orders
 * Public endpoint allowing a brand-new company to create a Razorpay order
 * before account activation. NO real User or Organization is created until
 * payment signature + live gateway capture succeed.
 */
export async function createPublicCheckoutOrder(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!isRazorpayConfigured()) {
      res.status(503).json({
        success: false,
        code: 'PAYMENT_GATEWAY_NOT_CONFIGURED',
        error:
          'Online checkout is temporarily unavailable because Razorpay credentials are not configured on the server.',
      });
      return;
    }

    const parsed = publicCheckoutOrderSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        code: 'VALIDATION_ERROR',
        error: parsed.error.issues[0]?.message || 'Please check your company and billing details.',
        issues: parsed.error.issues.map((i) => ({
          field: i.path.join('.') || 'body',
          message: i.message,
        })),
      });
      return;
    }

    const { planId, companyName, industry, adminName, adminEmail, password, gstin, billingAddress } =
      parsed.data;
    const normalizedEmail = adminEmail.toLowerCase().trim();
    const headerKey =
      typeof req.headers['idempotency-key'] === 'string'
        ? req.headers['idempotency-key'].trim()
        : undefined;
    const idempotencyKey = parsed.data.idempotencyKey || headerKey || undefined;

    // Prevent duplicate accounts: existing users should sign in & upgrade from /billing
    const existingUser = await User.findOne({ email: normalizedEmail }).lean();
    if (existingUser) {
      res.status(409).json({
        success: false,
        code: 'EMAIL_ALREADY_REGISTERED',
        error:
          'An account with this work email already exists. Please sign in and upgrade or add seats from Billing & Payments.',
      });
      return;
    }

    // Check idempotency replay for this public checkout attempt
    if (idempotencyKey) {
      const existingOrder = await PaymentOrder.findOne({
        idempotencyKey,
        userEmail: normalizedEmail,
      });
      if (existingOrder) {
        res.status(200).json({
          success: true,
          idempotentReplay: true,
          data: {
            order: existingOrder.toJSON(),
            checkout: {
              keyId: getRazorpayKeyId(),
              razorpayOrderId: existingOrder.razorpayOrderId,
              amount: existingOrder.amountPaise,
              currency: existingOrder.currency,
              name: 'ReviewForge',
              description: `${existingOrder.planName} • Incl. ${existingOrder.taxRatePercent}% GST`,
              prefill: {
                name: adminName,
                email: normalizedEmail,
              },
              notes: {
                internalOrderId: existingOrder.id,
                planId: existingOrder.planId,
                flow: 'public_onboarding',
              },
            },
          },
        });
        return;
      }
    }

    const pricing = calculateServerOrderAmount(planId, 1);
    const passwordHash = await User.hashPassword(password);
    const internalOrderId = `ord_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
    const pendingOrgId = `org-pending-${internalOrderId}`;
    const receipt = `rf_pub_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`.slice(0, 40);

    let gatewayOrder;
    try {
      gatewayOrder = await createGatewayOrder({
        amount: pricing.amountPaise,
        currency: pricing.currency,
        receipt,
        notes: {
          internalOrderId,
          flow: 'public_onboarding',
          companyName: companyName.slice(0, 60),
          planId: pricing.plan.id,
        },
      });
    } catch (gatewayErr: any) {
      const description =
        gatewayErr?.error?.description || gatewayErr?.message || 'Failed to create order with Razorpay.';
      throw new AppError(`Payment gateway error: ${description}`, 502, {
        code: 'GATEWAY_ORDER_FAILED',
      });
    }

    const now = new Date();
    const orderDoc = await PaymentOrder.create({
      id: internalOrderId,
      organizationId: pendingOrgId,
      userId: `pending-${internalOrderId}`,
      userName: adminName,
      userEmail: normalizedEmail,
      planId: pricing.plan.id,
      planName: pricing.plan.name,
      planCategory: pricing.plan.category,
      quantity: 1,
      amountPaise: pricing.amountPaise,
      amount: pricing.amountInr,
      subtotalPaise: pricing.subtotalPaise,
      taxPaise: pricing.taxPaise,
      taxRatePercent: pricing.taxRatePercent,
      currency: pricing.currency,
      receipt,
      gateway: 'razorpay',
      razorpayOrderId: gatewayOrder.id,
      paymentMethod: null,
      status: 'Pending',
      ...(idempotencyKey ? { idempotencyKey } : {}),
      signatureVerified: false,
      gatewayVerified: false,
      subscriptionApplied: false,
      pendingOnboarding: {
        companyName,
        industry,
        adminName,
        adminEmail: normalizedEmail,
        passwordHash,
      },
      transactionTimestamp: now,
      orderDetails: {
        planName: pricing.plan.name,
        planCategory: pricing.plan.category,
        billingCycle: pricing.plan.billingCycle,
        quantity: 1,
        unitPricePaise: pricing.unitPricePaise,
        subtotalPaise: pricing.subtotalPaise,
        taxRatePercent: pricing.taxRatePercent,
        taxPaise: pricing.taxPaise,
        seatsGranted: pricing.seatsGranted,
        durationDays: pricing.plan.durationDays,
        features: pricing.plan.features,
        companyName,
        billingEmail: normalizedEmail,
        ...(gstin ? { gstin } : {}),
        ...(billingAddress ? { billingAddress } : {}),
      },
      statusHistory: [
        {
          status: 'Pending',
          source: 'client_checkout',
          reason: `Public onboarding order created for ${companyName} (${gatewayOrder.id})`,
          timestamp: now,
        },
      ],
      notes: {
        flow: 'public_onboarding',
        planId: pricing.plan.id,
      },
    });

    res.status(201).json({
      success: true,
      data: {
        order: orderDoc.toJSON(),
        checkout: {
          keyId: getRazorpayKeyId(),
          razorpayOrderId: gatewayOrder.id,
          amount: pricing.amountPaise,
          currency: pricing.currency,
          name: 'ReviewForge',
          description: `${pricing.plan.name} • Incl. ${pricing.taxRatePercent}% GST`,
          prefill: {
            name: adminName,
            email: normalizedEmail,
          },
          notes: {
            internalOrderId: orderDoc.id,
            planId: pricing.plan.id,
            flow: 'public_onboarding',
          },
        },
      },
    });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /api/v1/payments/public/verify
 * Verifies Razorpay signature + live payment capture for a new company purchase,
 * provisions their isolated Organization + HR Admin account, and returns JWT tokens.
 */
export async function verifyPublicCheckoutPayment(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!isRazorpayConfigured()) {
      res.status(503).json({
        success: false,
        code: 'PAYMENT_GATEWAY_NOT_CONFIGURED',
        error: 'Razorpay credentials are not configured on the server.',
      });
      return;
    }

    const parsed = verifyPaymentSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        code: 'VALIDATION_ERROR',
        error: 'Invalid verification payload.',
        issues: parsed.error.issues.map((i) => ({
          field: i.path.join('.') || 'body',
          message: i.message,
        })),
      });
      return;
    }

    const { orderId, razorpayOrderId, razorpayPaymentId, razorpaySignature } = parsed.data;
    const order = await PaymentOrder.findOne({ id: orderId });
    if (!order || order.razorpayOrderId !== razorpayOrderId) {
      res.status(404).json({
        success: false,
        code: 'ORDER_NOT_FOUND',
        error: 'Matching checkout order was not found.',
      });
      return;
    }

    // Security guard: ensure this endpoint only verifies public onboarding orders
    if (!order.pendingOnboarding && !order.provisionedOrganizationId) {
      res.status(403).json({
        success: false,
        code: 'NOT_ONBOARDING_ORDER',
        error: 'This order belongs to an existing account. Please sign in to manage it.',
      });
      return;
    }

    const isValidSig = verifyPaymentSignature({
      razorpayOrderId,
      razorpayPaymentId,
      razorpaySignature,
    });
    if (!isValidSig) {
      res.status(400).json({
        success: false,
        code: 'INVALID_PAYMENT_SIGNATURE',
        error: 'Payment signature verification failed. Workspace has NOT been created.',
      });
      return;
    }

    const gatewayPayment = await fetchGatewayPayment(razorpayPaymentId);
    const result = await reconcileOrderWithGatewayPayment({
      order,
      payment: gatewayPayment,
      source: 'server_verify',
      signatureVerified: true,
    });

    if (result.order.status === 'Failed') {
      res.status(400).json({
        success: false,
        code: 'PAYMENT_FAILED',
        error: result.order.failureDescription || 'Payment failed at Razorpay.',
        data: { order: result.order.toJSON() },
      });
      return;
    }

    if (result.order.status !== 'Successful') {
      res.status(200).json({
        success: true,
        processing: true,
        message: 'Payment authorized and processing. Your workspace will activate automatically upon confirmation.',
        data: { order: result.order.toJSON() },
      });
      return;
    }

    const provisioned = await provisionTenantFromOrder(result.order);
    if (!provisioned.user || !provisioned.organization) {
      throw new AppError('Payment verified, but workspace provisioning encountered an issue. Please contact support with your Order ID.', 500);
    }

    const tokenPayload = {
      id: provisioned.user._id.toString(),
      email: provisioned.user.email,
      name: provisioned.user.name,
      role: provisioned.user.role,
      organizationId: provisioned.organization.id,
      employeeId: provisioned.user.employeeId,
    };

    const accessToken = await generateAccessToken(tokenPayload);
    const refreshToken = await generateRefreshToken(tokenPayload);
    provisioned.user.refreshToken = refreshToken;
    provisioned.user.lastLoginAt = new Date();
    await provisioned.user.save();

    res.status(200).json({
      success: true,
      message: `Payment verified! Welcome to ${provisioned.organization.name}.`,
      accessToken,
      refreshToken,
      user: provisioned.user.toJSON(),
      data: {
        order: provisioned.order.toJSON(),
        organization: provisioned.organization.toJSON(),
        user: provisioned.user.toJSON(),
        accessToken,
        refreshToken,
      },
    });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /api/v1/payments/public/orders/:id/cancel
 */
export async function cancelPublicCheckoutOrder(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const orderId = getParamId(req.params.id);
    const parsed = publicCancelFailureSchema.safeParse(req.body || {});
    if (!parsed.success) {
      throw new AppError('razorpayOrderId is required.', 400);
    }

    const order = await PaymentOrder.findOne({
      id: orderId,
      razorpayOrderId: parsed.data.razorpayOrderId,
      organizationId: { $regex: '^org-pending-' },
    });
    if (!order || order.status === 'Successful' || order.status === 'Refunded') {
      res.status(200).json({ success: true, ignored: true });
      return;
    }

    const now = new Date();
    const updated = await PaymentOrder.findOneAndUpdate(
      { id: orderId, status: { $in: ['Pending', 'Processing', 'Failed'] } },
      {
        $set: {
          status: 'Cancelled',
          cancelledAt: now,
          cancellationReason: parsed.data.reason || 'Checkout dismissed by new customer',
        },
        $push: {
          statusHistory: {
            status: 'Cancelled',
            source: 'client_checkout',
            reason: parsed.data.reason || 'Checkout dismissed by new customer',
            timestamp: now,
          },
        },
      },
      { new: true }
    );

    res.status(200).json({
      success: true,
      data: { order: (updated || order).toJSON() },
    });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /api/v1/payments/public/orders/:id/failure
 */
export async function recordPublicCheckoutFailure(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const orderId = getParamId(req.params.id);
    const parsed = publicCancelFailureSchema.safeParse(req.body || {});
    if (!parsed.success) {
      throw new AppError('razorpayOrderId is required.', 400);
    }

    const order = await PaymentOrder.findOne({
      id: orderId,
      razorpayOrderId: parsed.data.razorpayOrderId,
      organizationId: { $regex: '^org-pending-' },
    });
    if (!order || order.status === 'Successful' || order.status === 'Refunded') {
      res.status(200).json({ success: true, ignored: true });
      return;
    }

    const now = new Date();
    const updated = await PaymentOrder.findOneAndUpdate(
      { id: orderId, status: { $in: ['Pending', 'Processing', 'Failed'] } },
      {
        $set: {
          status: 'Failed',
          failedAt: now,
          failureCode: parsed.data.errorCode || 'PAYMENT_FAILED',
          failureDescription: parsed.data.errorDescription || 'Payment failed during checkout.',
          ...(parsed.data.razorpayPaymentId ? { razorpayPaymentId: parsed.data.razorpayPaymentId } : {}),
        },
        $push: {
          statusHistory: {
            status: 'Failed',
            source: 'client_checkout',
            reason: `${parsed.data.errorCode || 'PAYMENT_FAILED'}: ${parsed.data.errorDescription || 'Payment failed'}`,
            timestamp: now,
          },
        },
      },
      { new: true }
    );

    res.status(200).json({
      success: true,
      data: { order: (updated || order).toJSON() },
    });
  } catch (error) {
    next(error);
  }
}
