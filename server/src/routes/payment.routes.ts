import express from 'express';
import {
  getBillingPlans,
  getPublicBillingPlans,
  getPaymentGatewayStatus,
  createPaymentOrder,
  createPublicCheckoutOrder,
  verifyPayment,
  verifyPublicCheckoutPayment,
  cancelPaymentOrder,
  cancelPublicCheckoutOrder,
  recordPaymentFailure,
  recordPublicCheckoutFailure,
  syncPaymentOrder,
  refundPaymentOrder,
  listPaymentOrders,
  getPaymentOrderById,
  handleRazorpayWebhook,
} from '../controllers/payment.controller.js';
import { authenticate, requireRoles } from '../middleware/auth.js';
import { paymentRateLimiter } from '../middleware/rate-limiter.js';

const router = express.Router();

// Server-to-server Razorpay Webhook (authenticated strictly via HMAC-SHA256 x-razorpay-signature)
router.post('/webhook', handleRazorpayWebhook);

// Public SaaS Self-Serve Purchase & Workspace Onboarding Endpoints (for brand-new companies!)
router.get('/public/plans', getPublicBillingPlans);
router.post('/public/orders', paymentRateLimiter.middleware(), createPublicCheckoutOrder);
router.post('/public/verify', paymentRateLimiter.middleware(), verifyPublicCheckoutPayment);
router.post('/public/orders/:id/cancel', paymentRateLimiter.middleware(), cancelPublicCheckoutOrder);
router.post('/public/orders/:id/failure', paymentRateLimiter.middleware(), recordPublicCheckoutFailure);

// Authenticated routes below (for existing organizations & owner HR Admin)
router.use(authenticate);

// Plans catalog & gateway readiness (readable by authenticated users so UI can show active plan)
router.get('/plans', getBillingPlans);
router.get('/status', getPaymentGatewayStatus);

// Organization billing transactions & mutations (strictly restricted to HR Admin)
router.get('/orders', requireRoles('hr_admin'), listPaymentOrders);
router.get('/orders/:id', requireRoles('hr_admin'), getPaymentOrderById);
router.post('/orders', requireRoles('hr_admin'), paymentRateLimiter.middleware(), createPaymentOrder);
router.post('/verify', requireRoles('hr_admin'), paymentRateLimiter.middleware(), verifyPayment);
router.post('/orders/:id/cancel', requireRoles('hr_admin'), paymentRateLimiter.middleware(), cancelPaymentOrder);
router.post('/orders/:id/failure', requireRoles('hr_admin'), paymentRateLimiter.middleware(), recordPaymentFailure);
router.post('/orders/:id/sync', requireRoles('hr_admin'), paymentRateLimiter.middleware(), syncPaymentOrder);
router.post('/orders/:id/refund', requireRoles('hr_admin'), paymentRateLimiter.middleware(), refundPaymentOrder);

export default router;
