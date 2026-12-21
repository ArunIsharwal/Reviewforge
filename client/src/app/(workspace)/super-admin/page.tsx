'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Crown,
  Building2,
  IndianRupee,
  ShoppingBag,
  Users,
  Bell,
  CheckCheck,
  RefreshCw,
  Download,
  ShieldAlert,
  Search,
  Mail,
  CheckCircle2,
  Clock,
  XCircle,
  RotateCcw,
  Server,
  Database,
  ShieldCheck,
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { apiClient, ApiError } from '@/lib/api-client';
import { useStore } from '@/lib/storage/use-store';

interface SuperAdminSummary {
  totalOrganizations: number;
  paidOrganizations: number;
  totalOrders: number;
  successfulOrders: number;
  pendingOrders: number;
  failedOrders: number;
  refundedOrders: number;
  totalRevenuePaise: number;
  totalRevenueInr: number;
  totalSeatsSold: number;
  totalActiveEmployees: number;
  unreadAlerts: number;
}

interface SuperAdminOrg {
  id: string;
  name: string;
  slug: string;
  industry: string;
  createdAt: string;
  planId: string;
  planName: string;
  subscriptionStatus: string;
  seatLimit: number;
  activeEmployees: number;
  seatUtilizationPct: number;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  lastPaidAt: string | null;
  primaryAdminName: string | null;
  primaryAdminEmail: string | null;
  adminCount: number;
  orderCount: number;
  successfulOrderCount: number;
  totalPaidInr: number;
}

interface SuperAdminPurchase {
  id: string;
  organizationId: string;
  companyName: string;
  buyerName: string;
  buyerEmail: string;
  accountEmail: string;
  planId: string;
  planName: string;
  quantity: number;
  seatsGranted: number;
  subtotalInr: number;
  taxInr: number;
  amountInr: number;
  currency: string;
  status: string;
  paymentMethod: string | null;
  razorpayOrderId: string;
  razorpayPaymentId: string | null;
  isNewCompanyOnboarding: boolean;
  subscriptionApplied: boolean;
  paidAt: string | null;
  createdAt: string;
  gstin: string | null;
  failureDescription: string | null;
}

interface SuperAdminAlert {
  id: string;
  title: string;
  message: string;
  type: string;
  link: string;
  isRead: boolean;
  createdAt: string;
}

interface SuperAdminOverviewData {
  summary: SuperAdminSummary;
  organizations: SuperAdminOrg[];
  purchases: SuperAdminPurchase[];
  alerts: SuperAdminAlert[];
}

function formatInr(amount: number) {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 2,
  }).format(amount || 0);
}

function formatDate(iso: string | null) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function statusBadgeVariant(status: string): 'lime' | 'amber' | 'rose' | 'outline' {
  if (status === 'Successful' || status === 'active') return 'lime';
  if (status === 'Pending' || status === 'Processing' || status === 'trial') return 'amber';
  if (status === 'Failed' || status === 'Cancelled' || status === 'past_due') return 'rose';
  return 'outline';
}

function csvCell(value: unknown): string {
  const s = String(value ?? '');
  return `"${s.replace(/"/g, '""')}"`;
}

interface SystemStatusData {
  timestamp: string;
  environment: string;
  nodeVersion: string;
  platform: string;
  uptimeSeconds: number;
  memory: { rssMb: number; heapUsedMb: number; heapTotalMb: number };
  database: { connected: boolean; status: string; dbName?: string; collectionsCount?: number; latencyMs: number };
  ai: { enabled: boolean; configured: boolean; model: string };
  payments: { provider: string; configured: boolean; webhookConfigured: boolean; mode: string; currency: string; message: string };
  email: { configured: boolean; provider: string; fromAddress: string; message: string };
  sslNote: string;
}

