import crypto from 'crypto';
import Razorpay from 'razorpay';
import { config } from '../config/env.js';
import type { PaymentMethodType, PaymentStatus, IPaymentMethodDetails } from '../models/PaymentOrder.js';

export interface RazorpayOrderCreateParams {
  amount: number; // integer paise
  currency: string;
  receipt: string;
  notes?: Record<string, string>;
}

export interface RazorpayOrderEntity {
  id: string;
  entity: string;
  amount: number;
  amount_paid: number;
  amount_due: number;
  currency: string;
  receipt: string;
  status: string;
  created_at: number;
  notes?: Record<string, string>;
}

export interface RazorpayPaymentEntity {
  id: string;
  entity: string;
  amount: number;
  currency: string;
  status: string; // 'created' | 'authorized' | 'captured' | 'refunded' | 'failed'
  order_id: string;
  method?: string;
  amount_refunded?: number;
  refund_status?: string | null;
  captured?: boolean;
  description?: string;
  card_id?: string | null;
  card?: {
    network?: string;
    last4?: string;
    type?: string;
  };
  bank?: string | null;
  wallet?: string | null;
  vpa?: string | null;
  email?: string;
  contact?: string;
  error_code?: string | null;
  error_description?: string | null;
  acquirer_data?: {
    rrn?: string;
    upi_transaction_id?: string;
    bank_transaction_id?: string;
    auth_code?: string;
    arn?: string;
  };
  created_at?: number;
}

export interface RazorpayRefundEntity {
  id: string;
  entity: string;
  amount: number;
  currency: string;
  payment_id: string;
  status: string;
  notes?: Record<string, string>;
  created_at?: number;
}

/**
 * Dependency-injection contract so automated test suites can test verification,
 * idempotency, failure, webhook, and refund paths cleanly without charging real money.
 */
export interface RazorpayGatewayAdapter {
  createOrder(params: RazorpayOrderCreateParams): Promise<RazorpayOrderEntity>;
  fetchPayment(paymentId: string): Promise<RazorpayPaymentEntity>;
  fetchOrderPayments(orderId: string): Promise<RazorpayPaymentEntity[]>;
  refundPayment(
    paymentId: string,
    params: { amount?: number; notes?: Record<string, string>; receipt?: string }
  ): Promise<RazorpayRefundEntity>;
}

let cachedClient: Razorpay | null = null;
let cachedClientKey = '';
let customAdapter: RazorpayGatewayAdapter | null = null;

function cleanEnvValue(value: string | undefined): string {
  return (value || '').trim();
}

function isPlaceholder(value: string): boolean {
  const lower = value.toLowerCase();
  return (
    !value ||
    lower.includes('your_') ||
    lower.includes('replace_') ||
    lower.includes('placeholder') ||
    lower === 'undefined' ||
    lower === 'null'
  );
}

export function getRazorpayKeyId(): string {
  return cleanEnvValue(process.env.RAZORPAY_KEY_ID ?? config.RAZORPAY_KEY_ID);
}

export function getRazorpayKeySecret(): string {
  return cleanEnvValue(process.env.RAZORPAY_KEY_SECRET ?? config.RAZORPAY_KEY_SECRET);
}

export function getRazorpayWebhookSecret(): string {
  return cleanEnvValue(process.env.RAZORPAY_WEBHOOK_SECRET ?? config.RAZORPAY_WEBHOOK_SECRET);
}

export function isRazorpayConfigured(): boolean {
  if (customAdapter) return true;
  const keyId = getRazorpayKeyId();
  const keySecret = getRazorpayKeySecret();
  if (isPlaceholder(keyId) || isPlaceholder(keySecret)) return false;
  return /^rzp_(test|live)_[A-Za-z0-9]+$/.test(keyId) && keySecret.length >= 10;
}

export function isWebhookSecretConfigured(): boolean {
  const secret = getRazorpayWebhookSecret();
  return !isPlaceholder(secret) && secret.length >= 8;
}

export function getRazorpayMode(): 'test' | 'live' | 'unconfigured' {
  const keyId = getRazorpayKeyId();
  if (!isRazorpayConfigured()) return 'unconfigured';
  if (keyId.startsWith('rzp_live_')) return 'live';
  return 'test';
}

