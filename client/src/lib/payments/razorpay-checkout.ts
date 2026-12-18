'use client';

export interface RazorpaySuccessResponse {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
}

export interface RazorpayFailureResponse {
  error: {
    code: string;
    description: string;
    source?: string;
    step?: string;
    reason?: string;
    metadata?: {
      order_id?: string;
      payment_id?: string;
    };
  };
}

export interface RazorpayCheckoutOptions {
  key: string;
  amount: number; // integer paise
  currency: string;
  name: string;
  description: string;
  order_id: string;
  prefill?: {
    name?: string;
    email?: string;
    contact?: string;
  };
  notes?: Record<string, string>;
  theme?: {
    color?: string;
  };
  modal?: {
    ondismiss?: () => void;
    escape?: boolean;
    confirm_close?: boolean;
  };
  handler: (response: RazorpaySuccessResponse) => void | Promise<void>;
}

export interface RazorpayInstance {
  open: () => void;
  close: () => void;
  on: (event: 'payment.failed', handler: (response: RazorpayFailureResponse) => void) => void;
}

declare global {
  interface Window {
    Razorpay?: new (options: RazorpayCheckoutOptions) => RazorpayInstance;
  }
}

const RAZORPAY_SCRIPT_SRC = 'https://checkout.razorpay.com/v1/checkout.js';
let scriptLoadPromise: Promise<boolean> | null = null;

/**
 * Dynamically loads the official Razorpay Checkout script once.
 * Never embeds secrets; only loads Razorpay's official browser checkout widget.
 */
export function loadRazorpayScript(): Promise<boolean> {
  if (typeof window === 'undefined') {
    return Promise.resolve(false);
  }

  if (typeof window.Razorpay === 'function') {
    return Promise.resolve(true);
  }

  if (scriptLoadPromise) {
    return scriptLoadPromise;
  }

  scriptLoadPromise = new Promise<boolean>((resolve) => {
    const existingScript = document.querySelector<HTMLScriptElement>(
      `script[src="${RAZORPAY_SCRIPT_SRC}"]`
    );

    if (existingScript) {
      existingScript.addEventListener('load', () => resolve(typeof window.Razorpay === 'function'));
      existingScript.addEventListener('error', () => {
        scriptLoadPromise = null;
        resolve(false);
      });
      return;
    }

    const script = document.createElement('script');
    script.src = RAZORPAY_SCRIPT_SRC;
    script.async = true;
    script.crossOrigin = 'anonymous';

    const timeout = window.setTimeout(() => {
      scriptLoadPromise = null;
      resolve(false);
    }, 15000);

    script.onload = () => {
      window.clearTimeout(timeout);
      resolve(typeof window.Razorpay === 'function');
    };

    script.onerror = () => {
      window.clearTimeout(timeout);
      scriptLoadPromise = null;
      resolve(false);
    };

    document.body.appendChild(script);
  });

  return scriptLoadPromise;
}

/**
 * Formats an integer amount in paise to Indian Rupee display string (e.g., ₹5,899.00).
 */
export function formatInrFromPaise(paise: number, showDecimals = false): string {
  const rupees = Number(paise || 0) / 100;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: showDecimals ? 2 : rupees % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(rupees);
}

/**
 * Formats payment method labels cleanly for invoices and order tables.
 */
export function formatPaymentMethodLabel(
  method: string | null | undefined,
  details?: {
    bank?: string | null;
    wallet?: string | null;
    vpaMasked?: string | null;
    cardNetwork?: string | null;
    cardLast4?: string | null;
    cardType?: string | null;
  }
): string {
  if (!method) return '—';
  switch (method.toLowerCase()) {
    case 'upi':
      return details?.vpaMasked ? `UPI (${details.vpaMasked})` : 'UPI';
    case 'card': {
      const network = details?.cardNetwork || 'Card';
      return details?.cardLast4 ? `${network} •••• ${details.cardLast4}` : 'Credit / Debit Card';
    }
    case 'netbanking':
      return details?.bank ? `Net Banking (${details.bank})` : 'Net Banking';
    case 'wallet':
      return details?.wallet ? `Wallet (${details.wallet})` : 'Wallet';
    case 'emi':
      return 'EMI';
    default:
      return method.toUpperCase();
  }
}