export default function SuperAdminPage() {
  const { authUser, showToast } = useStore();
  const [data, setData] = useState<SuperAdminOverviewData | null>(null);
  const [systemStatus, setSystemStatus] = useState<SystemStatusData | null>(null);
  const [downloadingBackup, setDownloadingBackup] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);

  const [activeTab, setActiveTab] = useState<'purchases' | 'organizations' | 'alerts' | 'system'>('purchases');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');

  const fetchOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    setForbidden(false);
    try {
      const [res, sysRes] = await Promise.all([
        apiClient.getSuperAdminOverview<SuperAdminOverviewData>(),
        apiClient.getSuperAdminSystemStatus<SystemStatusData>().catch(() => null),
      ]);
      if (!res.success || !res.data) {
        throw new Error(res.error || 'Could not load Platform Owner overview.');
      }
      setData(res.data);
      if (sysRes && sysRes.success && sysRes.data) {
        setSystemStatus(sysRes.data);
      }
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        setForbidden(true);
        setError(err.message);
      } else {
        setError(err instanceof Error ? err.message : 'Failed loading platform owner data.');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchOverview();
  }, [fetchOverview]);

  const handleMarkAlertsRead = async () => {
    try {
      await apiClient.markSuperAdminAlertsRead();
      showToast('All purchase alerts marked as read', 'success');
      void fetchOverview();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not update alerts', 'error');
    }
  };

  const handleDownloadBackup = async () => {
    setDownloadingBackup(true);
    try {
      const token = apiClient.getAccessToken();
      const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000/api/v1';
      const resp = await fetch(`${base}/super-admin/backup`, {
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
      if (!resp.ok) {
        throw new Error(`Backup export failed (HTTP ${resp.status})`);
      }
      const checksum = resp.headers.get('X-Backup-SHA256');
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `reviewforge-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast(
        checksum
          ? `Backup downloaded (SHA-256: ${checksum.slice(0, 12)}...)`
          : 'Sanitized database backup downloaded',
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not download database backup', 'error');
    } finally {
      setDownloadingBackup(false);
    }
  };

  const filteredPurchases = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    return data.purchases.filter((p) => {
      const matchesStatus = statusFilter === 'all' || p.status === statusFilter;
      const matchesSearch =
        !q ||
        p.companyName.toLowerCase().includes(q) ||
        p.buyerName.toLowerCase().includes(q) ||
        p.buyerEmail.toLowerCase().includes(q) ||
        p.planName.toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q) ||
        (p.razorpayPaymentId || '').toLowerCase().includes(q);
      return matchesStatus && matchesSearch;
    });
  }, [data, search, statusFilter]);

  const filteredOrgs = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    return data.organizations.filter((o) => {
      const matchesSearch =
        !q ||
        o.name.toLowerCase().includes(q) ||
        o.id.toLowerCase().includes(q) ||
        o.planName.toLowerCase().includes(q) ||
        (o.primaryAdminEmail || '').toLowerCase().includes(q) ||
        (o.primaryAdminName || '').toLowerCase().includes(q);
      return matchesSearch;
    });
  }, [data, search]);

  const exportPurchasesCsv = () => {
    if (!filteredPurchases.length) return;
    const headers = [
      'Order ID',
      'Company Name',
      'Buyer Name',
      'Buyer Email',
      'Account Email',
      'Plan Name',
      'Seats Granted',
      'Subtotal (INR)',
      'GST (INR)',
      'Total Amount (INR)',
      'Status',
      'Payment Method',
      'Razorpay Order ID',
      'Razorpay Payment ID',
      'Paid At',
      'Created At',
    ];
    const rows = filteredPurchases.map((p) =>
      [
        p.id,
        p.companyName,
        p.buyerName,
        p.buyerEmail,
        p.accountEmail,
        p.planName,
        p.seatsGranted,
        p.subtotalInr,
        p.taxInr,
        p.amountInr,
        p.status,
        p.paymentMethod || '',
        p.razorpayOrderId,
        p.razorpayPaymentId || '',
        p.paidAt || '',
        p.createdAt,
      ]
        .map(csvCell)
        .join(',')
    );
    const csv = [headers.map(csvCell).join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `reviewforge-purchases-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  if (forbidden || (authUser && !authUser.isSuperAdmin && !loading && !data)) {
    return (
      <div className="max-w-xl mx-auto py-16">
        <Card className="border-red-200 bg-red-50/40">
          <CardContent className="p-8 text-center space-y-3">
            <div className="w-12 h-12 rounded-2xl bg-red-100 text-red-700 flex items-center justify-center mx-auto">
              <ShieldAlert className="w-6 h-6" />
            </div>
            <h1 className="text-xl font-bold text-[#17251F]">Platform Owner Access Only</h1>
            <p className="text-xs text-[#747D75]">
              This console shows cross-company purchases and customer organizations and is strictly restricted to the ReviewForge Super Admin account.
            </p>
            <div className="pt-2">
              <Link href="/dashboard">
                <Button variant="primary" size="sm">Return to Dashboard</Button>
              </Link>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  const summary = data?.summary;

  return (
    <div className="space-y-6 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-2 border-b border-[#E6E8E1]">
        <div>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#17251F] text-[#C8ED78] text-[10px] font-bold uppercase tracking-wider">
              <Crown className="w-3 h-3" /> Super Admin
            </span>
            <span className="text-[11px] text-[#747D75] font-medium">
              Owner Account: {authUser?.email || 'Authenticated Owner'}
            </span>
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-[#17251F] mt-1">
            Platform Owner Console
          </h1>
          <p className="text-xs text-[#747D75] mt-0.5">
            Track every company purchasing ReviewForge, buyer emails, active seat limits, and payment statuses in real time.
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <Button
            variant="secondary"
            size="sm"
            leftIcon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
            onClick={() => void fetchOverview()}
          >
            Refresh
          </Button>
          <Button
            variant="primary"
            size="sm"
            leftIcon={<Download className="w-3.5 h-3.5" />}
            onClick={exportPurchasesCsv}
            disabled={!filteredPurchases.length}
          >
            Export Purchases CSV
          </Button>
        </div>
      </div>

      {error && !forbidden && (
        <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-800">
          {error}
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="border-[#E6E8E1] bg-white">
          <CardContent className="p-4 flex items-start justify-between">
            <div>
              <div className="text-[11px] font-semibold text-[#747D75] uppercase tracking-wider">
                Total Revenue (Paid)
              </div>
              <div className="text-2xl font-extrabold text-[#17251F] mt-1">
                {loading ? '—' : formatInr(summary?.totalRevenueInr || 0)}
              </div>
              <div className="text-[11px] text-[#2C5E1A] font-medium mt-1">
                {summary?.successfulOrders || 0} verified purchase(s)
              </div>
            </div>
            <div className="w-9 h-9 rounded-xl bg-[#EEF9D1] text-[#17251F] flex items-center justify-center">
              <IndianRupee className="w-4 h-4" />
            </div>
          </CardContent>
        </Card>

        <Card className="border-[#E6E8E1] bg-white">
          <CardContent className="p-4 flex items-start justify-between">
            <div>
              <div className="text-[11px] font-semibold text-[#747D75] uppercase tracking-wider">
                Customer Organizations
              </div>
              <div className="text-2xl font-extrabold text-[#17251F] mt-1">
                {loading ? '—' : summary?.totalOrganizations ?? 0}
              </div>
              <div className="text-[11px] text-[#747D75] mt-1">
                {summary?.paidOrganizations || 0} active paid subscription(s)
              </div>
            </div>
            <div className="w-9 h-9 rounded-xl bg-[#F0F2EB] text-[#17251F] flex items-center justify-center">
              <Building2 className="w-4 h-4" />
            </div>
          </CardContent>
        </Card>

        <Card className="border-[#E6E8E1] bg-white">
          <CardContent className="p-4 flex items-start justify-between">
            <div>
              <div className="text-[11px] font-semibold text-[#747D75] uppercase tracking-wider">
                Orders Breakdown
              </div>
              <div className="text-2xl font-extrabold text-[#17251F] mt-1">
                {loading ? '—' : summary?.totalOrders ?? 0}
              </div>
              <div className="text-[11px] text-[#747D75] mt-1">
                {summary?.pendingOrders || 0} pending • {summary?.failedOrders || 0} failed • {summary?.refundedOrders || 0} refunded
              </div>
            </div>
            <div className="w-9 h-9 rounded-xl bg-[#F0F2EB] text-[#17251F] flex items-center justify-center">
              <ShoppingBag className="w-4 h-4" />
            </div>
          </CardContent>
        </Card>

        <Card className="border-[#E6E8E1] bg-white">
          <CardContent className="p-4 flex items-start justify-between">
            <div>
              <div className="text-[11px] font-semibold text-[#747D75] uppercase tracking-wider">
                Active Members / Seats
              </div>
              <div className="text-2xl font-extrabold text-[#17251F] mt-1">
                {loading ? '—' : `${summary?.totalActiveEmployees ?? 0}`}
              </div>
              <div className="text-[11px] text-[#747D75] mt-1">
                {summary?.totalSeatsSold || 0} total seats sold via plans
              </div>
            </div>
            <div className="w-9 h-9 rounded-xl bg-[#F0F2EB] text-[#17251F] flex items-center justify-center">
              <Users className="w-4 h-4" />
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Tabs + Search Bar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 bg-white border border-[#E6E8E1] rounded-xl p-3">
        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={() => setActiveTab('purchases')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
              activeTab === 'purchases'
                ? 'bg-[#17251F] text-white'
                : 'text-[#747D75] hover:bg-[#F7F7F2] hover:text-[#17251F]'
            }`}
          >
            All Purchases ({data?.purchases.length || 0})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('organizations')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
              activeTab === 'organizations'
                ? 'bg-[#17251F] text-white'
                : 'text-[#747D75] hover:bg-[#F7F7F2] hover:text-[#17251F]'
            }`}
          >
            Organizations ({data?.organizations.length || 0})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('alerts')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors inline-flex items-center gap-1.5 ${
              activeTab === 'alerts'
                ? 'bg-[#17251F] text-white'
                : 'text-[#747D75] hover:bg-[#F7F7F2] hover:text-[#17251F]'
            }`}
          >
            <Bell className="w-3.5 h-3.5" />
            Purchase Alerts
            {(summary?.unreadAlerts || 0) > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-[#C8ED78] text-[#17251F] text-[10px] font-bold">
                {summary?.unreadAlerts}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('system')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors inline-flex items-center gap-1.5 ${
              activeTab === 'system'
                ? 'bg-[#17251F] text-white'
                : 'text-[#747D75] hover:bg-[#F7F7F2] hover:text-[#17251F]'
            }`}
          >
            <Server className="w-3.5 h-3.5" />
            System &amp; Backup
          </button>
        </div>

        {activeTab !== 'alerts' && activeTab !== 'system' && (
          <div className="flex items-center gap-2 flex-wrap">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#747D75] absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search company, buyer email, plan..."
                className="pl-8 pr-3 py-1.5 text-xs bg-[#FAFBF8] border border-[#E6E8E1] rounded-lg focus:outline-none focus:ring-1 focus:ring-[#17251F] w-64"
              />
            </div>

            {activeTab === 'purchases' && (
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="px-2.5 py-1.5 text-xs bg-[#FAFBF8] border border-[#E6E8E1] rounded-lg focus:outline-none focus:ring-1 focus:ring-[#17251F]"
              >
                <option value="all">All Statuses</option>
                <option value="Successful">Successful</option>
                <option value="Pending">Pending</option>
                <option value="Processing">Processing</option>
                <option value="Failed">Failed</option>
                <option value="Cancelled">Cancelled</option>
                <option value="Refunded">Refunded</option>
              </select>
            )}
          </div>
        )}
      </div>

      {/* Purchases Table */}
      {activeTab === 'purchases' && (
        <Card className="border-[#E6E8E1] bg-white overflow-hidden">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-bold text-[#17251F]">
              Customer Purchases &amp; Buyer Contact Directory
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-[#FAFBF8] border-y border-[#E6E8E1] text-[10px] uppercase tracking-wider text-[#747D75]">
                  <tr>
                    <th className="px-4 py-3 font-bold">Company / Order</th>
                    <th className="px-4 py-3 font-bold">Buyer &amp; Email</th>
                    <th className="px-4 py-3 font-bold">Plan &amp; Seats</th>
                    <th className="px-4 py-3 font-bold">Amount (incl. GST)</th>
                    <th className="px-4 py-3 font-bold">Status</th>
                    <th className="px-4 py-3 font-bold">Gateway Ref &amp; Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E6E8E1]">
                  {loading && (
                    <tr>
                      <td colSpan={6} className="px-4 py-10 text-center text-[#747D75]">
                        Loading platform purchases...
                      </td>
                    </tr>
                  )}
                  {!loading && filteredPurchases.length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-4 py-10 text-center text-[#747D75]">
                        No purchase records matched your current filters.
                      </td>
                    </tr>
                  )}
                  {!loading &&
                    filteredPurchases.map((p) => (
                      <tr key={p.id} className="hover:bg-[#FAFBF8]/60 transition-colors">
                        <td className="px-4 py-3 align-top">
                          <div className="font-bold text-[#17251F]">{p.companyName}</div>
                          <div className="text-[10px] text-[#747D75] font-mono mt-0.5">{p.id}</div>
                          {p.isNewCompanyOnboarding && (
                            <span className="inline-block mt-1 px-1.5 py-0.5 rounded bg-[#EEF9D1] text-[#2C5E1A] text-[9px] font-bold uppercase">
                              New Company
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 align-top">
                          <div className="font-semibold text-[#17251F]">{p.buyerName}</div>
                          <a
                            href={`mailto:${p.buyerEmail}`}
                            className="inline-flex items-center gap-1 text-[11px] text-[#5876D8] hover:underline mt-0.5"
                          >
                            <Mail className="w-3 h-3" />
                            {p.buyerEmail}
                          </a>
                          {p.gstin && (
                            <div className="text-[10px] text-[#747D75] font-mono mt-0.5">
                              GSTIN: {p.gstin}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 align-top">
                          <div className="font-semibold text-[#17251F]">{p.planName}</div>
                          <div className="text-[11px] text-[#747D75] mt-0.5">
                            +{p.seatsGranted} seats • Qty {p.quantity}
                          </div>
                        </td>
                        <td className="px-4 py-3 align-top">
                          <div className="font-bold text-[#17251F]">{formatInr(p.amountInr)}</div>
                          <div className="text-[10px] text-[#747D75]">
                            GST: {formatInr(p.taxInr)}
                          </div>
                          {p.paymentMethod && (
                            <div className="text-[10px] text-[#747D75] uppercase mt-0.5">
                              {p.paymentMethod}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 align-top">
                          <Badge variant={statusBadgeVariant(p.status)} className="inline-flex items-center gap-1">
                            {p.status === 'Successful' && <CheckCircle2 className="w-3 h-3" />}
                            {(p.status === 'Pending' || p.status === 'Processing') && <Clock className="w-3 h-3" />}
                            {(p.status === 'Failed' || p.status === 'Cancelled') && <XCircle className="w-3 h-3" />}
                            {p.status === 'Refunded' && <RotateCcw className="w-3 h-3" />}
                            {p.status}
                          </Badge>
                          {p.failureDescription && (
                            <div className="text-[10px] text-red-700 mt-1 max-w-[180px]">
                              {p.failureDescription}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 align-top">
                          <div className="text-[11px] text-[#17251F]">{formatDate(p.paidAt || p.createdAt)}</div>
                          <div className="text-[10px] text-[#747D75] font-mono mt-0.5">
                            {p.razorpayPaymentId || p.razorpayOrderId}
                          </div>
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Organizations Table */}
      {activeTab === 'organizations' && (
        <Card className="border-[#E6E8E1] bg-white overflow-hidden">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-bold text-[#17251F]">
              Isolated Customer Workspaces &amp; Seat Limits
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-[#FAFBF8] border-y border-[#E6E8E1] text-[10px] uppercase tracking-wider text-[#747D75]">
                  <tr>
                    <th className="px-4 py-3 font-bold">Organization</th>
                    <th className="px-4 py-3 font-bold">Primary HR Admin Email</th>
                    <th className="px-4 py-3 font-bold">Plan &amp; Status</th>
                    <th className="px-4 py-3 font-bold">Seat Limit Usage</th>
                    <th className="px-4 py-3 font-bold">Total Paid</th>
                    <th className="px-4 py-3 font-bold">Valid Until</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E6E8E1]">
                  {loading && (
                    <tr>
                      <td colSpan={6} className="px-4 py-10 text-center text-[#747D75]">
                        Loading organizations...
                      </td>
                    </tr>
                  )}
                  {!loading && filteredOrgs.length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-4 py-10 text-center text-[#747D75]">
                        No organizations matched your search.
                      </td>
                    </tr>
                  )}
                  {!loading &&
                    filteredOrgs.map((org) => (
                      <tr key={org.id} className="hover:bg-[#FAFBF8]/60 transition-colors">
                        <td className="px-4 py-3 align-top">
                          <div className="font-bold text-[#17251F]">{org.name}</div>
                          <div className="text-[10px] text-[#747D75]">{org.industry}</div>
                          <div className="text-[10px] text-[#747D75] font-mono mt-0.5">{org.id}</div>
                        </td>
                        <td className="px-4 py-3 align-top">
                          <div className="font-semibold text-[#17251F]">{org.primaryAdminName || '—'}</div>
                          {org.primaryAdminEmail ? (
                            <a
                              href={`mailto:${org.primaryAdminEmail}`}
                              className="inline-flex items-center gap-1 text-[11px] text-[#5876D8] hover:underline mt-0.5"
                            >
                              <Mail className="w-3 h-3" />
                              {org.primaryAdminEmail}
                            </a>
                          ) : (
                            <div className="text-[11px] text-[#747D75]">—</div>
                          )}
                        </td>
                        <td className="px-4 py-3 align-top">
                          <div className="font-semibold text-[#17251F]">{org.planName}</div>
                          <Badge variant={statusBadgeVariant(org.subscriptionStatus)} className="mt-1 capitalize">
                            {org.subscriptionStatus}
                          </Badge>
                        </td>
                        <td className="px-4 py-3 align-top min-w-[160px]">
                          <div className="flex items-center justify-between text-[11px] font-semibold text-[#17251F]">
                            <span>
                              {org.activeEmployees} / {org.seatLimit} seats
                            </span>
                            <span className="text-[#747D75]">{org.seatUtilizationPct}%</span>
                          </div>
                          <div className="w-full h-2 rounded-full bg-[#EFEFEA] mt-1 overflow-hidden">
                            <div
                              className={`h-full rounded-full ${
                                org.seatUtilizationPct >= 100
                                  ? 'bg-red-600'
                                  : org.seatUtilizationPct >= 80
                                  ? 'bg-amber-500'
                                  : 'bg-[#17251F]'
                              }`}
                              style={{ width: `${Math.min(100, org.seatUtilizationPct)}%` }}
                            />
                          </div>
                        </td>
                        <td className="px-4 py-3 align-top">
                          <div className="font-bold text-[#17251F]">{formatInr(org.totalPaidInr)}</div>
                          <div className="text-[10px] text-[#747D75]">
                            {org.successfulOrderCount} paid / {org.orderCount} total
                          </div>
                        </td>
                        <td className="px-4 py-3 align-top text-[11px] text-[#747D75]">
                          {formatDate(org.currentPeriodEnd)}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Owner Purchase Alerts Tab */}
      {activeTab === 'alerts' && (
        <Card className="border-[#E6E8E1] bg-white">
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-bold text-[#17251F]">
              Owner Purchase Notifications
            </CardTitle>
            {(summary?.unreadAlerts || 0) > 0 && (
              <Button
                variant="secondary"
                size="sm"
                leftIcon={<CheckCheck className="w-3.5 h-3.5" />}
                onClick={() => void handleMarkAlertsRead()}
              >
                Mark all read
              </Button>
            )}
          </CardHeader>
          <CardContent className="space-y-2.5">
            {!loading && (!data?.alerts || data.alerts.length === 0) && (
              <div className="py-10 text-center text-xs text-[#747D75]">
                No purchase alerts yet. Whenever a new company buys a plan or adds seats, an alert appears here automatically with the buyer&apos;s name, email, and payment reference.
              </div>
            )}
            {data?.alerts.map((alert) => (
              <div
                key={alert.id}
                className={`p-3.5 rounded-xl border text-xs ${
                  alert.isRead
                    ? 'border-[#E6E8E1] bg-[#FAFBF8]'
                    : 'border-[#D6EFA0] bg-[#EEF9D1]/60'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="font-bold text-[#17251F]">{alert.title}</div>
                  <span className="text-[10px] text-[#747D75] shrink-0">
                    {formatDate(alert.createdAt)}
                  </span>
                </div>
                <p className="text-[11px] text-[#202820] mt-1">{alert.message}</p>
              </div>
            ))}
          </CardContent>
        </Card>
      )}
      {/* System Monitoring & Database Backup Tab */}
      {activeTab === 'system' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <Card className="border-[#E6E8E1] bg-white">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-bold text-[#17251F] inline-flex items-center gap-2">
                <Server className="w-4 h-4" /> Server Monitoring &amp; Integrations
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              {!systemStatus ? (
                <p className="text-[#747D75]">Loading live server telemetry...</p>
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#E6E8E1]">
                      <div className="text-[10px] uppercase text-[#747D75] font-bold">Environment / Node</div>
                      <div className="font-bold text-[#17251F] mt-0.5 capitalize">
                        {systemStatus.environment} • {systemStatus.nodeVersion}
                      </div>
                    </div>
                    <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#E6E8E1]">
                      <div className="text-[10px] uppercase text-[#747D75] font-bold">Uptime / Memory</div>
                      <div className="font-bold text-[#17251F] mt-0.5">
                        {Math.floor(systemStatus.uptimeSeconds / 60)}m • {systemStatus.memory.rssMb} MB RSS
                      </div>
                    </div>
                    <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#E6E8E1]">
                      <div className="text-[10px] uppercase text-[#747D75] font-bold">MongoDB Atlas</div>
                      <div className="font-bold text-[#17251F] mt-0.5">
                        {systemStatus.database.connected ? 'Connected' : 'Error'} • {systemStatus.database.latencyMs}ms
                      </div>
                      <div className="text-[10px] text-[#747D75]">
                        {systemStatus.database.collectionsCount ?? 0} collections
                      </div>
                    </div>
                    <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#E6E8E1]">
                      <div className="text-[10px] uppercase text-[#747D75] font-bold">Razorpay Gateway</div>
                      <div className="font-bold text-[#17251F] mt-0.5 uppercase">
                        {systemStatus.payments.configured ? `${systemStatus.payments.mode} mode` : 'Not configured'}
                      </div>
                      <div className="text-[10px] text-[#747D75]">
                        Webhook: {systemStatus.payments.webhookConfigured ? 'Secret Ready' : 'Missing'}
                      </div>
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-[#FAFBF8] border border-[#E6E8E1] space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-[#17251F]">Google Gemini AI</span>
                      <Badge variant={systemStatus.ai.configured ? 'lime' : 'amber'}>
                        {systemStatus.ai.configured ? systemStatus.ai.model : 'Awaiting Key'}
                      </Badge>
                    </div>
                    <div className="flex items-center justify-between pt-1">
                      <span className="font-bold text-[#17251F]">Email / OTP Provider</span>
                      <Badge variant={systemStatus.email.configured ? 'lime' : 'amber'}>
                        {systemStatus.email.configured ? systemStatus.email.provider : 'Setup RESEND_API_KEY'}
                      </Badge>
                    </div>
                    <p className="text-[10px] text-[#747D75] pt-1">{systemStatus.email.message}</p>
                  </div>
                  <div className="p-3 rounded-xl bg-[#EEF9D1]/50 border border-[#D6EFA0] flex items-start gap-2 text-[11px] text-[#2C5E1A]">
                    <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{systemStatus.sslNote}</span>
                  </div>
                </>
              )}
            </CardContent>
          </Card>

          <Card className="border-[#E6E8E1] bg-white">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-bold text-[#17251F] inline-flex items-center gap-2">
                <Database className="w-4 h-4" /> Database Backup &amp; Recovery
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4 text-xs">
              <p className="text-[#747D75] leading-relaxed">
                Download an instant sanitized JSON snapshot of all MongoDB collections (password hashes, refresh tokens, and reset tokens are excluded). Each export includes a SHA-256 checksum header for integrity verification.
              </p>
              <Button
                variant="primary"
                size="sm"
                leftIcon={<Download className="w-3.5 h-3.5" />}
                onClick={() => void handleDownloadBackup()}
                disabled={downloadingBackup}
              >
                {downloadingBackup ? 'Exporting Snapshot...' : 'Download Database Backup (JSON)'}
              </Button>
              <div className="p-3.5 rounded-xl bg-[#FAFBF8] border border-[#E6E8E1] space-y-1.5 text-[11px]">
                <div className="font-bold text-[#17251F]">CLI Full Backup &amp; Recovery Scripts</div>
                <code className="block bg-white border border-[#E6E8E1] rounded px-2 py-1 font-mono text-[10px]">
                  npm run db:backup --prefix server
                </code>
                <code className="block bg-white border border-[#E6E8E1] rounded px-2 py-1 font-mono text-[10px]">
                  npm run db:restore --prefix server -- &lt;backup.json&gt; --dry-run
                </code>
                <p className="text-[10px] text-[#747D75]">
                  Full CLI backups save to gitignored <code>server/backups/</code> with a <code>.sha256</code> verification file.
                </p>
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