export function getGatewayStatus() {
  const configured = isRazorpayConfigured();
  const webhookConfigured = isWebhookSecretConfigured();
  const mode = getRazorpayMode();

  return {
    provider: 'razorpay' as const,
    configured,
    webhookConfigured,
    mode,
    currency: (process.env.RAZORPAY_CURRENCY || config.RAZORPAY_CURRENCY || 'INR').toUpperCase(),
    supportedMethods: ['upi', 'card', 'netbanking', 'wallet', 'emi'],
    message: configured
      ? `Razorpay ${mode === 'live' ? 'Live' : 'Test'} mode configured${webhookConfigured ? ' with webhook verification active' : ' (set RAZORPAY_WEBHOOK_SECRET for webhooks)'}.`
      : 'Razorpay credentials not yet configured. Set RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, and RAZORPAY_WEBHOOK_SECRET in server/.env.',
  };
}

/**
 * Only intended for automated server test suites (never exposed via HTTP routes).
 */
export function setRazorpayGatewayAdapterForTesting(adapter: RazorpayGatewayAdapter | null): void {
  customAdapter = adapter;
}

function getOfficialClient(): Razorpay {
  const keyId = getRazorpayKeyId();
  const keySecret = getRazorpayKeySecret();

  if (!isRazorpayConfigured()) {
    throw new Error('Razorpay API credentials are not configured on the server.');
  }

  const cacheKey = `${keyId}:${crypto.createHash('sha256').update(keySecret).digest('hex').slice(0, 8)}`;
  if (!cachedClient || cachedClientKey !== cacheKey) {
    cachedClient = new Razorpay({
      key_id: keyId,
      key_secret: keySecret,
    });
    cachedClientKey = cacheKey;
  }
  return cachedClient;
}

export async function createGatewayOrder(
  params: RazorpayOrderCreateParams
): Promise<RazorpayOrderEntity> {
  if (customAdapter) {
    return customAdapter.createOrder(params);
  }
  const client = getOfficialClient();
  const order = await client.orders.create({
    amount: params.amount,
    currency: params.currency,
    receipt: params.receipt,
    notes: params.notes,
  });
  return order as unknown as RazorpayOrderEntity;
}

export async function fetchGatewayPayment(paymentId: string): Promise<RazorpayPaymentEntity> {
  if (customAdapter) {
    return customAdapter.fetchPayment(paymentId);
  }
  const client = getOfficialClient();
  const payment = await client.payments.fetch(paymentId);
  return payment as unknown as RazorpayPaymentEntity;
}

export async function fetchGatewayOrderPayments(orderId: string): Promise<RazorpayPaymentEntity[]> {
  if (customAdapter) {
    return customAdapter.fetchOrderPayments(orderId);
  }
  const client = getOfficialClient();
  const result = await client.orders.fetchPayments(orderId);
  return ((result as any)?.items || []) as RazorpayPaymentEntity[];
}

export async function createGatewayRefund(
  paymentId: string,
  params: { amount?: number; notes?: Record<string, string>; receipt?: string }
): Promise<RazorpayRefundEntity> {
  if (customAdapter) {
    return customAdapter.refundPayment(paymentId, params);
  }
  const client = getOfficialClient();
  const refund = await client.payments.refund(paymentId, params);
  return refund as unknown as RazorpayRefundEntity;
}

/**
 * Constant-time string comparison to prevent timing side-channel attacks.
 */
function safeCompareHex(expectedHex: string, receivedHex: string): boolean {
  if (!expectedHex || !receivedHex) return false;
  const expected = Buffer.from(expectedHex.toLowerCase(), 'utf8');
  const received = Buffer.from(receivedHex.toLowerCase(), 'utf8');
  if (expected.length !== received.length) return false;
  return crypto.timingSafeEqual(expected, received);
}

/**
 * Verifies Razorpay Checkout payment signature:
 * HMAC-SHA256(razorpay_order_id + "|" + razorpay_payment_id, RAZORPAY_KEY_SECRET)
 */
export function verifyPaymentSignature(params: {
  razorpayOrderId: string;
  razorpayPaymentId: string;
  razorpaySignature: string;
  secretOverride?: string;
}): boolean {
  const secret = params.secretOverride ?? getRazorpayKeySecret();
  if (isPlaceholder(secret)) return false;
  if (!params.razorpayOrderId || !params.razorpayPaymentId || !params.razorpaySignature) {
    return false;
  }

  const payload = `${params.razorpayOrderId}|${params.razorpayPaymentId}`;
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  return safeCompareHex(expected, params.razorpaySignature.trim());
}

