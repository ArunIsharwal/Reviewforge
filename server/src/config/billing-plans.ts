/**
 * ReviewForge - Server-Authoritative Billing Plans Catalog
 *
 * SECURITY RULE:
 * Payable amounts, GST, currency, and seat allocations are ALWAYS computed
 * exclusively from this catalog on the server. Any price/amount sent by the
 * frontend is strictly ignored.
 */

export type BillingPlanId =
  | 'starter_cycle'
  | 'growth_annual'
  | 'enterprise_annual'
  | 'seat_pack_10';

export type PlanCategory = 'subscription' | 'addon';
export type BillingCycleType = 'annual' | 'one_time';

export interface BillingPlan {
  id: BillingPlanId;
  name: string;
  tagline: string;
  category: PlanCategory;
  billingCycle: BillingCycleType;
  /** Base price per unit in integer paise (INR * 100) excluding GST */
  unitPricePaise: number;
  /** Display base price per unit in INR */
  unitPriceInr: number;
  /** GST rate applied server-side */
  taxRatePercent: number;
  currency: 'INR';
  /** Number of seats granted (for subscription) or added (for addon) per unit */
  seatsPerUnit: number;
  minQuantity: number;
  maxQuantity: number;
  durationDays: number;
  recommended?: boolean;
  badge?: string;
  features: string[];
}

export interface ServerPriceBreakdown {
  plan: BillingPlan;
  quantity: number;
  unitPricePaise: number;
  subtotalPaise: number;
  taxRatePercent: number;
  taxPaise: number;
  amountPaise: number;
  currency: 'INR';
  subtotalInr: number;
  taxInr: number;
  amountInr: number;
  seatsGranted: number;
}

export const GST_RATE_PERCENT = 18;

export const BILLING_PLANS: readonly BillingPlan[] = [
  {
    id: 'starter_cycle',
    name: 'Starter Review Cycle',
    tagline: 'Ideal for small teams launching structured 360° appraisals.',
    category: 'subscription',
    billingCycle: 'annual',
    unitPricePaise: 499900, // ₹4,999
    unitPriceInr: 4999,
    taxRatePercent: GST_RATE_PERCENT,
    currency: 'INR',
    seatsPerUnit: 25,
    minQuantity: 1,
    maxQuantity: 1,
    durationDays: 365,
    badge: 'Small Teams',
    features: [
      'Up to 25 evaluated employee seats',
      '1 annual 360° review cycle & Q1–Q4 OKRs',
      'Anonymous peer feedback workflows',
      'Employee self-reflections & PDF exports',
      'Role-based access (HR, Manager, Employee)',
    ],
  },
  {
    id: 'growth_annual',
    name: 'Growth Annual Plan',
    tagline: 'Complete AI-powered evidence synthesis for scaling organizations.',
    category: 'subscription',
    billingCycle: 'annual',
    unitPricePaise: 1499900, // ₹14,999
    unitPriceInr: 14999,
    taxRatePercent: GST_RATE_PERCENT,
    currency: 'INR',
    seatsPerUnit: 75,
    minQuantity: 1,
    maxQuantity: 1,
    durationDays: 365,
    recommended: true,
    badge: 'Most Popular',
    features: [
      'Up to 75 evaluated employee seats',
      'Unlimited review cycles & OKR tracking',
      'AI Review Studio with Google Gemini synthesis',
      'Private manager notes & evidence traceability',
      'Dual-approval executive calibration queue',
      'Analytics dashboards & CSV/PDF reporting',
    ],
  },
  {
    id: 'enterprise_annual',
    name: 'Enterprise Annual Plan',
    tagline: 'Full governance, unlimited cycles, and high-capacity AI calibration.',
    category: 'subscription',
    billingCycle: 'annual',
    unitPricePaise: 3999900, // ₹39,999
    unitPriceInr: 39999,
    taxRatePercent: GST_RATE_PERCENT,
    currency: 'INR',
    seatsPerUnit: 250,
    minQuantity: 1,
    maxQuantity: 1,
    durationDays: 365,
    badge: 'Enterprise',
    features: [
      'Up to 250 evaluated employee seats',
      'Multi-department executive calibration suite',
      'Priority AI synthesis quota & audit logs',
      'Strict anonymity & PII masking safeguards',
      'Dedicated onboarding & GST tax invoicing',
      'Full REST API & webhook event auditing',
    ],
  },
  {
    id: 'seat_pack_10',
    name: 'Additional 10 Employee Seats',
    tagline: 'Expand your active organization capacity anytime without switching tiers.',
    category: 'addon',
    billingCycle: 'one_time',
    unitPricePaise: 199900, // ₹1,999 per pack of 10 seats
    unitPriceInr: 1999,
    taxRatePercent: GST_RATE_PERCENT,
    currency: 'INR',
    seatsPerUnit: 10,
    minQuantity: 1,
    maxQuantity: 25,
    durationDays: 365,
    badge: 'Seat Add-On',
    features: [
      '+10 employee seats per pack purchased',
      'Instant capacity activation after verification',
      'Works with any active ReviewForge plan',
      'Includes full OKR & 360° feedback access',
    ],
  },
] as const;

const PLAN_MAP = new Map<string, BillingPlan>(BILLING_PLANS.map((plan) => [plan.id, plan]));

export function getBillingPlanById(planId: string): BillingPlan | null {
  return PLAN_MAP.get(planId) ?? null;
}

/**
 * Computes authoritative order totals in integer paise on the server.
 * Throws if planId is unknown or quantity is outside allowed range.
 */
export function calculateServerOrderAmount(
  planId: string,
  rawQuantity: number = 1
): ServerPriceBreakdown {
  const plan = getBillingPlanById(planId);
  if (!plan) {
    throw new Error(`Invalid billing plan identifier: '${planId}'`);
  }

  const quantity = Math.trunc(Number(rawQuantity));
  if (!Number.isFinite(quantity) || quantity < plan.minQuantity || quantity > plan.maxQuantity) {
    throw new Error(
      `Quantity for '${plan.name}' must be an integer between ${plan.minQuantity} and ${plan.maxQuantity}.`
    );
  }

  const subtotalPaise = plan.unitPricePaise * quantity;
  const taxPaise = Math.round((subtotalPaise * plan.taxRatePercent) / 100);
  const amountPaise = subtotalPaise + taxPaise;

  return {
    plan,
    quantity,
    unitPricePaise: plan.unitPricePaise,
    subtotalPaise,
    taxRatePercent: plan.taxRatePercent,
    taxPaise,
    amountPaise,
    currency: plan.currency,
    subtotalInr: Number((subtotalPaise / 100).toFixed(2)),
    taxInr: Number((taxPaise / 100).toFixed(2)),
    amountInr: Number((amountPaise / 100).toFixed(2)),
    seatsGranted: plan.seatsPerUnit * quantity,
  };
}

export function getPublicPlansCatalog() {
  return BILLING_PLANS.map((plan) => {
    const sample = calculateServerOrderAmount(plan.id, 1);
    return {
      ...plan,
      sampleTaxPaise: sample.taxPaise,
      sampleTotalPaise: sample.amountPaise,
      sampleTaxInr: sample.taxInr,
      sampleTotalInr: sample.amountInr,
    };
  });
}
