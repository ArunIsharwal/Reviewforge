import { Request, Response, NextFunction } from 'express';
import { Organization } from '../models/Organization.js';
import { User } from '../models/User.js';
import { Employee } from '../models/Employee.js';
import { PaymentOrder } from '../models/PaymentOrder.js';
import { Notification } from '../models/Notification.js';

/**
 * GET /api/v1/super-admin/overview
 * Strictly restricted to the ReviewForge Platform Owner (isSuperAdmin === true).
 * Returns cross-company purchase records, buyer contact details, organizations,
 * active seat utilization, and owner revenue metrics.
 */
export async function getSuperAdminOverview(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const superAdminId = String(req.user?._id || '');

    const [orgs, orders, hrAdmins, activeEmployeeCounts, ownerNotifications] = await Promise.all([
      Organization.find({}).sort({ createdAt: -1 }).lean(),
      PaymentOrder.find({}).sort({ createdAt: -1 }).lean(),
      User.find({ role: 'hr_admin' })
        .select('name email organizationId isSuperAdmin status lastLoginAt createdAt')
        .lean(),
      Employee.aggregate([
        { $match: { isDeactivated: { $ne: true } } },
        { $group: { _id: '$organizationId', count: { $sum: 1 } } },
      ]),
      Notification.find({
        userId: superAdminId,
      })
        .sort({ createdAt: -1 })
        .limit(30)
        .lean(),
    ]);

    const empCountMap = new Map<string, number>();
    for (const row of activeEmployeeCounts) {
      empCountMap.set(String(row._id), Number(row.count || 0));
    }

    const adminByOrg = new Map<string, Array<{ name: string; email: string; status: string; lastLoginAt?: Date | null; isSuperAdmin?: boolean }>>();
    for (const admin of hrAdmins) {
      const list = adminByOrg.get(admin.organizationId) || [];
      list.push({
        name: admin.name,
        email: admin.email,
        status: admin.status,
        lastLoginAt: admin.lastLoginAt || null,
        isSuperAdmin: Boolean(admin.isSuperAdmin),
      });
      adminByOrg.set(admin.organizationId, list);
    }

    const orgById = new Map<string, typeof orgs[number]>();
    for (const org of orgs) {
      orgById.set(org.id, org);
    }

    const organizations = orgs.map((org) => {
      const orgAdmins = adminByOrg.get(org.id) || [];
      const primaryAdmin = orgAdmins.find((a) => !a.isSuperAdmin) || orgAdmins[0] || null;
      const activeEmployees = empCountMap.get(org.id) || 0;
      const seatLimit = org.subscription?.seatLimit ?? 25;
      const orgOrders = orders.filter(
        (o) => o.organizationId === org.id || o.provisionedOrganizationId === org.id
      );
      const totalPaidPaise = orgOrders
        .filter((o) => o.status === 'Successful')
        .reduce((sum, o) => sum + Number(o.amountPaise || 0), 0);

      return {
        id: org.id,
        name: org.name,
        slug: org.slug,
        industry: org.industry,
        createdAt: org.createdAt,
        planId: org.subscription?.planId || 'free_trial',
        planName: org.subscription?.planName || 'Sandbox Evaluation',
        subscriptionStatus: org.subscription?.status || 'trial',
        seatLimit,
        activeEmployees,
        seatUtilizationPct: seatLimit > 0 ? Math.min(100, Math.round((activeEmployees / seatLimit) * 100)) : 0,
        currentPeriodStart: org.subscription?.currentPeriodStart || null,
        currentPeriodEnd: org.subscription?.currentPeriodEnd || null,
        lastPaidAt: org.subscription?.lastPaidAt || null,
        primaryAdminName: primaryAdmin?.name || null,
        primaryAdminEmail: primaryAdmin?.email || null,
        adminCount: orgAdmins.length,
        orderCount: orgOrders.length,
        successfulOrderCount: orgOrders.filter((o) => o.status === 'Successful').length,
        totalPaidInr: Number((totalPaidPaise / 100).toFixed(2)),
      };
    });

    const purchases = orders.map((order) => {
      const matchedOrg =
        orgById.get(order.provisionedOrganizationId || '') || orgById.get(order.organizationId);
      const pending = (order as any).pendingOnboarding;
      const companyName =
        matchedOrg?.name ||
        pending?.companyName ||
        order.orderDetails?.companyName ||
        order.organizationId;

      return {
        id: order.id,
        organizationId: order.provisionedOrganizationId || order.organizationId,
        companyName,
        buyerName: pending?.adminName || order.userName,
        buyerEmail: order.orderDetails?.billingEmail || pending?.adminEmail || order.userEmail,
        accountEmail: pending?.adminEmail || order.userEmail,
        planId: order.planId,
        planName: order.planName,
        quantity: order.quantity,
        seatsGranted: order.orderDetails?.seatsGranted || 0,
        subtotalInr: Number((Number(order.orderDetails?.subtotalPaise ?? 0) / 100).toFixed(2)),
        taxInr: Number((Number(order.orderDetails?.taxPaise ?? 0) / 100).toFixed(2)),
        amountInr: Number((Number(order.amountPaise || 0) / 100).toFixed(2)),
        amountPaise: Number(order.amountPaise || 0),
        currency: order.currency || 'INR',
        status: order.status,
        paymentMethod: order.paymentMethod || null,
        razorpayOrderId: order.razorpayOrderId,
        razorpayPaymentId: order.razorpayPaymentId || null,
        isNewCompanyOnboarding: Boolean(order.provisionedOrganizationId || pending),
        subscriptionApplied: Boolean(order.subscriptionApplied),
        paidAt: order.paidAt || null,
        createdAt: order.createdAt,
        gstin: order.orderDetails?.gstin || null,
        failureDescription: order.failureDescription || null,
      };
    });

    const successfulOrders = purchases.filter((p) => p.status === 'Successful');
    const totalRevenuePaise = successfulOrders.reduce((sum, p) => sum + p.amountPaise, 0);
    const totalSeatsSold = successfulOrders.reduce((sum, p) => sum + p.seatsGranted, 0);
    const paidOrganizations = organizations.filter((o) => o.subscriptionStatus === 'active').length;
    const totalActiveEmployees = organizations.reduce((sum, o) => sum + o.activeEmployees, 0);

    res.status(200).json({
      success: true,
      data: {
        summary: {
          totalOrganizations: organizations.length,
          paidOrganizations,
          totalOrders: purchases.length,
          successfulOrders: successfulOrders.length,
          pendingOrders: purchases.filter((p) => p.status === 'Pending' || p.status === 'Processing').length,
          failedOrders: purchases.filter((p) => p.status === 'Failed' || p.status === 'Cancelled').length,
          refundedOrders: purchases.filter((p) => p.status === 'Refunded').length,
          totalRevenuePaise,
          totalRevenueInr: Number((totalRevenuePaise / 100).toFixed(2)),
          totalSeatsSold,
          totalActiveEmployees,
          unreadAlerts: ownerNotifications.filter((n) => !n.isRead).length,
        },
        organizations,
        purchases,
        alerts: ownerNotifications.map((n) => ({
          id: n.id,
          title: n.title,
          message: n.message,
          type: n.type,
          link: n.link || '/super-admin',
          isRead: Boolean(n.isRead),
          createdAt: n.createdAt,
        })),
      },
    });
  } catch (error) {
    next(error);
  }
}

/**
 * PATCH /api/v1/super-admin/alerts/read-all
 * Marks all owner purchase alerts as read.
 */
export async function markSuperAdminAlertsRead(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const superAdminId = String(req.user?._id || '');
    await Notification.updateMany({ userId: superAdminId, isRead: false }, { $set: { isRead: true } });
    res.status(200).json({ success: true, message: 'All purchase alerts marked as read.' });
  } catch (error) {
    next(error);
  }
}
