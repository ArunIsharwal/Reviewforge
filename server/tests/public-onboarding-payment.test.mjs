/**
 * Verifies the Public Multi-Tenant SaaS Purchase & Auto-Onboarding Flow:
 * A brand-new company visits /get-started (NO login), buys a plan via Razorpay,
 * and receives its own isolated Organization + HR Admin workspace.
 */

import crypto from 'crypto';
import { EventEmitter } from 'events';
import { createApp } from '../dist/app.js';
import { connectDatabase, disconnectDatabase } from '../dist/config/database.js';
import { User } from '../dist/models/User.js';
import { Organization } from '../dist/models/Organization.js';
import { PaymentOrder } from '../dist/models/PaymentOrder.js';
import { AuditLog } from '../dist/models/AuditLog.js';
import { Notification } from '../dist/models/Notification.js';
import { setRazorpayGatewayAdapterForTesting } from '../dist/services/razorpay.service.js';

const TEST_KEY_ID = 'rzp_test_PublicOnboardKey1';
const TEST_KEY_SECRET = 'test_secret_public_onboard_key_99999';
const TEST_EMAIL = `newco_${Date.now()}@acme-onboarding-test.in`;
const TEST_COMPANY = 'Acme Onboarding Test Pvt Ltd';

const results = [];
function record(name, passed, detail = '') {
  results.push({ name, passed, detail });
  console.log(`${passed ? '✅' : '❌'} [${results.length}] ${name}${!passed && detail ? ` -> ${detail}` : ''}`);
}

function hmacHex(payload, secret) {
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

function dispatch(app, { method = 'GET', url = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = new EventEmitter();
    req.method = method.toUpperCase();
    req.url = url;
    req.path = url.split('?')[0];
    req.originalUrl = url;
    req.query = {};
    const lower = {};
    for (const [k, v] of Object.entries(headers)) lower[k.toLowerCase()] = v;
    req.headers = { 'x-bypass-rate-limit': 'test-secret', 'content-type': 'application/json', ...lower };
    req.socket = { remoteAddress: '127.0.0.1' };
    req.connection = req.socket;
    req.body = body ?? {};
    const resHeaders = {};
    const res = {
      statusCode: 200,
      headersSent: false,
      setHeader(k, v) { resHeaders[k.toLowerCase()] = v; },
      getHeader(k) { return resHeaders[k.toLowerCase()]; },
      removeHeader(k) { delete resHeaders[k.toLowerCase()]; },
      status(c) { this.statusCode = c; return this; },
      json(d) { this.headersSent = true; resolve({ status: this.statusCode, body: d }); return this; },
      send(d) { this.headersSent = true; resolve({ status: this.statusCode, body: d }); return this; },
      end(d) { this.headersSent = true; resolve({ status: this.statusCode, body: d }); },
    };
    app.handle(req, res, (err) => (err ? reject(err) : resolve({ status: 404, body: {} })));
  });
}

const mockOrders = new Map();
const mockPayments = new Map();
let seq = 1;

