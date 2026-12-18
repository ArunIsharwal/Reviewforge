# Razorpay Payment Gateway Integration Guide — ReviewForge

This guide documents the production-ready **Razorpay** payment integration for ReviewForge (optimized for the Indian market: **UPI, Credit/Debit Cards, Net Banking, Wallets, and EMI**).

---

## 1. Complete Payment Flow

```text
HR Admin (/billing)
   │
   ├─ 1. Selects plan / seat pack + optional GSTIN & billing details
   ├─ 2. Clicks "Pay Now" (generates stable Idempotency-Key per cart state)
   ▼
Express Backend (POST /api/v1/payments/orders)
   │
   ├─ 3. Verifies JWT + HR Admin role
   ├─ 4. Looks up authoritative plan price & calculates 18% GST in integer paise
   │     (Any client-supplied amount/currency/status is rejected by strict Zod schema)
   ├─ 5. Checks Idempotency-Key to prevent duplicate order creation
   ├─ 6. Calls official Razorpay SDK: razorpay.orders.create(...)
   ├─ 7. Saves PaymentOrder (status: 'Pending') & AuditLog to MongoDB
   └─ 8. Returns order + safe checkout payload (public keyId only)
   ▼
Official Razorpay Checkout Modal (checkout.razorpay.com/v1/checkout.js)
   │
   ├─ Success ───────► POST /api/v1/payments/verify
   │                     • Verifies HMAC-SHA256(order_id|payment_id, KEY_SECRET)
   │                     • Double-verifies live payment status, order_id, amount, currency via Razorpay API
   │                     • Atomically updates PaymentOrder ('Successful' or 'Processing')
   │                     • Atomically activates/expands Organization.subscription (guarded against duplicates)
   │
   ├─ Failed ────────► POST /api/v1/payments/orders/:id/failure
   │                     • Confirms truth with Razorpay if payment_id exists
   │                     • Records 'Failed' state + code/reason (never downgrades 'Successful')
   │
   ├─ Dismiss/Cancel ► POST /api/v1/payments/orders/:id/cancel
   │                     • Marks 'Pending'/'Processing' order as 'Cancelled'
   │
   └─ Async Webhook ─► POST /api/v1/payments/webhook
                         • Verifies HMAC-SHA256(rawBody, WEBHOOK_SECRET)
                         • Deduplicates eventId via PaymentWebhookEvent unique index
                         • Handles payment.authorized, payment.captured, order.paid,
                           payment.failed, refund.created, refund.processed
```

**Network Drop / Page Refresh Recovery:**
- Active order ID is stored in URL query (`?orderId=...`) and `sessionStorage`.
- On refresh or network failure during `/verify`, the UI calls `POST /api/v1/payments/orders/:id/sync` to reconcile directly with Razorpay API without asking the user to pay twice.

---

## 2. Environment Variables

### Backend (`server/.env`) — NEVER commit real secrets to Git
```env
RAZORPAY_KEY_ID=rzp_test_your_key_id_here
RAZORPAY_KEY_SECRET=your_razorpay_key_secret_here
RAZORPAY_WEBHOOK_SECRET=your_razorpay_webhook_secret_here
RAZORPAY_CURRENCY=INR
```

### Frontend (`client/.env.local`)
No Razorpay secrets are needed or permitted in `client/`. The backend safely sends only the public `keyId` when creating an order.

---

## 3. Creating & Configuring Your Razorpay Account

1. Sign up at [https://dashboard.razorpay.com](https://dashboard.razorpay.com).
2. Switch the dashboard toggle (top bar) to **Test Mode** during development.
3. No real money is charged in Test Mode.
4. Go to **Account & Settings → API Keys**:
   - Click **Generate Test Key**.
   - Copy **Key ID** (`rzp_test_...`) → set as `RAZORPAY_KEY_ID` in `server/.env`.
   - Copy **Key Secret** → set as `RAZORPAY_KEY_SECRET` in `server/.env` (shown only once!).
5. Go to **Account & Settings → Payment Methods** and ensure UPI, Cards, Net Banking, and Wallets are enabled.

---

## 4. Configuring Webhooks

1. In Razorpay Dashboard, go to **Account & Settings → Webhooks → + Add New Webhook**.
2. **Webhook URL:**
   - **Production (Render):** `https://<your-render-backend>/api/v1/payments/webhook`
   - **Local testing (with ngrok / Cloudflare Tunnel):**
     ```bash
     ngrok http 5000
     # Use: https://<your-ngrok-id>.ngrok-free.app/api/v1/payments/webhook
     ```
3. **Secret:** Generate a strong random secret (24+ chars) and paste the exact same value into `RAZORPAY_WEBHOOK_SECRET` in `server/.env` (and Render Environment Variables).
4. **Active Events to Enable:**
   - `payment.authorized`
   - `payment.captured`
   - `payment.failed`
   - `order.paid`
   - `refund.created`
   - `refund.processed`
5. Click **Create Webhook**.

---

## 5. Payment States Managed

| State | Meaning |
| :--- | :--- |
| `Pending` | Order created on backend & Razorpay; checkout not yet completed |
| `Processing` | Payment authorized at gateway; awaiting capture confirmation |
| `Successful` | HMAC signature + gateway payment verified; subscription activated |
| `Failed` | Payment declined or failed (error code & description recorded) |
| `Cancelled` | User dismissed checkout or HR Admin cancelled pending order |
| `Refunded` | Full refund processed via Razorpay Refunds API / webhook |

Terminal state protection prevents downgrading `Successful` or `Refunded` orders back to `Pending`, `Failed`, or `Cancelled`.

---

## 6. Running & Testing Locally

1. Ensure `server/.env` has valid MongoDB Atlas/local URI, JWT secrets, and Razorpay **Test Mode** keys.
2. Build and start backend:
   ```bash
   npm run build:server
   npm run start:server
   ```
3. Start frontend:
   ```bash
   npm run dev:client
   ```
4. Sign in as **HR Administrator** (`admin@gmail.com` / `Admin@123`).
5. Navigate to **Administration → Billing & Payments** (`/billing`).
6. Select a plan or seat pack, click **Pay Now**, and test using Razorpay Test Mode credentials:
   - **Test UPI (Success):** `success@razorpay`
   - **Test UPI (Failure):** `failure@razorpay`
   - **Test Net Banking:** Select any bank → click **Success** or **Failure** on the simulated bank page.
   - **Test Cards:** Use Razorpay's official test cards from [Razorpay Test Card Docs](https://razorpay.com/docs/payments/payments/test-card-details/).

### Automated Backend Test Suite
Run the comprehensive automated Razorpay verification suite (zero real money used):
```bash
npm run build:server
npm run test:payments --prefix server
```
