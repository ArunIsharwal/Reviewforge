'use client';

import React, { useState, useEffect, useCallback, useRef, Suspense } from 'react';
import Link from 'next/link';
import { useSearchParams, useRouter } from 'next/navigation';
import {
  CreditCard,
  ShieldCheck,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Clock,
  RefreshCw,
  Receipt,
  Lock,
  Smartphone,
  Landmark,
  Wallet,
  Sparkles,
  Plus,
  Minus,
  Printer,
  Undo2,
  Ban,
  ArrowRight,
  Users,
  CalendarDays,
  Loader2,
  FileCheck2,
} from 'lucide-react';
import { useStore } from '@/lib/storage/use-store';
import { apiClient, ApiError } from '@/lib/api-client';
import {
  BillingPlan,
  CheckoutInitPayload,
  OrganizationSubscription,
  PaymentGatewayStatus,
  PaymentOrder,
  PaymentStatus,
} from '@/types';
import {
  loadRazorpayScript,
  formatInrFromPaise,
  formatPaymentMethodLabel,
} from '@/lib/payments/razorpay-checkout';
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  CardFooter,
} from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { StatCard } from '@/components/ui/stat-card';
import { Modal } from '@/components/ui/modal';
import { EmptyState } from '@/components/ui/empty-state';

const LAST_ORDER_STORAGE_KEY = 'reviewforge_last_payment_order_id';
const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;

type CheckoutScreenState =
  | { type: 'idle' }
  | { type: 'creating_order' }
  | { type: 'awaiting_checkout'; order: PaymentOrder }
  | { type: 'verifying'; order: PaymentOrder }
  | { type: 'success'; order: PaymentOrder }
  | { type: 'processing'; order: PaymentOrder; message: string }
  | { type: 'failed'; order: PaymentOrder; error: string }
  | { type: 'cancelled'; order: PaymentOrder; reason: string }
  | { type: 'network_recovery'; order: PaymentOrder; message: string };

function getStatusBadgeVariant(
  status: PaymentStatus
): 'default' | 'forest' | 'lime' | 'sage' | 'blue' | 'amber' | 'rose' | 'outline' {
  switch (status) {
    case 'Successful':
      return 'lime';
    case 'Processing':
      return 'blue';
    case 'Pending':
      return 'amber';
    case 'Failed':
      return 'rose';
    case 'Cancelled':
      return 'outline';
    case 'Refunded':
      return 'sage';
    default:
      return 'default';
  }
}