/**
 * Verifies Razorpay Webhook signature against the EXACT raw HTTP body bytes:
 * HMAC-SHA256(rawBody, RAZORPAY_WEBHOOK_SECRET)
 */
export function verifyWebhookSignature(params: {
  rawBody: Buffer | string;
  signature: string | undefined;
  secretOverride?: string;
}): boolean {
  const secret = params.secretOverride ?? getRazorpayWebhookSecret();
  if (isPlaceholder(secret) || !params.signature || !params.rawBody) {
    return false;
  }

  const bodyBuffer = Buffer.isBuffer(params.rawBody)
    ? params.rawBody
    : Buffer.from(params.rawBody, 'utf8');
  if (bodyBuffer.length === 0) return false;

  const expected = crypto.createHmac('sha256', secret).update(bodyBuffer).digest('hex');
  return safeCompareHex(expected, params.signature.trim());
}

/**
 * Computes a deterministic fallback webhook event ID when `x-razorpay-event-id` header is absent.
 */
export function computeWebhookEventId(headerEventId: string | undefined, rawBody: Buffer | string): string {
  const cleanHeader = (headerEventId || '').trim();
  if (cleanHeader) return cleanHeader;
  const hash = crypto
    .createHash('sha256')
    .update(Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8'))
    .digest('hex');
  return `evt_sha256_${hash.slice(0, 32)}`;
}

/**
 * Masks UPI VPAs so full personal identifiers aren't stored unnecessarily.
 * Example: "rahul.sharma@okaxis" -> "ra***@okaxis"
 */
function maskVpa(vpa: string | null | undefined): string | null {
  if (!vpa || typeof vpa !== 'string') return null;
  const atIdx = vpa.indexOf('@');
  if (atIdx <= 0) return '***';
  const handle = vpa.slice(0, atIdx);
  const provider = vpa.slice(atIdx);
  const prefix = handle.slice(0, Math.min(2, handle.length));
  return `${prefix}***${provider}`;
}

export function normalizePaymentMethod(method: string | undefined): PaymentMethodType {
  switch ((method || '').toLowerCase()) {
    case 'upi':
      return 'upi';
    case 'card':
      return 'card';
    case 'netbanking':
      return 'netbanking';
    case 'wallet':
      return 'wallet';
    case 'emi':
      return 'emi';
    case '':
      return null;
    default:
      return 'other';
  }
}

export function extractGatewayPaymentDetails(payment: RazorpayPaymentEntity): {
  paymentMethod: PaymentMethodType;
  paymentMethodDetails: IPaymentMethodDetails;
  gatewayTransactionId: string;
} {
  const acq = payment.acquirer_data || {};
  const gatewayTransactionId =
    acq.upi_transaction_id ||
    acq.rrn ||
    acq.bank_transaction_id ||
    acq.auth_code ||
    acq.arn ||
    payment.id;

  return {
    paymentMethod: normalizePaymentMethod(payment.method),
    paymentMethodDetails: {
      bank: payment.bank || null,
      wallet: payment.wallet || null,
      vpaMasked: maskVpa(payment.vpa),
      cardNetwork: payment.card?.network || null,
      cardLast4: payment.card?.last4 || null,
      cardType: payment.card?.type || null,
    },
    gatewayTransactionId,
  };
}

/**
 * Strict state transition matrix: prevents downgrading terminal states.
 * e.g. Successful can only move to Refunded (never back to Pending/Failed/Cancelled).
 */
const ALLOWED_STATUS_TRANSITIONS: Record<PaymentStatus, readonly PaymentStatus[]> = {
  Pending: ['Pending', 'Processing', 'Successful', 'Failed', 'Cancelled'],
  Processing: ['Processing', 'Successful', 'Failed', 'Cancelled'],
  Successful: ['Successful', 'Refunded'],
  Failed: ['Failed', 'Processing', 'Successful'], // retry or delayed webhook capture on same order
  Cancelled: ['Cancelled', 'Processing', 'Successful'], // delayed capture recovery if gateway took payment
  Refunded: ['Refunded'],
};

export function canTransitionPaymentStatus(from: PaymentStatus, to: PaymentStatus): boolean {
  return ALLOWED_STATUS_TRANSITIONS[from]?.includes(to) ?? false;
}
