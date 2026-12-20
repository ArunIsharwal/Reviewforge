'use client';

import React, { useState, useEffect, useRef, Suspense } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import {
  CheckCircle2,
  ShieldCheck,
  Lock,
  ArrowRight,
  Building2,
  CreditCard,
  Smartphone,
  Landmark,
  Wallet,
  AlertTriangle,
  Loader2,
  XCircle,
  Ban,
  Receipt,
  Clock,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter } from '@/components/ui/card';
import { apiClient, ApiError, UserSession } from '@/lib/api-client';
import { DataRepository } from '@/lib/storage/repository';
import {
  BillingPlan,
  CheckoutInitPayload,
  PaymentGatewayStatus,
  PaymentOrder,
} from '@/types';
import {
  loadRazorpayScript,
  formatInrFromPaise,
  formatPaymentMethodLabel,
} from '@/lib/payments/razorpay-checkout';

const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;

type FlowState =
  | { type: 'idle' }
  | { type: 'creating_order' }
  | { type: 'checkout_open'; order: PaymentOrder }
  | { type: 'verifying'; order: PaymentOrder }
  | { type: 'success'; order: PaymentOrder; orgName: string; userEmail: string }
  | { type: 'processing'; order: PaymentOrder; message: string }
  | { type: 'failed'; order: PaymentOrder; error: string }
  | { type: 'cancelled'; order: PaymentOrder; reason: string };

function makeIdemKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `rf_pub_idem_${crypto.randomUUID()}`;
  }
  return `rf_pub_idem_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
}

function GetStartedInner() {
  const searchParams = useSearchParams();
  const initialPlan = searchParams?.get('plan') || 'growth_annual';

  const [plans, setPlans] = useState<BillingPlan[]>([]);
  const [gateway, setGateway] = useState<PaymentGatewayStatus | null>(null);
  const [loadingPlans, setLoadingPlans] = useState(true);

  const [selectedPlanId, setSelectedPlanId] = useState<'starter_cycle' | 'growth_annual' | 'enterprise_annual'>(
    initialPlan === 'starter_cycle' || initialPlan === 'enterprise_annual'
      ? initialPlan
      : 'growth_annual'
  );

  // Company & New Admin Account fields
  const [companyName, setCompanyName] = useState('');
  const [industry, setIndustry] = useState('Technology & SaaS');
  const [adminName, setAdminName] = useState('');
  const [adminEmail, setAdminEmail] = useState('');
  const [password, setPassword] = useState('');
  const [gstin, setGstin] = useState('');
  const [billingAddress, setBillingAddress] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [flow, setFlow] = useState<FlowState>({ type: 'idle' });

  const idemKeyRef = useRef<string>(makeIdemKey());
  const verifyingRef = useRef<boolean>(false);

  useEffect(() => {
    let cancelled = false;
    apiClient
      .getPublicBillingPlans<{ plans: BillingPlan[]; gateway: PaymentGatewayStatus }>()
      .then((res) => {
        if (!cancelled && res.success && res.data) {
          setPlans(res.data.plans);
          setGateway(res.data.gateway);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFormError('Unable to reach the billing server. Please try again in a moment.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingPlans(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const selectedPlan = plans.find((p) => p.id === selectedPlanId) || plans[0] || null;
  const subtotalPaise = selectedPlan ? selectedPlan.unitPricePaise : 0;
  const taxPaise = selectedPlan ? Math.round((subtotalPaise * selectedPlan.taxRatePercent) / 100) : 0;
  const totalPaise = subtotalPaise + taxPaise;

  const isBusy =
    flow.type === 'creating_order' ||
    flow.type === 'checkout_open' ||
    flow.type === 'verifying';

  const handlePlanChange = (id: 'starter_cycle' | 'growth_annual' | 'enterprise_annual') => {
    setSelectedPlanId(id);
    setFormError(null);
    idemKeyRef.current = makeIdemKey();
  };

  const handlePurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!gateway?.configured) {
      setFormError('Online payments are currently unavailable. Please configure Razorpay keys on the server.');
      return;
    }
    if (companyName.trim().length < 2) {
      setFormError('Please enter your company or organization name.');
      return;
    }
    if (adminName.trim().length < 2) {
      setFormError('Please enter the workspace admin full name.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail.trim())) {
      setFormError('Please enter a valid work email address.');
      return;
    }
    if (password.length < 8) {
      setFormError('Please choose a password with at least 8 characters.');
      return;
    }
    const cleanGstin = gstin.trim().toUpperCase();
    if (cleanGstin && !GSTIN_REGEX.test(cleanGstin)) {
      setFormError('GSTIN must be a valid 15-character Indian GST number (or leave blank).');
      return;
    }

    setFlow({ type: 'creating_order' });
    const scriptOk = await loadRazorpayScript();
    if (!scriptOk || typeof window.Razorpay !== 'function') {
      setFlow({ type: 'idle' });
      setFormError('Could not load Razorpay Checkout. Please check your internet connection or ad blocker.');
      return;
    }

    let initData: CheckoutInitPayload;
    try {
      const res = await apiClient.createPublicCheckoutOrder<CheckoutInitPayload>(
        {
          planId: selectedPlanId,
          companyName: companyName.trim(),
          industry: industry.trim() || 'Technology & SaaS',
          adminName: adminName.trim(),
          adminEmail: adminEmail.trim().toLowerCase(),
          password,
          gstin: cleanGstin || undefined,
          billingAddress: billingAddress.trim() || undefined,
          idempotencyKey: idemKeyRef.current,
        },
        idemKeyRef.current
      );
      if (!res.success || !res.data) {
        throw new Error(res.error || 'Could not initialize order.');
      }
      initData = res.data;
    } catch (err) {
      setFlow({ type: 'idle' });
      setFormError(err instanceof ApiError ? err.message : 'Network error creating checkout order.');
      return;
    }

    const createdOrder = initData.order;
    setFlow({ type: 'checkout_open', order: createdOrder });

    let successDone = false;
    let failDone = false;

    const rzp = new window.Razorpay({
      key: initData.checkout.keyId,
      amount: initData.checkout.amount,
      currency: initData.checkout.currency,
      name: initData.checkout.name,
      description: initData.checkout.description,
      order_id: initData.checkout.razorpayOrderId,
      prefill: {
        name: initData.checkout.prefill.name,
        email: initData.checkout.prefill.email,
      },
      notes: initData.checkout.notes,
      theme: { color: '#17251F' },
      modal: {
        escape: true,
        confirm_close: true,
        ondismiss: () => {
          if (successDone || failDone || verifyingRef.current) return;
          void apiClient
            .cancelPublicCheckoutOrder(
              createdOrder.id,
              initData.checkout.razorpayOrderId,
              'Checkout closed by new customer'
            )
            .catch(() => {});
          idemKeyRef.current = makeIdemKey();
          setFlow({
            type: 'cancelled',
            order: createdOrder,
            reason: 'You closed checkout before completing payment. No workspace was created and no amount was charged.',
          });
        },
      },
      handler: async (response) => {
        successDone = true;
        verifyingRef.current = true;
        setFlow({ type: 'verifying', order: createdOrder });

        try {
          const vRes = await apiClient.verifyPublicCheckoutPayment<{
            order: PaymentOrder;
            organization: { id: string; name: string };
            user: UserSession;
            accessToken: string;
            refreshToken: string;
          }>({
            orderId: createdOrder.id,
            razorpayOrderId: response.razorpay_order_id,
            razorpayPaymentId: response.razorpay_payment_id,
            razorpaySignature: response.razorpay_signature,
          });

          if (!vRes.success) {
            throw new ApiError(vRes.error || 'Payment verification failed.', 400);
          }

          if ((vRes as any).processing) {
            setFlow({
              type: 'processing',
              order: vRes.data?.order || createdOrder,
              message:
                vRes.message ||
                'Your payment is authorized and confirming. Once captured, you can sign in using your work email and password.',
            });
            return;
          }

          const token = vRes.accessToken || vRes.data?.accessToken;
          const refresh = vRes.refreshToken || vRes.data?.refreshToken;
          const newUser = vRes.user || vRes.data?.user;

          if (token && newUser) {
            apiClient.setTokens(token, refresh, newUser);
            DataRepository.setActiveRole(newUser.role);
            localStorage.setItem('reviewforge_active_role', JSON.stringify(newUser.role));
            window.dispatchEvent(new Event('reviewforge_storage_updated'));
          }

          idemKeyRef.current = makeIdemKey();
          setFlow({
            type: 'success',
            order: vRes.data?.order || createdOrder,
            orgName: vRes.data?.organization?.name || companyName.trim(),
            userEmail: newUser?.email || adminEmail.trim().toLowerCase(),
          });
        } catch (err) {
          setFlow({
            type: 'failed',
            order: createdOrder,
            error:
              err instanceof ApiError
                ? err.message
                : 'Could not verify payment. If money was deducted, our webhook will activate your workspace automatically.',
          });
        } finally {
          verifyingRef.current = false;
        }
      },
    });

    rzp.on('payment.failed', (response) => {
      failDone = true;
      const code = response?.error?.code || 'PAYMENT_FAILED';
      const desc = response?.error?.description || 'Payment was declined by the bank or gateway.';
      void apiClient
        .recordPublicCheckoutFailure(createdOrder.id, {
          razorpayOrderId: initData.checkout.razorpayOrderId,
          razorpayPaymentId: response?.error?.metadata?.payment_id,
          errorCode: code,
          errorDescription: desc,
        })
        .catch(() => {});
      idemKeyRef.current = makeIdemKey();
      setFlow({ type: 'failed', order: createdOrder, error: desc });
    });

    rzp.open();
  };

  return (
    <div className="min-h-screen bg-[#F7F7F2] text-[#202820] flex flex-col">
      {/* Clean Public Header */}
      <header className="sticky top-0 z-40 bg-[#F7F7F2]/95 backdrop-blur-md border-b border-[#E6E8E1]">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
          <Link href="/" className="flex items-center gap-2.5 group">
            <div className="w-8 h-8 rounded-lg bg-[#17251F] text-[#C8ED78] flex items-center justify-center font-bold text-sm">
              RF
            </div>
            <span className="text-base font-bold text-[#17251F] tracking-tight">
              Review<span className="text-[#5876D8]">Forge</span>
            </span>
          </Link>

          <div className="flex items-center gap-3 text-xs">
            <span className="hidden sm:inline text-[#747D75]">Already have a workspace?</span>
            <Link href="/login">
              <Button variant="secondary" size="sm">
                Sign In
              </Button>
            </Link>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-10">
        {/* Top Heading */}
        <div className="text-center max-w-2xl mx-auto mb-8">
          <div className="inline-flex items-center gap-2 mb-3">
            <Badge variant="lime" dot>Self-Serve Company Onboarding</Badge>
            {gateway?.configured && (
              <Badge variant={gateway.mode === 'live' ? 'forest' : 'amber'}>
                {gateway.mode === 'live' ? 'Live Checkout' : 'Test Mode'}
              </Badge>
            )}
          </div>
          <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-[#17251F]">
            Purchase your ReviewForge workspace
          </h1>
          <p className="text-sm text-[#747D75] mt-2">
            Every company receives its own private, isolated organization with its own HR Admin account — completely separate from other tenants.
          </p>
        </div>

        {/* Success / Processing / Verifying / Error Screens */}
        {flow.type === 'verifying' && (
          <Card className="max-w-2xl mx-auto p-8 text-center border-2 border-[#5876D8] bg-[#EEF2FC]/60">
            <Loader2 className="w-10 h-10 text-[#344E9E] animate-spin mx-auto mb-3" />
            <h2 className="text-lg font-bold text-[#17251F]">
              Verifying payment & creating your private workspace...
            </h2>
            <p className="text-xs text-[#747D75] mt-2">
              Confirming Razorpay signature for order <code className="font-mono text-[#17251F]">{flow.order.id}</code>. Please keep this tab open.
            </p>
          </Card>
        )}

        {flow.type === 'success' && (
          <Card className="max-w-2xl mx-auto p-8 border-2 border-[#2C5E1A] bg-[#FFFFFF] shadow-lg text-center space-y-5">
            <div className="w-14 h-14 rounded-2xl bg-[#17251F] text-[#C8ED78] flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-8 h-8" />
            </div>
            <div>
              <Badge variant="lime" dot>Workspace Activated</Badge>
              <h2 className="text-2xl font-extrabold text-[#17251F] mt-2">
                Welcome to ReviewForge, {flow.orgName}!
              </h2>
              <p className="text-xs text-[#747D75] mt-1">
                Your payment has been verified and your isolated company HR Admin account ({flow.userEmail}) is signed in and ready.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-3 text-left text-xs p-4 rounded-xl bg-[#FAFBF8] border border-[#E6E8E1]">
              <div>
                <span className="text-[10px] font-bold uppercase text-[#747D75] block">Plan</span>
                <span className="font-bold text-[#17251F]">{flow.order.planName}</span>
              </div>
              <div>
                <span className="text-[10px] font-bold uppercase text-[#747D75] block">Amount Paid</span>
                <span className="font-mono font-bold text-[#17251F]">{formatInrFromPaise(flow.order.amountPaise, true)}</span>
              </div>
              <div>
                <span className="text-[10px] font-bold uppercase text-[#747D75] block">Order ID</span>
                <span className="font-mono text-[#17251F]">{flow.order.id}</span>
              </div>
              <div>
                <span className="text-[10px] font-bold uppercase text-[#747D75] block">Method</span>
                <span className="text-[#17251F]">
                  {formatPaymentMethodLabel(flow.order.paymentMethod, flow.order.paymentMethodDetails)}
                </span>
              </div>
            </div>
            <Button
              variant="primary"
              size="lg"
              className="w-full sm:w-auto px-8"
              rightIcon={<ArrowRight className="w-4 h-4 text-[#C8ED78]" />}
              onClick={() => {
                window.location.href = '/dashboard';
              }}
            >
              Open My Company Workspace
            </Button>
          </Card>
        )}

        {flow.type === 'processing' && (
          <Card className="max-w-2xl mx-auto p-8 border-2 border-[#5876D8] bg-[#EEF2FC]/50 text-center space-y-4">
            <Clock className="w-10 h-10 text-[#344E9E] mx-auto" />
            <h2 className="text-xl font-bold text-[#17251F]">Payment Processing</h2>
            <p className="text-xs text-[#747D75]">{flow.message}</p>
            <p className="text-[11px] font-mono text-[#747D75]">Order ID: {flow.order.id}</p>
            <Link href="/login">
              <Button variant="primary" size="sm">Go to Sign In</Button>
            </Link>
          </Card>
        )}

        {flow.type !== 'verifying' && flow.type !== 'success' && flow.type !== 'processing' && (
          <>
            {flow.type === 'failed' && (
              <div className="mb-6 p-4 rounded-xl bg-[#FDF2F2] border border-[#F8C8C8] text-xs text-[#9E2A2B] flex items-center justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <XCircle className="w-5 h-5 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-bold">Payment Failed — Workspace Not Created</div>
                    <p className="mt-0.5">{flow.error} (Order: {flow.order.id})</p>
                  </div>
                </div>
                <Button size="sm" variant="secondary" onClick={() => setFlow({ type: 'idle' })}>
                  Try Again
                </Button>
              </div>
            )}

            {flow.type === 'cancelled' && (
              <div className="mb-6 p-4 rounded-xl bg-[#FFFFFF] border border-[#D0D4CA] text-xs text-[#202820] flex items-center justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <Ban className="w-5 h-5 text-[#747D75] shrink-0 mt-0.5" />
                  <div>
                    <div className="font-bold">Checkout Cancelled</div>
                    <p className="text-[#747D75] mt-0.5">{flow.reason}</p>
                  </div>
                </div>
                <Button size="sm" variant="secondary" onClick={() => setFlow({ type: 'idle' })}>
                  Dismiss
                </Button>
              </div>
            )}

            {loadingPlans ? (
              <div className="py-16 flex flex-col items-center gap-3 text-xs text-[#747D75]">
                <Loader2 className="w-6 h-6 animate-spin text-[#17251F]" />
                <span>Loading subscription plans...</span>
              </div>
            ) : (
              <form onSubmit={handlePurchase} className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                {/* Left 7 cols: Plan + Company Details */}
                <div className="lg:col-span-7 space-y-6">
                  {/* Step 1: Plans */}
                  <div className="space-y-3">
                    <h2 className="text-xs font-bold text-[#17251F] uppercase tracking-wider">
                      1. Choose Your Annual Plan
                    </h2>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      {plans.map((plan) => {
                        const isSel = plan.id === selectedPlanId;
                        return (
                          <button
                            key={plan.id}
                            type="button"
                            onClick={() => handlePlanChange(plan.id as any)}
                            className={`text-left p-4 rounded-xl border-2 transition-all cursor-pointer ${
                              isSel
                                ? 'border-[#17251F] bg-white shadow-md ring-2 ring-[#C8ED78]/60'
                                : 'border-[#E6E8E1] bg-white hover:border-[#CADACD]'
                            }`}
                          >
                            <div className="flex items-center justify-between mb-1.5">
                              <Badge variant={plan.recommended ? 'lime' : 'default'}>
                                {plan.badge || 'Annual'}
                              </Badge>
                              {isSel && <CheckCircle2 className="w-4 h-4 text-[#2C5E1A]" />}
                            </div>
                            <div className="font-bold text-sm text-[#17251F]">{plan.name}</div>
                            <div className="mt-2 flex items-baseline gap-1">
                              <span className="text-xl font-black text-[#17251F]">
                                {formatInrFromPaise(plan.unitPricePaise)}
                              </span>
                              <span className="text-[10px] text-[#747D75]">+ GST/yr</span>
                            </div>
                            <div className="text-[11px] text-[#747D75] mt-1">
                              Up to {plan.seatsPerUnit} seats
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Step 2: Company & Admin Account */}
                  <Card>
                    <CardHeader>
                      <div>
                        <CardTitle className="flex items-center gap-2 text-sm">
                          <Building2 className="w-4 h-4 text-[#17251F]" />
                          2. Create Your Company Workspace & Admin Login
                        </CardTitle>
                        <CardDescription>
                          You will be signed in as the HR Administrator of your own private organization immediately after payment.
                        </CardDescription>
                      </div>
                    </CardHeader>
                    <CardContent className="space-y-4 text-xs">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block font-semibold text-[#17251F] mb-1">Company Name *</label>
                          <input
                            type="text"
                            required
                            value={companyName}
                            onChange={(e) => setCompanyName(e.target.value)}
                            placeholder="e.g. Acme Innovations Pvt Ltd"
                            disabled={isBusy}
                            className="w-full px-3 py-2 bg-[#FAFBF8] border border-[#E6E8E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#17251F]"
                          />
                        </div>
                        <div>
                          <label className="block font-semibold text-[#17251F] mb-1">Industry</label>
                          <input
                            type="text"
                            value={industry}
                            onChange={(e) => setIndustry(e.target.value)}
                            placeholder="Technology & SaaS"
                            disabled={isBusy}
                            className="w-full px-3 py-2 bg-[#FAFBF8] border border-[#E6E8E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#17251F]"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block font-semibold text-[#17251F] mb-1">Your Full Name *</label>
                          <input
                            type="text"
                            required
                            value={adminName}
                            onChange={(e) => setAdminName(e.target.value)}
                            placeholder="e.g. Priya Sharma"
                            disabled={isBusy}
                            className="w-full px-3 py-2 bg-[#FAFBF8] border border-[#E6E8E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#17251F]"
                          />
                        </div>
                        <div>
                          <label className="block font-semibold text-[#17251F] mb-1">Work Email *</label>
                          <input
                            type="email"
                            required
                            value={adminEmail}
                            onChange={(e) => setAdminEmail(e.target.value)}
                            placeholder="priya@acme.in"
                            disabled={isBusy}
                            className="w-full px-3 py-2 bg-[#FAFBF8] border border-[#E6E8E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#17251F]"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block font-semibold text-[#17251F] mb-1">
                          Create Workspace Password * <span className="font-normal text-[#747D75]">(min. 8 characters)</span>
                        </label>
                        <input
                          type="password"
                          required
                          minLength={8}
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder="••••••••"
                          disabled={isBusy}
                          className="w-full px-3 py-2 bg-[#FAFBF8] border border-[#E6E8E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#17251F]"
                        />
                      </div>

                      <div className="pt-2 border-t border-[#E6E8E1] grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block font-semibold text-[#17251F] mb-1">
                            GSTIN <span className="font-normal text-[#747D75]">(Optional)</span>
                          </label>
                          <input
                            type="text"
                            maxLength={15}
                            value={gstin}
                            onChange={(e) => setGstin(e.target.value.toUpperCase())}
                            placeholder="27AAPFU0939F1ZV"
                            disabled={isBusy}
                            className="w-full px-3 py-2 bg-[#FAFBF8] border border-[#E6E8E1] rounded-lg font-mono uppercase focus:outline-none focus:ring-2 focus:ring-[#17251F]"
                          />
                        </div>
                        <div>
                          <label className="block font-semibold text-[#17251F] mb-1">
                            Billing Address <span className="font-normal text-[#747D75]">(Optional)</span>
                          </label>
                          <input
                            type="text"
                            value={billingAddress}
                            onChange={(e) => setBillingAddress(e.target.value)}
                            placeholder="City, State, India"
                            disabled={isBusy}
                            className="w-full px-3 py-2 bg-[#FAFBF8] border border-[#E6E8E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#17251F]"
                          />
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                </div>

                {/* Right 5 cols: Order Summary & Pay Now */}
                <div className="lg:col-span-5 lg:sticky lg:top-24">
                  <Card elevated className="overflow-hidden border-[#17251F]/20">
                    <CardHeader className="bg-[#17251F] text-white border-b-0">
                      <div>
                        <CardTitle className="text-white flex items-center gap-2">
                          <Receipt className="w-4 h-4 text-[#C8ED78]" />
                          Order Summary
                        </CardTitle>
                        <CardDescription className="text-[#CADACD]">
                          Final price calculated & verified by our server
                        </CardDescription>
                      </div>
                      <Lock className="w-4 h-4 text-[#C8ED78]" />
                    </CardHeader>

                    <CardContent className="space-y-4 text-xs">
                      {selectedPlan && (
                        <>
                          <div className="p-3.5 rounded-xl bg-[#FAFBF8] border border-[#E6E8E1]">
                            <div className="font-bold text-sm text-[#17251F]">{selectedPlan.name}</div>
                            <p className="text-[11px] text-[#747D75] mt-0.5">{selectedPlan.tagline}</p>
                            <ul className="mt-3 space-y-1.5">
                              {selectedPlan.features.slice(0, 4).map((f, i) => (
                                <li key={i} className="flex items-start gap-2 text-[11px] text-[#202820]">
                                  <CheckCircle2 className="w-3.5 h-3.5 text-[#2C5E1A] shrink-0 mt-0.5" />
                                  <span>{f}</span>
                                </li>
                              ))}
                            </ul>
                          </div>

                          <div className="space-y-2 pt-2 border-t border-[#E6E8E1]">
                            <div className="flex justify-between text-[#747D75]">
                              <span>Plan Subtotal</span>
                              <span className="font-mono text-[#202820]">{formatInrFromPaise(subtotalPaise, true)}</span>
                            </div>
                            <div className="flex justify-between text-[#747D75]">
                              <span>GST ({selectedPlan.taxRatePercent}%)</span>
                              <span className="font-mono text-[#202820]">{formatInrFromPaise(taxPaise, true)}</span>
                            </div>
                            <div className="flex justify-between items-baseline pt-2 border-t border-[#E6E8E1]">
                              <span className="text-sm font-bold text-[#17251F]">Total Payable</span>
                              <span className="text-xl font-black font-mono text-[#17251F]">
                                {formatInrFromPaise(totalPaise, true)}
                              </span>
                            </div>
                          </div>

                          {formError && (
                            <div className="p-3 rounded-lg bg-[#FDF2F2] border border-[#F8C8C8] text-[#9E2A2B] text-[11px] flex items-start gap-2">
                              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                              <span>{formError}</span>
                            </div>
                          )}

                          <Button
                            type="submit"
                            variant="accent"
                            size="lg"
                            className="w-full font-bold shadow-md"
                            isLoading={isBusy}
                            disabled={!gateway?.configured || isBusy}
                            rightIcon={!isBusy ? <ArrowRight className="w-4 h-4" /> : undefined}
                          >
                            {flow.type === 'creating_order'
                              ? 'Preparing Secure Order...'
                              : flow.type === 'checkout_open'
                              ? 'Complete Payment in Checkout...'
                              : `Pay ${formatInrFromPaise(totalPaise, true)} & Create Workspace`}
                          </Button>

                          <div className="grid grid-cols-4 gap-2 text-[10px] text-[#202820] pt-1">
                            <div className="flex flex-col items-center gap-1 p-2 rounded-lg bg-[#FAFBF8] border border-[#E6E8E1]">
                              <Smartphone className="w-4 h-4 text-[#17251F]" />
                              <span className="font-semibold">UPI</span>
                            </div>
                            <div className="flex flex-col items-center gap-1 p-2 rounded-lg bg-[#FAFBF8] border border-[#E6E8E1]">
                              <CreditCard className="w-4 h-4 text-[#17251F]" />
                              <span className="font-semibold">Cards</span>
                            </div>
                            <div className="flex flex-col items-center gap-1 p-2 rounded-lg bg-[#FAFBF8] border border-[#E6E8E1]">
                              <Landmark className="w-4 h-4 text-[#17251F]" />
                              <span className="font-semibold">NetBank</span>
                            </div>
                            <div className="flex flex-col items-center gap-1 p-2 rounded-lg bg-[#FAFBF8] border border-[#E6E8E1]">
                              <Wallet className="w-4 h-4 text-[#17251F]" />
                              <span className="font-semibold">Wallets</span>
                            </div>
                          </div>
                        </>
                      )}
                    </CardContent>
                    <CardFooter className="text-[11px] text-[#2C5E1A] font-medium gap-1.5">
                      <ShieldCheck className="w-4 h-4 shrink-0" />
                      <span>Razorpay Verified • Isolated Multi-Tenant Workspace</span>
                    </CardFooter>
                  </Card>
                </div>
              </form>
            )}
          </>
        )}
      </main>
    </div>
  );
}

export default function GetStartedPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-[#F7F7F2] text-xs text-[#747D75]">
          <Loader2 className="w-6 h-6 animate-spin text-[#17251F] mr-2" />
          Loading checkout...
        </div>
      }
    >
      <GetStartedInner />
    </Suspense>
  );
}