async function run() {
  const prevId = process.env.RAZORPAY_KEY_ID;
  const prevSec = process.env.RAZORPAY_KEY_SECRET;
  const createdOrderIds = [];
  let provisionedOrgId = null;

  try {
    console.log('\n🧪 Public Multi-Tenant SaaS Checkout & Onboarding Tests\n');
    await connectDatabase();

    process.env.RAZORPAY_KEY_ID = TEST_KEY_ID;
    process.env.RAZORPAY_KEY_SECRET = TEST_KEY_SECRET;
    setRazorpayGatewayAdapterForTesting({
      async createOrder(params) {
        const id = `order_Pub${seq++}`;
        const ent = { id, amount: params.amount, currency: params.currency, receipt: params.receipt, status: 'created', created_at: Math.floor(Date.now() / 1000) };
        mockOrders.set(id, ent);
        return ent;
      },
      async fetchPayment(paymentId) {
        return mockPayments.get(paymentId);
      },
      async fetchOrderPayments() { return []; },
      async refundPayment() { throw new Error('unused'); },
    });

    const app = createApp();

    // 1. Public plans endpoint works with NO auth header
    const plansRes = await dispatch(app, { method: 'GET', url: '/api/v1/payments/public/plans' });
    record(
      'GET /payments/public/plans works unauthenticated & returns 3 SaaS tiers',
      plansRes.status === 200 && plansRes.body?.data?.plans?.length === 3,
      `status=${plansRes.status}, count=${plansRes.body?.data?.plans?.length}`
    );

    // 2. Rejects existing owner email (must sign in instead)
    const ownerUser = await User.findOne({ role: 'hr_admin', organizationId: 'org-reviewforge-default' });
    if (ownerUser) {
      const dupRes = await dispatch(app, {
        method: 'POST',
        url: '/api/v1/payments/public/orders',
        body: {
          planId: 'growth_annual',
          companyName: 'Duplicate Corp',
          adminName: 'Existing Owner',
          adminEmail: ownerUser.email,
          password: 'StrongPassword123!',
        },
      });
      record(
        'Public checkout rejects already-registered email (409)',
        dupRes.status === 409 && dupRes.body?.code === 'EMAIL_ALREADY_REGISTERED',
        `status=${dupRes.status}`
      );
    }

    // 3. Create public checkout order (NO User/Org created yet, NO passwordHash leaked)
    const createRes = await dispatch(app, {
      method: 'POST',
      url: '/api/v1/payments/public/orders',
      body: {
        planId: 'growth_annual',
        companyName: TEST_COMPANY,
        adminName: 'Priya Sharma',
        adminEmail: TEST_EMAIL,
        password: 'SecureCompanyPass123!',
        gstin: '27AAPFU0939F1ZV',
      },
    });
    const order = createRes.body?.data?.order;
    if (order?.id) createdOrderIds.push(order.id);
    const userBeforePay = await User.findOne({ email: TEST_EMAIL });
    record(
      'Public order created with zero premature user & zero leaked passwordHash',
      createRes.status === 201 &&
        order?.amountPaise === 1769882 &&
        !userBeforePay &&
        !JSON.stringify(createRes.body).includes('passwordHash') &&
        !JSON.stringify(createRes.body).includes('pendingOnboarding'),
      `status=${createRes.status}, userBeforePay=${Boolean(userBeforePay)}`
    );

    // 4. Invalid signature rejected and NO workspace created
    const payId = `pay_Pub${seq++}`;
    mockPayments.set(payId, {
      id: payId,
      amount: order.amountPaise,
      currency: 'INR',
      status: 'captured',
      order_id: order.razorpayOrderId,
      method: 'upi',
      vpa: 'priya@okhdfcbank',
      acquirer_data: { upi_transaction_id: 'UPI999888777' },
      created_at: Math.floor(Date.now() / 1000),
    });

    const badVerify = await dispatch(app, {
      method: 'POST',
      url: '/api/v1/payments/public/verify',
      body: {
        orderId: order.id,
        razorpayOrderId: order.razorpayOrderId,
        razorpayPaymentId: payId,
        razorpaySignature: 'f'.repeat(64),
      },
    });
    record(
      'Invalid signature rejects provisioning (400) & creates no user',
      badVerify.status === 400 && !(await User.findOne({ email: TEST_EMAIL })),
      `status=${badVerify.status}`
    );

    // 5. Valid signature provisions isolated Organization + HR Admin User & returns JWTs
    const sig = hmacHex(`${order.razorpayOrderId}|${payId}`, TEST_KEY_SECRET);
    const goodVerify = await dispatch(app, {
      method: 'POST',
      url: '/api/v1/payments/public/verify',
      body: {
        orderId: order.id,
        razorpayOrderId: order.razorpayOrderId,
        razorpayPaymentId: payId,
        razorpaySignature: sig,
      },
    });
    const newOrg = goodVerify.body?.data?.organization;
    const newUser = goodVerify.body?.data?.user;
    const newToken = goodVerify.body?.accessToken;
    provisionedOrgId = newOrg?.id || null;
    record(
      'Verified payment auto-provisions isolated Organization + HR Admin + JWT',
      goodVerify.status === 200 &&
        newOrg?.id &&
        newOrg.id !== 'org-reviewforge-default' &&
        newOrg.subscription?.status === 'active' &&
        newOrg.subscription?.seatLimit === 75 &&
        newUser?.role === 'hr_admin' &&
        Boolean(newToken),
      `status=${goodVerify.status}, orgId=${newOrg?.id}`
    );

    // 6. Verify strict multi-tenant isolation: new company sees ONLY its own 1 order
    const tenantOrders = await dispatch(app, {
      method: 'GET',
      url: '/api/v1/payments/orders',
      headers: { Authorization: `Bearer ${newToken}` },
    });
    record(
      'New company HR Admin sees only its own order (strict tenant isolation)',
      tenantOrders.status === 200 &&
        tenantOrders.body?.data?.length === 1 &&
        tenantOrders.body.data[0].id === order.id,
      `status=${tenantOrders.status}, count=${tenantOrders.body?.data?.length}`
    );

    // 7. Cancel flow on abandoned checkout creates no user
    const cancelEmail = `abandoned_${Date.now()}@acme-test.in`;
    const abRes = await dispatch(app, {
      method: 'POST',
      url: '/api/v1/payments/public/orders',
      body: {
        planId: 'starter_cycle',
        companyName: 'Abandoned Corp',
        adminName: 'Test User',
        adminEmail: cancelEmail,
        password: 'StrongPassword123!',
      },
    });
    const abOrder = abRes.body?.data?.order;
    if (abOrder?.id) createdOrderIds.push(abOrder.id);
    const cancelRes = await dispatch(app, {
      method: 'POST',
      url: `/api/v1/payments/public/orders/${abOrder.id}/cancel`,
      body: { razorpayOrderId: abOrder.razorpayOrderId, reason: 'User dismissed' },
    });
    record(
      'Abandoned public checkout cancels cleanly with zero junk users created',
      cancelRes.status === 200 &&
        cancelRes.body?.data?.order?.status === 'Cancelled' &&
        !(await User.findOne({ email: cancelEmail })),
      `status=${cancelRes.status}`
    );
  } finally {
    try {
      if (createdOrderIds.length > 0) {
        await PaymentOrder.deleteMany({ id: { $in: createdOrderIds } });
      }
      if (provisionedOrgId) {
        await User.deleteMany({ organizationId: provisionedOrgId });
        await Organization.deleteOne({ id: provisionedOrgId });
        await AuditLog.deleteMany({ organizationId: provisionedOrgId });
        await Notification.deleteMany({ organizationId: provisionedOrgId });
      }
    } catch (e) {
      console.warn('Cleanup warning:', e.message);
    }
    if (prevId === undefined) delete process.env.RAZORPAY_KEY_ID;
    else process.env.RAZORPAY_KEY_ID = prevId;
    if (prevSec === undefined) delete process.env.RAZORPAY_KEY_SECRET;
    else process.env.RAZORPAY_KEY_SECRET = prevSec;
    setRazorpayGatewayAdapterForTesting(null);
    await disconnectDatabase().catch(() => {});
    const passed = results.filter((r) => r.passed).length;
    console.log(`\n📊 Public Multi-Tenant Checkout Summary: ${passed}/${results.length} PASSED\n`);
    process.exit(passed === results.length ? 0 : 1);
  }
}

void run();
