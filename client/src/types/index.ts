export type UserRole = 'hr_admin' | 'manager' | 'employee' | 'peer_reviewer';

export interface Organization {
  id: string;
  name: string;
  slug: string;
  industry: string;
  createdAt: string;
  updatedAt: string;
  settings: OrganizationSettings;
}

export interface User {
  id: string;
  organizationId: string;
  name: string;
  email: string;
  passwordHash: string;
  role: UserRole;
  employeeId?: string;
  isSuperAdmin?: boolean;
  status: 'active' | 'invited' | 'deactivated';
  lastLoginAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SessionUser {
  id: string;
  organizationId: string;
  organizationName?: string;
  name: string;
  email: string;
  role: UserRole;
  employeeId?: string;
  isSuperAdmin?: boolean;
}

export interface Invitation {
  id: string;
  organizationId: string;
  email: string;
  name: string;
  role: UserRole;
  token: string;
  expiresAt: string;
  status: 'pending' | 'accepted' | 'expired';
  createdAt: string;
}

export interface NotificationItem {
  id: string;
  organizationId: string;
  userId: string;
  title: string;
  message: string;
  type: 'cycle' | 'feedback' | 'approval' | 'release' | 'system';
  link?: string;
  isRead: boolean;
  createdAt: string;
}

export interface FeedbackRequest {
  id: string;
  organizationId?: string;
  reviewCycleId: string;
  targetEmployeeId: string;
  targetEmployeeName: string;
  reviewerEmployeeId: string;
  reviewerEmployeeName: string;
  requestedByEmployeeId?: string;
  requestedByName?: string;
  relationship?: 'Peer' | 'Direct Report' | 'Manager' | 'Cross-Functional';
  status: 'Pending' | 'Completed' | 'Declined';
  dueDate: string;
  message?: string;
  submittedFeedbackId?: string | null;
  createdAt?: string;
}

export interface Department {
  id: string;
  organizationId?: string;
  name: string;
  code: string;
  headEmployeeId: string;
  headName: string;
  employeeCount: number;
  averageOkrCompletion: number;
  description: string;
}

export type EmploymentStatus = 'Full-Time' | 'Part-Time' | 'Contractor';
export type ReviewStatus = 'Not Started' | 'In Progress' | 'Pending Approval' | 'Approved' | 'Released';

export interface Employee {
  id: string;
  organizationId?: string;
  employeeNumber: string;
  name: string;
  email: string;
  avatar: string;
  departmentId: string;
  departmentName: string;
  jobTitle: string;
  managerId: string | null;
  managerName: string | null;
  joinDate: string;
  employmentStatus: EmploymentStatus;
  reviewStatus: ReviewStatus;
  location: string;
  bio: string;
  skills: string[];
}

export type ReviewCycleStatus = 'Draft' | 'Active' | 'Completed';
export type ReviewType = 'Annual 360°' | 'Mid-Year Calibration' | 'Quarterly Check-in';

export interface ReviewCycle {
  id: string;
  organizationId?: string;
  title: string;
  period: string; // e.g., "FY2026"
  type: ReviewType;
  startDate: string;
  endDate: string;
  status: ReviewCycleStatus;
  eligibleEmployeesCount: number;
  completedReviewsCount: number;
  description: string;
}

export type Quarter = 'Q1' | 'Q2' | 'Q3' | 'Q4';
export type OKRStatus = 'On Track' | 'At Risk' | 'Behind' | 'Completed';

export interface KeyResult {
  id: string;
  title: string;
  targetValue: number;
  actualValue: number;
  unit: string; // '%', 'ms', 'deals', etc.
  completionPercentage: number;
  status: OKRStatus;
}

export interface OKR {
  id: string;
  organizationId?: string;
  employeeId: string;
  quarter: Quarter;
  year: number;
  objective: string;
  departmentId: string;
  keyResults: KeyResult[];
  overallProgress: number;
  status: OKRStatus;
  updatedAt: string;
}

export interface FeedbackRating {
  collaboration: number; // 1-5
  communication: number; // 1-5
  problemSolving: number; // 1-5
  technicalContribution: number; // 1-5
  leadership: number; // 1-5
}

export interface FeedbackItem {
  id: string;
  organizationId?: string;
  reviewCycleId: string;
  targetEmployeeId: string;
  targetEmployeeName: string;
  providerEmployeeId: string | null; // null if anonymous
  providerEmployeeName: string; // "Anonymous Colleague" if isAnonymous
  providerRole: string; // "Peer", "Cross-Functional Partner", "Direct Report", "Manager"
  relationship?: 'Peer' | 'Direct Report' | 'Manager' | 'Cross-Functional';
  isAnonymous: boolean;
  ratings: FeedbackRating;
  strengths: string;
  improvements: string;
  additionalComments: string;
  submittedAt: string;
  status: 'Submitted' | 'Requested' | 'Declined';
  requestId?: string;
}

export interface SelfReflection {
  id: string;
  organizationId?: string;
  employeeId: string;
  reviewCycleId: string;
  period: string;
  majorAchievements: string;
  keyProjects: string;
  challengesFaced: string;
  skillsDeveloped: string[];
  collaborationHighlights: string;
  goalsAchieved: string;
  growthAreas: string;
  futureGoals: string;
  submittedAt: string;
}

export type ManagerNoteCategory =
  | 'Achievement'
  | 'Collaboration'
  | 'Leadership'
  | 'Improvement'
  | 'Problem Solving'
  | 'Delivery';

export interface ManagerNote {
  id: string;
  organizationId?: string;
  employeeId: string;
  managerId: string;
  managerName: string;
  title: string;
  date: string;
  category: ManagerNoteCategory;
  description: string;
  relatedProject?: string;
  evidenceRef?: string;
  isPrivateToManagers: boolean; // Must always be true - hidden from employee views
}

export type EvidenceSourceType =
  | 'OKR'
  | 'PeerFeedback'
  | 'SelfReflection'
  | 'ManagerObservation'
  | 'ProjectMilestone';

export interface EvidenceReference {
  id: string;
  sourceType: EvidenceSourceType;
  sourceId: string;
  sourceTitle: string;
  sourceDate: string;
  excerpt: string;
  metrics?: string;
}

export interface ReviewSection {
  id: string;
  title: string;
  content: string;
  evidenceRefs: EvidenceReference[];
  isFlaggedForReview?: boolean;
  flagReason?: string;
}

export type ReviewApprovalStatus =
  | 'Draft'
  | 'Pending Approval'
  | 'Changes Requested'
  | 'Approved'
  | 'Released';

export interface ReviewWorkflowEvent {
  action: 'Created' | 'Submitted' | 'ChangesRequested' | 'Approved' | 'Released';
  actorId: string;
  actorName: string;
  actorRole: string;
  timestamp: string;
  notes?: string;
}

export interface PerformanceReview {
  id: string;
  organizationId?: string;
  employeeId: string;
  employeeName: string;
  jobTitle: string;
  departmentName: string;
  reviewCycleId: string;
  reviewCycleTitle: string;
  status: ReviewApprovalStatus;
  overallRating: number; // 1.0 - 5.0
  evidenceCoverageScore: number; // percentage (e.g. 92%)
  synthesisEngine: string; // "Demo synthesis — local mock engine"
  generatedAt: string;
  lastUpdatedAt: string;
  sections: {
    overallSummary: ReviewSection;
    majorAchievements: ReviewSection;
    keyStrengths: ReviewSection;
    collaborationAndCommunication: ReviewSection;
    okrAchievementSummary: ReviewSection;
    areasForDevelopment: ReviewSection;
    futureGoals: ReviewSection;
    managerRecommendations: ReviewSection;
  };
  managerFeedbackNotes?: string;
  approverName?: string;
  approvedAt?: string;
  releasedAt?: string;
  workflowHistory?: ReviewWorkflowEvent[];
}

export interface AuditLogItem {
  id: string;
  organizationId?: string;
  timestamp: string;
  actorName: string;
  actorRole: UserRole;
  action: string;
  target: string;
  details: string;
}

export interface OrganizationSettings {
  name: string;
  industry: string;
  ratingScale: '1-5 Numeric' | '1-4 Descriptive' | 'Letter Scale';
  defaultCyclePeriod: string;
  anonymityPolicy: 'Strict Anonymity' | 'Optional Anonymity' | 'Transparent';
  allowEmployeeDirectRelease: boolean;
  requireDualManagerSignoff: boolean;
  notificationPreferences: {
    emailOnCycleStart: boolean;
    emailOnFeedbackRequest: boolean;
    emailOnReviewReady: boolean;
    slackDigestWeekly: boolean;
  };
}

export type PaymentStatus =
  | 'Pending'
  | 'Processing'
  | 'Successful'
  | 'Failed'
  | 'Cancelled'
  | 'Refunded';

export type PaymentMethodType =
  | 'upi'
  | 'card'
  | 'netbanking'
  | 'wallet'
  | 'emi'
  | 'other'
  | null;

export interface BillingPlan {
  id: 'starter_cycle' | 'growth_annual' | 'enterprise_annual' | 'seat_pack_10';
  name: string;
  tagline: string;
  category: 'subscription' | 'addon';
  billingCycle: 'annual' | 'one_time';
  unitPricePaise: number;
  unitPriceInr: number;
  taxRatePercent: number;
  currency: 'INR';
  seatsPerUnit: number;
  minQuantity: number;
  maxQuantity: number;
  durationDays: number;
  recommended?: boolean;
  badge?: string;
  features: string[];
  sampleTaxPaise?: number;
  sampleTotalPaise?: number;
  sampleTaxInr?: number;
  sampleTotalInr?: number;
}

export interface OrganizationSubscription {
  planId: string;
  planName: string;
  status: 'trial' | 'active' | 'past_due' | 'cancelled';
  seatLimit: number;
  currentPeriodStart?: string | null;
  currentPeriodEnd?: string | null;
  lastPaymentOrderId?: string | null;
  lastPaidAt?: string | null;
}

export interface PaymentGatewayStatus {
  provider: 'razorpay';
  configured: boolean;
  webhookConfigured: boolean;
  mode: 'test' | 'live' | 'unconfigured';
  currency: string;
  supportedMethods: string[];
  message: string;
}

export interface PaymentStatusHistoryEntry {
  status: PaymentStatus;
  source: 'client_checkout' | 'server_verify' | 'webhook' | 'admin_refund' | 'gateway_sync';
  actorId?: string;
  reason?: string;
  timestamp: string;
}

export interface PaymentOrder {
  id: string;
  organizationId: string;
  userId: string;
  userName: string;
  userEmail: string;
  planId: string;
  planName: string;
  planCategory: 'subscription' | 'addon';
  quantity: number;
  amountPaise: number;
  amount: number;
  subtotalPaise: number;
  taxPaise: number;
  taxRatePercent: number;
  currency: string;
  receipt: string;
  gateway: 'razorpay';
  razorpayOrderId: string;
  razorpayPaymentId?: string | null;
  gatewayTransactionId?: string | null;
  paymentMethod: PaymentMethodType;
  paymentMethodDetails?: {
    bank?: string | null;
    wallet?: string | null;
    vpaMasked?: string | null;
    cardNetwork?: string | null;
    cardLast4?: string | null;
    cardType?: string | null;
  };
  status: PaymentStatus;
  signatureVerified: boolean;
  gatewayVerified: boolean;
  subscriptionApplied: boolean;
  verifiedAt?: string | null;
  paidAt?: string | null;
  failedAt?: string | null;
  cancelledAt?: string | null;
  refundedAt?: string | null;
  refundId?: string | null;
  refundAmountPaise?: number | null;
  refundReason?: string | null;
  failureCode?: string | null;
  failureDescription?: string | null;
  cancellationReason?: string | null;
  transactionTimestamp: string;
  orderDetails: {
    planName: string;
    planCategory: 'subscription' | 'addon';
    billingCycle: 'annual' | 'one_time';
    quantity: number;
    unitPricePaise: number;
    subtotalPaise: number;
    taxRatePercent: number;
    taxPaise: number;
    seatsGranted: number;
    durationDays: number;
    features: string[];
    companyName?: string;
    billingEmail?: string;
    gstin?: string;
    billingAddress?: string;
  };
  statusHistory: PaymentStatusHistoryEntry[];
  createdAt: string;
  updatedAt: string;
}

export interface CheckoutInitPayload {
  order: PaymentOrder;
  checkout: {
    keyId: string;
    razorpayOrderId: string;
    amount: number;
    currency: string;
    name: string;
    description: string;
    prefill: {
      name: string;
      email: string;
    };
    notes?: Record<string, string>;
  };
}