function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `rf_idem_${crypto.randomUUID()}`;
  }
  return `rf_idem_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
}

function BillingPageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { activeRole, authUser, settings, showToast, employees } = useStore();

  const [plans, setPlans] = useState<BillingPlan[]>([]);
  const [subscription, setSubscription] = useState<OrganizationSubscription | null>(null);
  const [gatewayStatus, setGatewayStatus] = useState<PaymentGatewayStatus | null>(null);
  const [orders, setOrders] = useState<PaymentOrder[]>([]);
  const [summary, setSummary] = useState({
    totalOrders: 0,
    successfulOrders: 0,
    pendingOrders: 0,
    processingOrders: 0,
    failedOrders: 0,
    cancelledOrders: 0,
    refundedOrders: 0,
    totalPaidPaise: 0,
    totalPaidInr: 0,
  });

  const [isLoading, setIsLoading] = useState(true);
  const [isOrdersLoading, setIsOrdersLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>('ALL');

  const [selectedPlanId, setSelectedPlanId] = useState<BillingPlan['id']>('growth_annual');
  const [quantity, setQuantity] = useState<number>(1);
  const [companyName, setCompanyName] = useState<string>(settings.name || '');
  const [billingEmail, setBillingEmail] = useState<string>(authUser?.email || '');
  const [gstin, setGstin] = useState<string>('');
  const [billingAddress, setBillingAddress] = useState<string>('');
  const [formError, setFormError] = useState<string | null>(null);

  const [screenState, setScreenState] = useState<CheckoutScreenState>({ type: 'idle' });
  const [actionOrderId, setActionOrderId] = useState<string | null>(null);

  // Modals
  const [receiptOrder, setReceiptOrder] = useState<PaymentOrder | null>(null);
  const [refundOrder, setRefundOrder] = useState<PaymentOrder | null>(null);
  const [refundReason, setRefundReason] = useState('');
  const [refundAmountInr, setRefundAmountInr] = useState('');
  const [isRefunding, setIsRefunding] = useState(false);

  // Keeps idempotency key stable across accidental double-clicks/retries for the same selection
  const idempotencyKeyRef = useRef<string>(generateIdempotencyKey());
  const activeRazorpayRef = useRef<{ close: () => void } | null>(null);
  const verificationInFlightRef = useRef<boolean>(false);

  const isAuthorized = activeRole === 'hr_admin';

  useEffect(() => {
    if (settings.name && !companyName) setCompanyName(settings.name);
  }, [settings.name, companyName]);

  useEffect(() => {
    if (authUser?.email && !billingEmail) setBillingEmail(authUser.email);
  }, [authUser?.email, billingEmail]);

  const selectedPlan = plans.find((p) => p.id === selectedPlanId) || plans[0] || null;

  // Reset idempotency key when user intentionally changes plan or quantity
  const handleSelectPlan = (plan: BillingPlan) => {
    setSelectedPlanId(plan.id);
    setQuantity(plan.minQuantity);
    setFormError(null);
    idempotencyKeyRef.current = generateIdempotencyKey();
  };

  const handleChangeQuantity = (nextQty: number) => {
    if (!selectedPlan) return;
    const clamped = Math.max(selectedPlan.minQuantity, Math.min(selectedPlan.maxQuantity, nextQty));
    setQuantity(clamped);
    idempotencyKeyRef.current = generateIdempotencyKey();
  };

  // Preview math (display only — server always recalculates authoritatively)
  const previewSubtotalPaise = selectedPlan ? selectedPlan.unitPricePaise * quantity : 0;
  const previewTaxPaise = selectedPlan
    ? Math.round((previewSubtotalPaise * selectedPlan.taxRatePercent) / 100)
    : 0;
  const previewTotalPaise = previewSubtotalPaise + previewTaxPaise;
  const previewSeats = selectedPlan ? selectedPlan.seatsPerUnit * quantity : 0;

  const fetchBillingData = useCallback(
    async (filterStatus = statusFilter) => {
      if (!isAuthorized) {
        setIsLoading(false);
        return;
      }

      if (!apiClient.getAccessToken()) {
        setLoadError('Please sign in with an HR Administrator account to access billing and payments.');
        setIsLoading(false);
        return;
      }

      setLoadError(null);
      try {
        const [plansRes, statusRes, ordersRes] = await Promise.all([
          apiClient.getBillingPlans<{
            plans: BillingPlan[];
            subscription: OrganizationSubscription;
            gateway: PaymentGatewayStatus;
          }>(),
          apiClient.getPaymentStatus<{
            gateway: PaymentGatewayStatus;
            subscription: OrganizationSubscription;
            summary: typeof summary;
          }>(),
          apiClient.getPaymentOrders<PaymentOrder[]>({
            status: filterStatus === 'ALL' ? undefined : filterStatus,
            limit: 50,
          }),
        ]);

        if (plansRes.success && plansRes.data) {
          setPlans(plansRes.data.plans);
          setSubscription(plansRes.data.subscription);
          setGatewayStatus(plansRes.data.gateway);
        }

        if (statusRes.success && statusRes.data?.summary) {
          setSummary(statusRes.data.summary);
        }

        if (ordersRes.success && Array.isArray(ordersRes.data)) {
          setOrders(ordersRes.data);
        }
      } catch (err) {
        const message =
          err instanceof ApiError
            ? err.message
            : 'Unable to load billing information from the backend server.';
        setLoadError(message);
      } finally {
        setIsLoading(false);
      }
    },
    [isAuthorized, statusFilter]
  );

  const fetchOrdersOnly = useCallback(async (filterStatus: string) => {
    setIsOrdersLoading(true);
    try {
      const [ordersRes, statusRes] = await Promise.all([
        apiClient.getPaymentOrders<PaymentOrder[]>({
          status: filterStatus === 'ALL' ? undefined : filterStatus,
          limit: 50,
        }),
        apiClient.getPaymentStatus<{
          subscription: OrganizationSubscription;
          gateway: PaymentGatewayStatus;
          summary: typeof summary;
        }>(),
      ]);
      if (ordersRes.success && Array.isArray(ordersRes.data)) {
        setOrders(ordersRes.data);
      }
      if (statusRes.success && statusRes.data) {
        setSummary(statusRes.data.summary);
        setSubscription(statusRes.data.subscription);
        setGatewayStatus(statusRes.data.gateway);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed refreshing order history.', 'error');
    } finally {
      setIsOrdersLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void fetchBillingData();
  }, [fetchBillingData]);

  // Recover order status cleanly if user refreshes page after payment or network drop
  useEffect(() => {
    if (!isAuthorized || !apiClient.getAccessToken()) return;

    const queryOrderId = searchParams?.get('orderId');
    let storedOrderId: string | null = null;
    try {
      storedOrderId = window.sessionStorage.getItem(LAST_ORDER_STORAGE_KEY);
    } catch {
      storedOrderId = null;
    }

    const recoveryId = queryOrderId || storedOrderId;
    if (!recoveryId) return;

    let cancelled = false;
    (async () => {
      try {
        const orderRes = await apiClient.getPaymentOrderById<PaymentOrder>(recoveryId);
        if (cancelled || !orderRes.success || !orderRes.data) return;

        let latestOrder = orderRes.data;

        // Only auto-sync with gateway for open orders when queryOrderId was explicitly set
        if (
          queryOrderId &&
          (latestOrder.status === 'Pending' || latestOrder.status === 'Processing') &&
          gatewayStatus?.configured
        ) {
          try {
            const syncRes = await apiClient.syncPaymentOrder<{ order: PaymentOrder }>(recoveryId);
            if (!cancelled && syncRes.success && syncRes.data?.order) {
              latestOrder = syncRes.data.order;
            }
          } catch {
            // Leave latest DB state intact
          }
        }

        if (cancelled) return;

        if (queryOrderId) {
          if (latestOrder.status === 'Successful') {
            setScreenState({ type: 'success', order: latestOrder });
          } else if (latestOrder.status === 'Processing') {
            setScreenState({
              type: 'processing',
              order: latestOrder,
              message: 'Your payment is authorized and awaiting final gateway confirmation.',
            });
          } else if (latestOrder.status === 'Failed') {
            setScreenState({
              type: 'failed',
              order: latestOrder,
              error: latestOrder.failureDescription || 'Payment failed at the gateway.',
            });
          } else if (latestOrder.status === 'Cancelled') {
            setScreenState({
              type: 'cancelled',
              order: latestOrder,
              reason: latestOrder.cancellationReason || 'Payment was cancelled.',
            });
          }
        }
      } catch {
        if (queryOrderId) {
          try {
            window.sessionStorage.removeItem(LAST_ORDER_STORAGE_KEY);
          } catch {
            // ignore
          }
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isAuthorized, searchParams, gatewayStatus?.configured]);

  const rememberActiveOrder = (orderId: string) => {
    try {
      window.sessionStorage.setItem(LAST_ORDER_STORAGE_KEY, orderId);
    } catch {
      // ignore storage errors
    }
    const url = new URL(window.location.href);
    url.searchParams.set('orderId', orderId);
    router.replace(`${url.pathname}${url.search}`, { scroll: false });
  };

  const resetCheckoutFlow = (rotateKey = true) => {
    setScreenState({ type: 'idle' });
    setFormError(null);
    if (rotateKey) {
      idempotencyKeyRef.current = generateIdempotencyKey();
    }
    try {
      window.sessionStorage.removeItem(LAST_ORDER_STORAGE_KEY);
    } catch {
      // ignore
    }
    const url = new URL(window.location.href);
    if (url.searchParams.has('orderId')) {
      url.searchParams.delete('orderId');
      router.replace(`${url.pathname}${url.search}`, { scroll: false });
    }
  };

  const handlePayNow = async () => {
    if (!selectedPlan) return;
    setFormError(null);

    if (!gatewayStatus?.configured) {
      setFormError(
        'Razorpay API credentials are not configured on the backend yet. Add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in server/.env.'
      );
      return;
    }

    const trimmedEmail = billingEmail.trim();
    if (!trimmedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setFormError('Please enter a valid billing email address.');
      return;
    }

    const normalizedGstin = gstin.trim().toUpperCase();
    if (normalizedGstin && !GSTIN_REGEX.test(normalizedGstin)) {
      setFormError('GSTIN must be a valid 15-character Indian GST number (or leave blank).');
      return;
    }

    // Step 1: Load official Razorpay Checkout script
    setScreenState({ type: 'creating_order' });
    const scriptLoaded = await loadRazorpayScript();
    if (!scriptLoaded || typeof window.Razorpay !== 'function') {
      setScreenState({ type: 'idle' });
      showToast(
        'Unable to load Razorpay Checkout script. Please check your internet connection or ad blocker.',
        'error'
      );
      return;
    }

    // Step 2: Create order strictly on the backend (server calculates final amount + GST)
    let initData: CheckoutInitPayload;
    try {
      const orderRes = await apiClient.createPaymentOrder<CheckoutInitPayload>(
        {
          planId: selectedPlan.id,
          quantity,
          idempotencyKey: idempotencyKeyRef.current,
          billingDetails: {
            companyName: companyName.trim() || undefined,
            billingEmail: trimmedEmail,
            gstin: normalizedGstin || undefined,
            billingAddress: billingAddress.trim() || undefined,
          },
        },
        idempotencyKeyRef.current
      );

      if (!orderRes.success || !orderRes.data) {
        throw new Error(orderRes.error || 'Failed to initialize payment order.');
      }
      initData = orderRes.data;
    } catch (err) {
      setScreenState({ type: 'idle' });
      const msg =
        err instanceof ApiError
          ? err.message
          : 'Network error while creating payment order. Please retry.';
      setFormError(msg);
      showToast(msg, 'error');
      return;
    }

    const createdOrder = initData.order;
    rememberActiveOrder(createdOrder.id);
    setScreenState({ type: 'awaiting_checkout', order: createdOrder });
    void fetchOrdersOnly(statusFilter);

    // Step 3: Open official Razorpay Checkout modal
    let failureHandled = false;
    let successHandled = false;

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
      theme: {
        color: '#17251F',
      },
      modal: {
        escape: true,
        confirm_close: true,
        ondismiss: () => {
          if (successHandled || failureHandled || verificationInFlightRef.current) {
            return;
          }
          void (async () => {
            try {
              const cancelRes = await apiClient.cancelPaymentOrder<{ order: PaymentOrder }>(
                createdOrder.id,
                'Payment checkout cancelled by user'
              );
              const updatedOrder = cancelRes.data?.order || {
                ...createdOrder,
                status: 'Cancelled' as PaymentStatus,
                cancellationReason: 'Payment checkout cancelled by user',
              };
              setScreenState({
                type: 'cancelled',
                order: updatedOrder,
                reason: 'You closed the checkout window before completing payment.',
              });
              showToast('Payment cancelled. No amount was deducted.', 'warning');
              idempotencyKeyRef.current = generateIdempotencyKey();
              await fetchOrdersOnly(statusFilter);
            } catch {
              setScreenState({
                type: 'network_recovery',
                order: createdOrder,
                message: 'Checkout closed. Click Sync Status to verify the latest payment status.',
              });
            }
          })();
        },
      },
      handler: async (response) => {
        successHandled = true;
        verificationInFlightRef.current = true;
        setScreenState({ type: 'verifying', order: createdOrder });

        try {
          const verifyRes = await apiClient.verifyPayment<{ order: PaymentOrder }>({
            orderId: createdOrder.id,
            razorpayOrderId: response.razorpay_order_id,
            razorpayPaymentId: response.razorpay_payment_id,
            razorpaySignature: response.razorpay_signature,
          });

          const verifiedOrder = verifyRes.data?.order;
          if (!verifyRes.success || !verifiedOrder) {
            throw new ApiError(
              verifyRes.error || 'Payment signature verification failed.',
              400
            );
          }

          if (verifiedOrder.status === 'Successful') {
            setScreenState({ type: 'success', order: verifiedOrder });
            showToast('Payment verified and subscription activated!', 'success');
          } else {
            setScreenState({
              type: 'processing',
              order: verifiedOrder,
              message:
                verifyRes.message ||
                'Payment authorized and verified. Final settlement is processing.',
            });
            showToast('Payment authorized. Confirmation pending.', 'info');
          }

          idempotencyKeyRef.current = generateIdempotencyKey();
          await fetchOrdersOnly(statusFilter);
        } catch (err) {
          if (err instanceof ApiError && err.status === 0) {
            // Network interruption during verification -> keep order ID for recovery
            setScreenState({
              type: 'network_recovery',
              order: createdOrder,
              message:
                'Network interrupted while verifying your payment. Your payment may already be captured—click "Sync with Razorpay" to confirm safely without paying again.',
            });
            showToast('Network interrupted during verification. Please sync status.', 'warning');
          } else {
            const msg =
              err instanceof ApiError
                ? err.message
                : 'Payment verification failed on the server.';
            setScreenState({
              type: 'failed',
              order: createdOrder,
              error: msg,
            });
            showToast(msg, 'error');
            await fetchOrdersOnly(statusFilter);
          }
        } finally {
          verificationInFlightRef.current = false;
        }
      },
    });

    rzp.on('payment.failed', (response) => {
      failureHandled = true;
      const errCode = response?.error?.code || 'PAYMENT_FAILED';
      const errDesc =
        response?.error?.description || 'Your payment was declined by the bank or gateway.';
      const paymentId = response?.error?.metadata?.payment_id;

      void (async () => {
        try {
          const failRes = await apiClient.recordPaymentFailure<{ order: PaymentOrder }>(
            createdOrder.id,
            {
              razorpayPaymentId: paymentId,
              errorCode: errCode,
              errorDescription: errDesc,
            }
          );
          const failedOrder = failRes.data?.order || {
            ...createdOrder,
            status: 'Failed' as PaymentStatus,
            failureCode: errCode,
            failureDescription: errDesc,
          };

          if (failedOrder.status === 'Successful') {
            setScreenState({ type: 'success', order: failedOrder });
          } else {
            setScreenState({
              type: 'failed',
              order: failedOrder,
              error: errDesc,
            });
          }
        } catch {
          setScreenState({
            type: 'failed',
            order: createdOrder,
            error: errDesc,
          });
        } finally {
          idempotencyKeyRef.current = generateIdempotencyKey();
          showToast(`Payment failed: ${errDesc}`, 'error');
          await fetchOrdersOnly(statusFilter);
        }
      })();
    });

    activeRazorpayRef.current = rzp;
    rzp.open();
  };

  const handleSyncOrder = async (orderId: string, updateScreen = false) => {
    setActionOrderId(orderId);
    try {
      const res = await apiClient.syncPaymentOrder<{ order: PaymentOrder }>(orderId);
      if (res.success && res.data?.order) {
        const synced = res.data.order;
        showToast(`Order status synced: ${synced.status}`, synced.status === 'Successful' ? 'success' : 'info');
        if (updateScreen) {
          if (synced.status === 'Successful') {
            setScreenState({ type: 'success', order: synced });
          } else if (synced.status === 'Processing') {
            setScreenState({
              type: 'processing',
              order: synced,
              message: 'Payment is authorized at Razorpay and awaiting final capture.',
            });
          } else if (synced.status === 'Failed') {
            setScreenState({
              type: 'failed',
              order: synced,
              error: synced.failureDescription || 'Payment failed at the gateway.',
            });
          } else if (synced.status === 'Cancelled') {
            setScreenState({
              type: 'cancelled',
              order: synced,
              reason: synced.cancellationReason || 'Order was cancelled.',
            });
          } else {
            setScreenState({
              type: 'network_recovery',
              order: synced,
              message: 'No completed payment found at Razorpay for this order yet. You can retry safely.',
            });
          }
        }
        if (receiptOrder?.id === synced.id) {
          setReceiptOrder(synced);
        }
        await fetchOrdersOnly(statusFilter);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to sync order with gateway.', 'error');
    } finally {
      setActionOrderId(null);
    }
  };

  const handleCancelOrder = async (orderId: string) => {
    if (!window.confirm('Cancel this pending payment order?')) return;
    setActionOrderId(orderId);
    try {
      const res = await apiClient.cancelPaymentOrder<{ order: PaymentOrder }>(
        orderId,
        'Cancelled by HR Administrator from billing dashboard'
      );
      if (res.success) {
        showToast('Order cancelled successfully.', 'info');
        if (receiptOrder?.id === orderId && res.data?.order) {
          setReceiptOrder(res.data.order);
        }
        await fetchOrdersOnly(statusFilter);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not cancel order.', 'error');
    } finally {
      setActionOrderId(null);
    }
  };

  const handleOpenRefundModal = (order: PaymentOrder) => {
    setRefundOrder(order);
    setRefundReason('');
    setRefundAmountInr((order.amountPaise / 100).toFixed(2));
  };

  const handleConfirmRefund = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!refundOrder) return;
    const trimmedReason = refundReason.trim();
    if (trimmedReason.length < 3) {
      showToast('Please enter a refund reason (at least 3 characters).', 'warning');
      return;
    }

    const parsedAmount = Number(refundAmountInr);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      showToast('Please enter a valid refund amount in INR.', 'warning');
      return;
    }
    const amountPaise = Math.round(parsedAmount * 100);
    if (amountPaise > refundOrder.amountPaise) {
      showToast('Refund amount cannot exceed the original paid amount.', 'error');
      return;
    }

    setIsRefunding(true);
    try {
      const res = await apiClient.refundPaymentOrder<{ order: PaymentOrder }>(refundOrder.id, {
        reason: trimmedReason,
        amountPaise,
      });
      if (res.success) {
        showToast(res.message || 'Refund processed successfully.', 'success');
        if (res.data?.order && receiptOrder?.id === refundOrder.id) {
          setReceiptOrder(res.data.order);
        }
        setRefundOrder(null);
        await fetchOrdersOnly(statusFilter);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Refund request failed.', 'error');
    } finally {
      setIsRefunding(false);
    }
  };

  const handleStatusFilterChange = (nextStatus: string) => {
    setStatusFilter(nextStatus);
    void fetchOrdersOnly(nextStatus);
  };

  if (!isAuthorized) {
    return (
      <div className="max-w-2xl mx-auto py-12">
        <EmptyState
          icon={<Lock className="w-8 h-8 text-[#9E2A2B]" />}
          title="Access Restricted: Organization Billing"
          description="Subscription management, Razorpay checkout, invoices, and refunds are strictly restricted to HR Administrators."
          actionLabel="Return to Dashboard"
          onAction={() => router.push('/dashboard')}
        />
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="max-w-7xl mx-auto py-20 flex flex-col items-center justify-center gap-3 text-xs text-[#747D75]">
        <Loader2 className="w-7 h-7 animate-spin text-[#17251F]" />
        <span className="font-medium">Loading billing plans & Razorpay status...</span>
      </div>
    );
  }

  const isBusyCheckout =
    screenState.type === 'creating_order' ||
    screenState.type === 'awaiting_checkout' ||
    screenState.type === 'verifying';

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-16">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-3 border-b border-[#E6E8E1]">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-2xl font-bold tracking-tight text-[#17251F]">
              Billing & Payments
            </h1>
            <Badge variant={gatewayStatus?.mode === 'live' ? 'forest' : gatewayStatus?.configured ? 'lime' : 'amber'} dot>
              {gatewayStatus?.mode === 'live'
                ? 'Razorpay Live'
                : gatewayStatus?.configured
                ? 'Razorpay Test Mode'
                : 'Setup Required'}
            </Badge>
            {subscription?.status === 'active' && (
              <Badge variant="blue">{subscription.planName}</Badge>
            )}
          </div>
          <p className="text-xs text-[#747D75] mt-1">
            Secure enterprise subscription billing via Razorpay (UPI, Credit/Debit Cards, Net Banking, Wallets & GST Invoices).
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            leftIcon={<RefreshCw className={`w-3.5 h-3.5 ${isOrdersLoading ? 'animate-spin' : ''}`} />}
            onClick={() => void fetchOrdersOnly(statusFilter)}
          >
            Refresh Status
          </Button>
          <Link href="/settings">
            <Button variant="ghost" size="sm">
              Integration Settings
            </Button>
          </Link>
        </div>
      </div>

      {/* Backend Auth / Connectivity Error */}
      {loadError && (
        <div className="p-4 rounded-xl bg-[#FDF2F2] border border-[#F8C8C8] text-xs text-[#9E2A2B] flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              <div className="font-bold">Could not load billing service</div>
              <p className="mt-0.5">{loadError}</p>
            </div>
          </div>
          <Button size="sm" variant="secondary" onClick={() => void fetchBillingData()}>
            Retry
          </Button>
        </div>
      )}

      {/* Gateway Configuration Notice */}
      {gatewayStatus && !gatewayStatus.configured && (
        <div className="p-4 rounded-xl bg-[#FEF6E7] border border-[#FBDCA8] text-xs text-[#92540D] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-[#D97706] shrink-0 mt-0.5" />
            <div className="space-y-1">
              <div className="font-bold text-[#17251F]">Razorpay Credentials Required</div>
              <p className="leading-relaxed">
                Real checkout is disabled until <code className="bg-white/80 px-1 py-0.5 rounded font-mono text-[#17251F]">RAZORPAY_KEY_ID</code> and{' '}
                <code className="bg-white/80 px-1 py-0.5 rounded font-mono text-[#17251F]">RAZORPAY_KEY_SECRET</code> are configured in{' '}
                <code className="bg-white/80 px-1 py-0.5 rounded font-mono text-[#17251F]">server/.env</code>. Test mode keys start with{' '}
                <code className="bg-white/80 px-1 py-0.5 rounded font-mono text-[#17251F]">rzp_test_</code>. No fake transactions are permitted.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Active KPI Overview */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          title="Current Plan"
          value={subscription?.planName || 'Sandbox Evaluation'}
          subtitle={
            subscription?.currentPeriodEnd
              ? `Renews ${new Date(subscription.currentPeriodEnd).toLocaleDateString('en-IN')}`
              : 'No active paid period'
          }
          badgeLabel={subscription?.status?.toUpperCase() || 'TRIAL'}
          icon={<Sparkles className="w-4 h-4" />}
        />
        <StatCard
          title="Seat Allocation"
          value={`${employees.length} / ${subscription?.seatLimit ?? 25}`}
          subtitle="Active organization seats"
          icon={<Users className="w-4 h-4" />}
        />
        <StatCard
          title="Total Verified Paid"
          value={formatInrFromPaise(summary.totalPaidPaise)}
          subtitle={`${summary.successfulOrders} successful transaction(s)`}
          icon={<CreditCard className="w-4 h-4" />}
        />
        <StatCard
          title="Open Orders"
          value={summary.pendingOrders + summary.processingOrders}
          subtitle={`${summary.failedOrders} failed • ${summary.refundedOrders} refunded`}
          icon={<CalendarDays className="w-4 h-4" />}
        />
      </div>

      {/* Dedicated Payment Outcome Screens */}
      {screenState.type === 'verifying' && (
        <Card className="border-2 border-[#5876D8] bg-[#EEF2FC]/50 p-6">
          <div className="flex flex-col sm:flex-row items-center gap-4 text-center sm:text-left">
            <div className="w-12 h-12 rounded-2xl bg-[#5876D8]/15 flex items-center justify-center shrink-0">
              <Loader2 className="w-6 h-6 text-[#344E9E] animate-spin" />
            </div>
            <div>
              <h3 className="text-base font-bold text-[#17251F]">
                Verifying Payment Signature with Server...
              </h3>
              <p className="text-xs text-[#747D75] mt-1">
                Confirming cryptographic HMAC-SHA256 signature and live Razorpay capture status for order{' '}
                <code className="font-mono text-[#17251F]">{screenState.order.id}</code>. Please do not close this tab.
              </p>
            </div>
          </div>
        </Card>
      )}

      {screenState.type === 'success' && (
        <Card className="border-2 border-[#2C5E1A] bg-[#EEF9D1]/40 p-6">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex items-start gap-4">
              <div className="w-12 h-12 rounded-2xl bg-[#17251F] text-[#C8ED78] flex items-center justify-center shrink-0">
                <CheckCircle2 className="w-6 h-6" />
              </div>
              <div className="space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-lg font-bold text-[#17251F]">
                    Payment Successful & Verified
                  </h3>
                  <Badge variant="lime" dot>Successful</Badge>
                </div>
                <p className="text-xs text-[#202820]">
                  Your order for <strong>{screenState.order.planName}</strong> ({formatInrFromPaise(screenState.order.amountPaise, true)}) has been verified and activated.
                </p>
                <div className="flex flex-wrap gap-x-4 gap-y-1 pt-1 text-[11px] text-[#747D75] font-mono">
                  <span>Order: {screenState.order.id}</span>
                  <span>Payment: {screenState.order.razorpayPaymentId || '—'}</span>
                  <span>Txn ID: {screenState.order.gatewayTransactionId || '—'}</span>
                  <span>Method: {formatPaymentMethodLabel(screenState.order.paymentMethod, screenState.order.paymentMethodDetails)}</span>
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <Button
                variant="primary"
                size="sm"
                leftIcon={<Receipt className="w-4 h-4 text-[#C8ED78]" />}
                onClick={() => setReceiptOrder(screenState.order)}
              >
                View Receipt
              </Button>
              <Button variant="secondary" size="sm" onClick={() => resetCheckoutFlow(true)}>
                Done
              </Button>
            </div>
          </div>
        </Card>
      )}

      {screenState.type === 'processing' && (
        <Card className="border-2 border-[#5876D8] bg-[#EEF2FC]/60 p-6">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex items-start gap-4">
              <div className="w-12 h-12 rounded-2xl bg-[#5876D8]/15 text-[#344E9E] flex items-center justify-center shrink-0">
                <Clock className="w-6 h-6" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-base font-bold text-[#17251F]">Payment Processing</h3>
                  <Badge variant="blue" dot>Processing</Badge>
                </div>
                <p className="text-xs text-[#747D75] mt-1">{screenState.message}</p>
                <p className="text-[11px] font-mono text-[#747D75] mt-1">
                  Order: {screenState.order.id} • Gateway ID: {screenState.order.razorpayPaymentId || screenState.order.razorpayOrderId}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="primary"
                size="sm"
                isLoading={actionOrderId === screenState.order.id}
                onClick={() => void handleSyncOrder(screenState.order.id, true)}
              >
                Sync with Gateway
              </Button>
              <Button variant="secondary" size="sm" onClick={() => resetCheckoutFlow(true)}>
                Dismiss
              </Button>
            </div>
          </div>
        </Card>
      )}

      {screenState.type === 'failed' && (
        <Card className="border-2 border-[#E11D48] bg-[#FDF2F2] p-6">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex items-start gap-4">
              <div className="w-12 h-12 rounded-2xl bg-[#9E2A2B]/10 text-[#9E2A2B] flex items-center justify-center shrink-0">
                <XCircle className="w-6 h-6" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-base font-bold text-[#9E2A2B]">Payment Failed</h3>
                  <Badge variant="rose" dot>Failed</Badge>
                </div>
                <p className="text-xs text-[#9E2A2B]/90 mt-1">{screenState.error}</p>
                <p className="text-[11px] font-mono text-[#747D75] mt-1">
                  Order: {screenState.order.id} {screenState.order.failureCode ? `• Code: ${screenState.order.failureCode}` : ''}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Button variant="primary" size="sm" onClick={() => { resetCheckoutFlow(true); void handlePayNow(); }}>
                Retry Payment
              </Button>
              <Button variant="secondary" size="sm" onClick={() => resetCheckoutFlow(true)}>
                Close
              </Button>
            </div>
          </div>
        </Card>
      )}

      {screenState.type === 'cancelled' && (
        <Card className="border border-[#D0D4CA] bg-[#FAFBF8] p-6">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex items-start gap-4">
              <div className="w-12 h-12 rounded-2xl bg-[#F0F2EB] text-[#747D75] flex items-center justify-center shrink-0">
                <Ban className="w-6 h-6" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-base font-bold text-[#17251F]">Payment Cancelled</h3>
                  <Badge variant="outline" dot>Cancelled</Badge>
                </div>
                <p className="text-xs text-[#747D75] mt-1">{screenState.reason}</p>
                <p className="text-[11px] font-mono text-[#747D75] mt-1">
                  Order: {screenState.order.id} • No amount has been charged.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Button variant="primary" size="sm" onClick={() => { resetCheckoutFlow(true); void handlePayNow(); }}>
                Try Again
              </Button>
              <Button variant="secondary" size="sm" onClick={() => resetCheckoutFlow(true)}>
                Close
              </Button>
            </div>
          </div>
        </Card>
      )}

      {screenState.type === 'network_recovery' && (
        <Card className="border-2 border-[#D97706] bg-[#FEF6E7] p-6">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex items-start gap-4">
              <div className="w-12 h-12 rounded-2xl bg-[#D97706]/15 text-[#92540D] flex items-center justify-center shrink-0">
                <AlertTriangle className="w-6 h-6" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-base font-bold text-[#17251F]">Verification Interrupted</h3>
                  <Badge variant="amber" dot>Action Needed</Badge>
                </div>
                <p className="text-xs text-[#92540D] mt-1">{screenState.message}</p>
                <p className="text-[11px] font-mono text-[#747D75] mt-1">
                  Order: {screenState.order.id} • Razorpay Order: {screenState.order.razorpayOrderId}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="primary"
                size="sm"
                isLoading={actionOrderId === screenState.order.id}
                onClick={() => void handleSyncOrder(screenState.order.id, true)}
              >
                Sync with Razorpay
              </Button>
              <Button variant="secondary" size="sm" onClick={() => resetCheckoutFlow(true)}>
                Dismiss
              </Button>
            </div>
          </div>
        </Card>
      )}

      {/* Plans + Order Summary Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Plan Selection */}
        <div className="lg:col-span-7 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-[#17251F] uppercase tracking-wider">
              1. Select Plan or Seat Add-On
            </h2>
            <span className="text-[11px] text-[#747D75]">
              All prices in INR • 18% GST applied server-side
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {plans.map((plan) => {
              const isSelected = plan.id === selectedPlanId;
              return (
                <button
                  key={plan.id}
                  type="button"
                  onClick={() => handleSelectPlan(plan)}
                  className={`text-left p-5 rounded-xl border-2 transition-all flex flex-col justify-between cursor-pointer ${
                    isSelected
                      ? 'border-[#17251F] bg-[#FFFFFF] shadow-md ring-2 ring-[#C8ED78]/60'
                      : 'border-[#E6E8E1] bg-[#FFFFFF] hover:border-[#CADACD]'
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-2">
                      <Badge
                        variant={
                          plan.recommended ? 'lime' : plan.category === 'addon' ? 'blue' : 'default'
                        }
                      >
                        {plan.badge || (plan.category === 'addon' ? 'Add-On' : 'Annual')}
                      </Badge>
                      {isSelected && (
                        <span className="inline-flex items-center gap-1 text-[10px] font-bold text-[#2C5E1A] uppercase">
                          <CheckCircle2 className="w-3.5 h-3.5" /> Selected
                        </span>
                      )}
                    </div>

                    <h3 className="text-base font-bold text-[#17251F]">{plan.name}</h3>
                    <p className="text-xs text-[#747D75] mt-1 leading-relaxed">{plan.tagline}</p>

                    <div className="mt-4 flex items-baseline gap-1.5">
                      <span className="text-2xl font-black text-[#17251F]">
                        {formatInrFromPaise(plan.unitPricePaise)}
                      </span>
                      <span className="text-[11px] text-[#747D75]">
                        + {plan.taxRatePercent}% GST {plan.category === 'addon' ? '/ 10 seats' : '/ year'}
                      </span>
                    </div>

                    <ul className="mt-4 space-y-1.5 border-t border-[#F0F2EB] pt-3">
                      {plan.features.slice(0, 4).map((feature, idx) => (
                        <li key={idx} className="flex items-start gap-2 text-[11px] text-[#202820]">
                          <CheckCircle2 className="w-3.5 h-3.5 text-[#2C5E1A] shrink-0 mt-0.5" />
                          <span>{feature}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="mt-4 pt-3 border-t border-[#F0F2EB] flex items-center justify-between text-[11px] font-semibold text-[#17251F]">
                    <span>
                      {plan.category === 'addon'
                        ? `+${plan.seatsPerUnit} seats / pack`
                        : `Up to ${plan.seatsPerUnit} seats`}
                    </span>
                    <span className="text-[#5876D8]">
                      {isSelected ? 'In Order Summary' : 'Select →'}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Right: Order Summary & Secure Checkout */}
        <div className="lg:col-span-5 lg:sticky lg:top-20">
          <Card elevated className="overflow-hidden border-[#17251F]/20">
            <CardHeader className="bg-[#17251F] text-white border-b-0">
              <div>
                <CardTitle className="text-white flex items-center gap-2">
                  <Receipt className="w-4 h-4 text-[#C8ED78]" />
                  Order Summary
                </CardTitle>
                <CardDescription className="text-[#CADACD]">
                  Final amount is securely computed and locked by our server
                </CardDescription>
              </div>
              <Lock className="w-4 h-4 text-[#C8ED78] shrink-0" />
            </CardHeader>

            <CardContent className="space-y-5 text-xs">
              {selectedPlan && (
                <>
                  {/* Selected item */}
                  <div className="p-3.5 rounded-xl bg-[#FAFBF8] border border-[#E6E8E1] space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-bold text-[#17251F] text-sm">
                          {selectedPlan.name}
                        </div>
                        <div className="text-[11px] text-[#747D75] mt-0.5">
                          {selectedPlan.category === 'addon'
                            ? `Adds ${previewSeats} employee seat(s) to organization`
                            : `Annual license • Up to ${previewSeats} evaluated seats`}
                        </div>
                      </div>
                      <Badge variant="sage">
                        {selectedPlan.billingCycle === 'annual' ? 'Annual' : 'One-Time'}
                      </Badge>
                    </div>

                    {selectedPlan.maxQuantity > selectedPlan.minQuantity && (
                      <div className="flex items-center justify-between pt-2 border-t border-[#E6E8E1]">
                        <span className="font-medium text-[#202820]">
                          Quantity (packs of 10 seats)
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleChangeQuantity(quantity - 1)}
                            disabled={quantity <= selectedPlan.minQuantity || isBusyCheckout}
                            className="w-7 h-7 rounded-lg border border-[#E6E8E1] bg-white flex items-center justify-center hover:bg-[#F0F2EB] disabled:opacity-40 cursor-pointer"
                            aria-label="Decrease quantity"
                          >
                            <Minus className="w-3.5 h-3.5" />
                          </button>
                          <span className="w-8 text-center font-mono font-bold text-[#17251F]">
                            {quantity}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleChangeQuantity(quantity + 1)}
                            disabled={quantity >= selectedPlan.maxQuantity || isBusyCheckout}
                            className="w-7 h-7 rounded-lg border border-[#E6E8E1] bg-white flex items-center justify-center hover:bg-[#F0F2EB] disabled:opacity-40 cursor-pointer"
                            aria-label="Increase quantity"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Billing Details */}
                  <div className="space-y-3">
                    <div className="font-bold text-[#17251F] uppercase tracking-wider text-[10px]">
                      Billing & GST Invoice Details
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block font-medium text-[#202820] mb-1">
                          Company Name
                        </label>
                        <input
                          type="text"
                          value={companyName}
                          onChange={(e) => setCompanyName(e.target.value)}
                          placeholder="Acme Technologies Pvt Ltd"
                          disabled={isBusyCheckout}
                          className="w-full px-3 py-2 bg-white border border-[#E6E8E1] rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-[#17251F]"
                        />
                      </div>
                      <div>
                        <label className="block font-medium text-[#202820] mb-1">
                          Billing Email *
                        </label>
                        <input
                          type="email"
                          required
                          value={billingEmail}
                          onChange={(e) => setBillingEmail(e.target.value)}
                          placeholder="finance@company.com"
                          disabled={isBusyCheckout}
                          className="w-full px-3 py-2 bg-white border border-[#E6E8E1] rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-[#17251F]"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block font-medium text-[#202820] mb-1">
                        GSTIN <span className="text-[#747D75] font-normal">(Optional)</span>
                      </label>
                      <input
                        type="text"
                        value={gstin}
                        onChange={(e) => setGstin(e.target.value.toUpperCase())}
                        maxLength={15}
                        placeholder="22AAAAA0000A1Z5"
                        disabled={isBusyCheckout}
                        className="w-full px-3 py-2 bg-white border border-[#E6E8E1] rounded-lg text-xs font-mono uppercase focus:outline-none focus:ring-2 focus:ring-[#17251F]"
                      />
                    </div>
                    <div>
                      <label className="block font-medium text-[#202820] mb-1">
                        Billing Address <span className="text-[#747D75] font-normal">(Optional)</span>
                      </label>
                      <input
                        type="text"
                        value={billingAddress}
                        onChange={(e) => setBillingAddress(e.target.value)}
                        placeholder="Bengaluru, Karnataka, India"
                        disabled={isBusyCheckout}
                        className="w-full px-3 py-2 bg-white border border-[#E6E8E1] rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-[#17251F]"
                      />
                    </div>
                  </div>

                  {/* Price Breakdown */}
                  <div className="space-y-2 pt-3 border-t border-[#E6E8E1]">
                    <div className="flex justify-between text-[#747D75]">
                      <span>
                        Subtotal ({quantity} × {formatInrFromPaise(selectedPlan.unitPricePaise)})
                      </span>
                      <span className="font-mono text-[#202820]">
                        {formatInrFromPaise(previewSubtotalPaise, true)}
                      </span>
                    </div>
                    <div className="flex justify-between text-[#747D75]">
                      <span>GST ({selectedPlan.taxRatePercent}%)</span>
                      <span className="font-mono text-[#202820]">
                        {formatInrFromPaise(previewTaxPaise, true)}
                      </span>
                    </div>
                    <div className="flex justify-between items-baseline pt-2.5 border-t border-[#E6E8E1]">
                      <span className="text-sm font-bold text-[#17251F]">Total Payable</span>
                      <span className="text-xl font-black font-mono text-[#17251F]">
                        {formatInrFromPaise(previewTotalPaise, true)}
                      </span>
                    </div>
                  </div>

                  {formError && (
                    <div className="p-3 rounded-lg bg-[#FDF2F2] border border-[#F8C8C8] text-[#9E2A2B] text-[11px] flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>{formError}</span>
                    </div>
                  )}

                  {/* Pay Now Button */}
                  <Button
                    variant="accent"
                    size="lg"
                    className="w-full font-bold shadow-md hover:shadow-lg"
                    isLoading={isBusyCheckout}
                    disabled={!gatewayStatus?.configured || isBusyCheckout}
                    rightIcon={!isBusyCheckout ? <ArrowRight className="w-4 h-4" /> : undefined}
                    onClick={() => void handlePayNow()}
                  >
                    {screenState.type === 'creating_order'
                      ? 'Creating Secure Order...'
                      : screenState.type === 'awaiting_checkout'
                      ? 'Checkout Open...'
                      : screenState.type === 'verifying'
                      ? 'Verifying Payment...'
                      : `Pay Now • ${formatInrFromPaise(previewTotalPaise, true)}`}
                  </Button>

                  {/* Cancel helper when checkout is active */}
                  {screenState.type === 'awaiting_checkout' && (
                    <Button
                      variant="secondary"
                      size="sm"
                      className="w-full"
                      onClick={() => {
                        activeRazorpayRef.current?.close();
                      }}
                    >
                      Cancel Payment
                    </Button>
                  )}

                  {/* Supported Payment Methods */}
                  <div className="pt-2 space-y-2">
                    <div className="text-[10px] font-bold text-[#747D75] uppercase tracking-wider text-center">
                      Supported Indian Payment Methods via Razorpay
                    </div>
                    <div className="grid grid-cols-4 gap-2 text-[10px] text-[#202820]">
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
                  </div>
                </>
              )}
            </CardContent>

            <CardFooter className="text-[11px] gap-2">
              <div className="flex items-center gap-1.5 text-[#2C5E1A] font-medium">
                <ShieldCheck className="w-4 h-4 shrink-0" />
                <span>256-bit SSL & Server HMAC-SHA256 Verified</span>
              </div>
              <span className="font-mono text-[10px] uppercase">
                {gatewayStatus?.mode === 'live' ? 'LIVE' : 'TEST'}
              </span>
            </CardFooter>
          </Card>
        </div>
      </div>

      {/* Transaction & Order History */}
      <Card>
        <CardHeader className="flex-col sm:flex-row sm:items-center">
          <div>
            <CardTitle className="flex items-center gap-2">
              <FileCheck2 className="w-4 h-4 text-[#17251F]" />
              Payment & Order History
            </CardTitle>
            <CardDescription>
              Authoritative server-verified ledger of all subscription orders, webhooks, and refunds.
            </CardDescription>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {(['ALL', 'Pending', 'Processing', 'Successful', 'Failed', 'Cancelled', 'Refunded'] as const).map(
              (st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => handleStatusFilterChange(st)}
                  className={`px-2.5 py-1 rounded-full text-[11px] font-medium border transition-colors cursor-pointer ${
                    statusFilter === st
                      ? 'bg-[#17251F] text-white border-[#17251F]'
                      : 'bg-white text-[#747D75] border-[#E6E8E1] hover:bg-[#F7F7F2]'
                  }`}
                >
                  {st === 'ALL' ? 'All' : st}
                </button>
              )
            )}
          </div>
        </CardHeader>

        <CardContent className="p-0">
          {orders.length === 0 ? (
            <div className="p-6">
              <EmptyState
                icon={<Receipt className="w-8 h-8 text-[#747D75]" />}
                title="No payment orders found"
                description={
                  statusFilter === 'ALL'
                    ? 'Select a plan above and click Pay Now to create your first secure Razorpay order.'
                    : `No orders matched the '${statusFilter}' status filter.`
                }
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-[#FAFBF8] border-b border-[#E6E8E1] text-[10px] font-bold uppercase tracking-wider text-[#747D75]">
                    <th className="px-5 py-3">Order & Plan</th>
                    <th className="px-4 py-3">Amount</th>
                    <th className="px-4 py-3">Method</th>
                    <th className="px-4 py-3">Gateway Ref</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Date</th>
                    <th className="px-5 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E6E8E1] text-xs">
                  {orders.map((ord) => (
                    <tr key={ord.id} className="hover:bg-[#FAFBF8]/70 transition-colors">
                      <td className="px-5 py-3.5">
                        <div className="font-bold text-[#17251F]">{ord.planName}</div>
                        <div className="text-[11px] text-[#747D75] font-mono">{ord.id}</div>
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="font-mono font-bold text-[#17251F]">
                          {formatInrFromPaise(ord.amountPaise, true)}
                        </div>
                        <div className="text-[10px] text-[#747D75]">{ord.currency} incl. GST</div>
                      </td>
                      <td className="px-4 py-3.5 text-[#202820]">
                        {formatPaymentMethodLabel(ord.paymentMethod, ord.paymentMethodDetails)}
                      </td>
                      <td className="px-4 py-3.5 font-mono text-[11px] text-[#747D75]">
                        <div>{ord.razorpayPaymentId || ord.razorpayOrderId}</div>
                        {ord.gatewayTransactionId && ord.gatewayTransactionId !== ord.razorpayPaymentId && (
                          <div className="text-[10px] text-[#2C5E1A]">
                            Txn: {ord.gatewayTransactionId}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3.5">
                        <Badge variant={getStatusBadgeVariant(ord.status)} dot>
                          {ord.status}
                        </Badge>
                      </td>
                      <td className="px-4 py-3.5 text-[11px] text-[#747D75] whitespace-nowrap">
                        {new Date(ord.transactionTimestamp || ord.createdAt).toLocaleString('en-IN', {
                          day: '2-digit',
                          month: 'short',
                          year: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </td>
                      <td className="px-5 py-3.5 text-right whitespace-nowrap">
                        <div className="flex items-center justify-end gap-1.5">
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => setReceiptOrder(ord)}
                          >
                            Details
                          </Button>
                          {(ord.status === 'Pending' || ord.status === 'Processing') && (
                            <>
                              <Button
                                size="sm"
                                variant="ghost"
                                isLoading={actionOrderId === ord.id}
                                onClick={() => void handleSyncOrder(ord.id)}
                                title="Verify latest status with Razorpay"
                              >
                                <RefreshCw className="w-3.5 h-3.5" />
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={actionOrderId === ord.id}
                                onClick={() => void handleCancelOrder(ord.id)}
                                title="Cancel order"
                                className="text-[#9E2A2B] hover:bg-[#FDF2F2]"
                              >
                                <Ban className="w-3.5 h-3.5" />
                              </Button>
                            </>
                          )}
                          {ord.status === 'Successful' && (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => handleOpenRefundModal(ord)}
                              title="Issue Refund"
                              className="text-[#92540D] hover:bg-[#FEF6E7]"
                            >
                              <Undo2 className="w-3.5 h-3.5" />
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Order Detail & Receipt Modal */}
      <Modal
        isOpen={Boolean(receiptOrder)}
        onClose={() => setReceiptOrder(null)}
        title={receiptOrder ? `Order Receipt • ${receiptOrder.id}` : 'Order Receipt'}
        description="Server-verified payment summary and status audit history"
        maxWidth="lg"
      >
        {receiptOrder && (
          <div className="space-y-5 text-xs">
            <div className="flex items-center justify-between p-4 rounded-xl bg-[#FAFBF8] border border-[#E6E8E1]">
              <div>
                <div className="font-bold text-sm text-[#17251F]">{receiptOrder.planName}</div>
                <div className="text-[11px] text-[#747D75]">
                  {receiptOrder.orderDetails?.companyName || settings.name} •{' '}
                  {receiptOrder.orderDetails?.billingEmail || receiptOrder.userEmail}
                </div>
                {receiptOrder.orderDetails?.gstin && (
                  <div className="text-[11px] font-mono text-[#747D75] mt-0.5">
                    GSTIN: {receiptOrder.orderDetails.gstin}
                  </div>
                )}
              </div>
              <Badge variant={getStatusBadgeVariant(receiptOrder.status)} dot>
                {receiptOrder.status}
              </Badge>
            </div>

            <div className="grid grid-cols-2 gap-3 p-4 rounded-xl border border-[#E6E8E1] bg-white">
              <div>
                <span className="text-[10px] text-[#747D75] uppercase font-bold block">Internal Order ID</span>
                <span className="font-mono text-[#17251F]">{receiptOrder.id}</span>
              </div>
              <div>
                <span className="text-[10px] text-[#747D75] uppercase font-bold block">Razorpay Order ID</span>
                <span className="font-mono text-[#17251F]">{receiptOrder.razorpayOrderId}</span>
              </div>
              <div>
                <span className="text-[10px] text-[#747D75] uppercase font-bold block">Payment ID</span>
                <span className="font-mono text-[#17251F]">{receiptOrder.razorpayPaymentId || '—'}</span>
              </div>
              <div>
                <span className="text-[10px] text-[#747D75] uppercase font-bold block">Gateway Txn / RRN</span>
                <span className="font-mono text-[#17251F]">{receiptOrder.gatewayTransactionId || '—'}</span>
              </div>
              <div>
                <span className="text-[10px] text-[#747D75] uppercase font-bold block">Payment Method</span>
                <span className="text-[#17251F] font-medium">
                  {formatPaymentMethodLabel(receiptOrder.paymentMethod, receiptOrder.paymentMethodDetails)}
                </span>
              </div>
              <div>
                <span className="text-[10px] text-[#747D75] uppercase font-bold block">Verification</span>
                <span className="text-[#2C5E1A] font-semibold">
                  {receiptOrder.signatureVerified ? 'HMAC-SHA256 Verified' : 'Awaiting Verification'}
                </span>
              </div>
            </div>

            {/* Amount Breakdown */}
            <div className="p-4 rounded-xl border border-[#E6E8E1] space-y-1.5">
              <div className="flex justify-between text-[#747D75]">
                <span>Subtotal</span>
                <span className="font-mono">{formatInrFromPaise(receiptOrder.subtotalPaise, true)}</span>
              </div>
              <div className="flex justify-between text-[#747D75]">
                <span>GST ({receiptOrder.taxRatePercent}%)</span>
                <span className="font-mono">{formatInrFromPaise(receiptOrder.taxPaise, true)}</span>
              </div>
              <div className="flex justify-between font-bold text-sm text-[#17251F] pt-2 border-t border-[#E6E8E1]">
                <span>Total ({receiptOrder.currency})</span>
                <span className="font-mono">{formatInrFromPaise(receiptOrder.amountPaise, true)}</span>
              </div>
              {receiptOrder.refundId && (
                <div className="flex justify-between text-[#92540D] pt-1 text-[11px]">
                  <span>Refunded ({receiptOrder.refundId})</span>
                  <span className="font-mono">
                    {formatInrFromPaise(receiptOrder.refundAmountPaise || 0, true)}
                  </span>
                </div>
              )}
            </div>

            {/* Status Timeline */}
            {receiptOrder.statusHistory?.length > 0 && (
              <div className="space-y-2">
                <div className="text-[10px] font-bold text-[#747D75] uppercase tracking-wider">
                  Audit Status Timeline
                </div>
                <div className="divide-y divide-[#E6E8E1] border border-[#E6E8E1] rounded-xl overflow-hidden">
                  {receiptOrder.statusHistory.map((ev, idx) => (
                    <div key={idx} className="p-3 bg-white flex items-start justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-2">
                          <Badge variant={getStatusBadgeVariant(ev.status)}>{ev.status}</Badge>
                          <span className="text-[10px] font-mono text-[#747D75] uppercase">
                            via {ev.source}
                          </span>
                        </div>
                        {ev.reason && <p className="text-[11px] text-[#202820] mt-1">{ev.reason}</p>}
                      </div>
                      <span className="text-[10px] font-mono text-[#747D75] shrink-0">
                        {new Date(ev.timestamp).toLocaleString('en-IN')}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <Button
                variant="secondary"
                size="sm"
                leftIcon={<Printer className="w-3.5 h-3.5" />}
                onClick={() => window.print()}
              >
                Print Receipt
              </Button>
              {receiptOrder.status === 'Successful' && (
                <Button
                  variant="danger"
                  size="sm"
                  leftIcon={<Undo2 className="w-3.5 h-3.5" />}
                  onClick={() => {
                    const target = receiptOrder;
                    setReceiptOrder(null);
                    handleOpenRefundModal(target);
                  }}
                >
                  Issue Refund
                </Button>
              )}
              <Button variant="primary" size="sm" onClick={() => setReceiptOrder(null)}>
                Close
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Refund Confirmation Modal */}
      <Modal
        isOpen={Boolean(refundOrder)}
        onClose={() => setRefundOrder(null)}
        title="Initiate Razorpay Refund"
        description={
          refundOrder
            ? `Order ${refundOrder.id} • Paid ${formatInrFromPaise(refundOrder.amountPaise, true)}`
            : ''
        }
        maxWidth="sm"
      >
        {refundOrder && (
          <form onSubmit={handleConfirmRefund} className="space-y-4 text-xs">
            <div>
              <label className="block font-semibold text-[#17251F] mb-1">
                Refund Amount (INR)
              </label>
              <input
                type="number"
                step="0.01"
                min="1"
                max={(refundOrder.amountPaise / 100).toFixed(2)}
                required
                value={refundAmountInr}
                onChange={(e) => setRefundAmountInr(e.target.value)}
                className="w-full px-3 py-2 bg-white border border-[#E6E8E1] rounded-lg font-mono text-xs focus:ring-2 focus:ring-[#17251F]"
              />
              <span className="text-[10px] text-[#747D75] mt-1 block">
                Enter full amount for complete refund, or a lesser amount for partial refund.
              </span>
            </div>

            <div>
              <label className="block font-semibold text-[#17251F] mb-1">
                Refund Reason *
              </label>
              <textarea
                rows={3}
                required
                value={refundReason}
                onChange={(e) => setRefundReason(e.target.value)}
                placeholder="e.g. Duplicate billing request or plan downgrade"
                className="w-full px-3 py-2 bg-white border border-[#E6E8E1] rounded-lg text-xs focus:ring-2 focus:ring-[#17251F]"
              />
            </div>

            <div className="p-3 rounded-lg bg-[#FEF6E7] border border-[#FBDCA8] text-[11px] text-[#92540D]">
              This calls the official Razorpay Refunds API and records the refund in the audit trail.
            </div>

            <div className="flex items-center justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setRefundOrder(null)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="danger"
                size="sm"
                isLoading={isRefunding}
              >
                Confirm Refund
              </Button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}

export default function BillingPage() {
  return (
    <Suspense
      fallback={
        <div className="max-w-7xl mx-auto py-20 flex flex-col items-center justify-center gap-3 text-xs text-[#747D75]">
          <Loader2 className="w-7 h-7 animate-spin text-[#17251F]" />
          <span className="font-medium">Loading Billing & Payments...</span>
        </div>
      }
    >
      <BillingPageInner />
    </Suspense>
  );
}
