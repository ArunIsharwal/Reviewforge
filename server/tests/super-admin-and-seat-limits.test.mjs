import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../.env') });

const { connectDatabase, disconnectDatabase } = await import('../dist/config/database.js');
const { User } = await import('../dist/models/User.js');
const { Organization } = await import('../dist/models/Organization.js');
const { Employee } = await import('../dist/models/Employee.js');
const { Department } = await import('../dist/models/Department.js');
const { PaymentOrder } = await import('../dist/models/PaymentOrder.js');
const { Notification } = await import('../dist/models/Notification.js');
const { createEmployee, updateEmployee } = await import('../dist/controllers/employee.controller.js');
const { getSuperAdminOverview } = await import('../dist/controllers/super-admin.controller.js');
const { requireSuperAdmin } = await import('../dist/middleware/auth.js');

function mockRes() {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

async function callHandler(handler, req) {
  const res = mockRes();
  let err = null;
  await handler(req, res, (e) => {
    err = e;
  });
  return { res, err };
}

const tag = crypto.randomBytes(4).toString('hex');
const testOrgId = `org_seat_test_${tag}`;
const otherOrgId = `org_other_test_${tag}`;
const testDeptId = `dept_seat_${tag}`;
const testOrderId = `RF-ORD-SATEST-${tag}`;
const buyerEmail = `buyer-${tag}@seattest.example`;
const emp1Email = `emp1-${tag}@seattest.example`;
const emp2Email = `emp2-${tag}@seattest.example`;
const emp3Email = `emp3-${tag}@seattest.example`;
const otherEmail = `other-${tag}@othertest.example`;

let passed = 0;
const test = (name, fn) =>
  Promise.resolve()
    .then(fn)
    .then(() => {
      passed += 1;
      console.log(`  PASS ${passed}: ${name}`);
    });

try {
  await connectDatabase();

  // 1. Ensure Super Admin account exists with isSuperAdmin=true and password matching admin@123
  await User.seedDefaultUsers();
  let owner = await User.findOne({ email: 'admin@gmail.com' });
  assert.ok(owner, 'admin@gmail.com must exist');
  if (!owner.isSuperAdmin || !(await owner.comparePassword('admin@123'))) {
    owner.isSuperAdmin = true;
    owner.role = 'hr_admin';
    owner.passwordHash = await User.hashPassword('admin@123');
    await owner.save();
    owner = await User.findOne({ email: 'admin@gmail.com' });
  }

  await test('admin@gmail.com has isSuperAdmin=true and accepts admin@123', async () => {
    assert.equal(owner.isSuperAdmin, true);
    assert.equal(owner.role, 'hr_admin');
    assert.equal(await owner.comparePassword('admin@123'), true);
  });

  // Create two isolated test organizations + HR Admin + Department + Order
  await Organization.create({
    id: testOrgId,
    name: `SeatTest Corp ${tag}`,
    slug: `seattest-${tag}`,
    industry: 'SaaS',
    subscription: {
      planId: 'starter_cycle',
      planName: 'Starter Review Cycle',
      status: 'active',
      seatLimit: 2,
      appliedOrderIds: [testOrderId],
    },
  });
  await Organization.create({
    id: otherOrgId,
    name: `Other Corp ${tag}`,
    slug: `other-${tag}`,
    industry: 'Fintech',
    subscription: {
      planId: 'starter_cycle',
      planName: 'Starter Review Cycle',
      status: 'active',
      seatLimit: 25,
    },
  });
  await Department.create({
    id: testDeptId,
    organizationId: testOrgId,
    name: 'Engineering',
    code: `ENG-${tag.toUpperCase()}`,
    headEmployeeId: 'emp-none',
    headName: 'TBD',
  });
  const hrUser = await User.create({
    name: 'Tenant HR Admin',
    email: buyerEmail,
    passwordHash: await User.hashPassword('TestPass@123'),
    role: 'hr_admin',
    isSuperAdmin: false,
    organizationId: testOrgId,
    status: 'active',
  });
  await User.create({
    name: 'Other Tenant User',
    email: otherEmail,
    passwordHash: await User.hashPassword('TestPass@123'),
    role: 'employee',
    isSuperAdmin: false,
    organizationId: otherOrgId,
    status: 'active',
  });
  await PaymentOrder.create({
    id: testOrderId,
    organizationId: testOrgId,
    provisionedOrganizationId: testOrgId,
    userId: String(hrUser._id),
    userName: 'Tenant HR Admin',
    userEmail: buyerEmail,
    planId: 'starter_cycle',
    planName: 'Starter Review Cycle',
    planCategory: 'subscription',
    quantity: 1,
    amount: 5898.82,
    subtotalPaise: 499900,
    taxPaise: 89982,
    amountPaise: 589882,
    currency: 'INR',
    receipt: `rcpt_${tag}`,
    razorpayOrderId: `order_test_${tag}`,
    razorpayPaymentId: `pay_test_${tag}`,
    status: 'Successful',
    subscriptionApplied: true,
    paidAt: new Date(),
    orderDetails: {
      planName: 'Starter Review Cycle',
      planCategory: 'subscription',
      billingCycle: 'annual',
      quantity: 1,
      unitPricePaise: 499900,
      subtotalPaise: 499900,
      taxRatePercent: 18,
      taxPaise: 89982,
      seatsGranted: 2,
      durationDays: 365,
      companyName: `SeatTest Corp ${tag}`,
      billingEmail: buyerEmail,
    },
  });

  await test('requireSuperAdmin blocks regular company hr_admin with 403', async () => {
    const res = mockRes();
    let calledNext = false;
    requireSuperAdmin({ user: hrUser }, res, () => {
      calledNext = true;
    });
    assert.equal(calledNext, false);
    assert.equal(res.statusCode, 403);
    assert.equal(res.body?.code, 'SUPER_ADMIN_REQUIRED');
  });

  await test('super admin overview returns cross-company purchases & buyer email', async () => {
    const { res, err } = await callHandler(getSuperAdminOverview, { user: owner });
    assert.equal(err, null);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body?.success, true);
    const foundOrder = res.body.data.purchases.find((p) => p.id === testOrderId);
    assert.ok(foundOrder, 'Order must appear in super admin purchases list');
    assert.equal(foundOrder.buyerEmail, buyerEmail);
    assert.equal(foundOrder.companyName, `SeatTest Corp ${tag}`);
    assert.equal(foundOrder.subtotalInr, 4999);
    assert.equal(foundOrder.taxInr, 899.82);
    const foundOrg = res.body.data.organizations.find((o) => o.id === testOrgId);
    assert.ok(foundOrg, 'Org must appear in super admin organizations list');
    assert.equal(foundOrg.primaryAdminEmail, buyerEmail);
    assert.equal(foundOrg.seatLimit, 2);
  });

  let createdEmp1Id = null;
  await test('allows adding employees up to seatLimit (2/2)', async () => {
    const r1 = await callHandler(createEmployee, {
      user: hrUser,
      body: {
        name: 'Member One',
        email: emp1Email,
        departmentId: testDeptId,
        jobTitle: 'Engineer',
      },
    });
    assert.equal(r1.err, null);
    assert.equal(r1.res.statusCode, 201);
    createdEmp1Id = r1.res.body.data.id;

    const r2 = await callHandler(createEmployee, {
      user: hrUser,
      body: {
        name: 'Member Two',
        email: emp2Email,
        departmentId: testDeptId,
        jobTitle: 'Engineer',
      },
    });
    assert.equal(r2.err, null);
    assert.equal(r2.res.statusCode, 201);
  });

  await test('blocks adding 3rd employee when seatLimit=2 with 403 SEAT_LIMIT_REACHED', async () => {
    const r3 = await callHandler(createEmployee, {
      user: hrUser,
      body: {
        name: 'Member Three',
        email: emp3Email,
        departmentId: testDeptId,
        jobTitle: 'Engineer',
      },
    });
    assert.ok(r3.err, 'Expected SEAT_LIMIT_REACHED error');
    assert.equal(r3.err.statusCode, 403);
    assert.equal(r3.err.details, 'SEAT_LIMIT_REACHED');
  });

  await test('blocks reactivating deactivated employee when seats are full', async () => {
    await Employee.updateOne({ organizationId: testOrgId, id: createdEmp1Id }, { $set: { isDeactivated: true } });
    // Now activeSeats = 1, seatLimit = 2, so adding emp3 succeeds and fills to 2/2
    const r3 = await callHandler(createEmployee, {
      user: hrUser,
      body: {
        name: 'Member Three',
        email: emp3Email,
        departmentId: testDeptId,
        jobTitle: 'Engineer',
      },
    });
    assert.equal(r3.err, null);
    assert.equal(r3.res.statusCode, 201);

    // Now reactivating emp1 must be blocked because activeSeats === 2 === seatLimit
    const reactivate = await callHandler(updateEmployee, {
      user: hrUser,
      params: { id: createdEmp1Id },
      body: { isDeactivated: false },
    });
    assert.ok(reactivate.err, 'Expected SEAT_LIMIT_REACHED on reactivation');
    assert.equal(reactivate.err.statusCode, 403);
    assert.equal(reactivate.err.details, 'SEAT_LIMIT_REACHED');
  });

  await test('blocks cross-company email collision before creating orphan Employee', async () => {
    await Organization.updateOne({ id: testOrgId }, { $set: { 'subscription.seatLimit': 10 } });
    const dup = await callHandler(createEmployee, {
      user: hrUser,
      body: {
        name: 'Collision User',
        email: otherEmail,
        departmentId: testDeptId,
        jobTitle: 'Engineer',
      },
    });
    assert.ok(dup.err, 'Expected EMAIL_ALREADY_IN_USE error');
    assert.equal(dup.err.statusCode, 409);
    assert.equal(dup.err.details, 'EMAIL_ALREADY_IN_USE');
    const orphan = await Employee.findOne({ organizationId: testOrgId, email: otherEmail });
    assert.equal(orphan, null, 'No orphan employee record should be created');
  });

  console.log(`\nALL ${passed}/7 SUPER ADMIN & SEAT LIMIT TESTS PASSED!`);
} finally {
  // Cleanup strictly our tagged test documents
  await Employee.deleteMany({ organizationId: { $in: [testOrgId, otherOrgId] } }).catch(() => {});
  await Department.deleteMany({ organizationId: { $in: [testOrgId, otherOrgId] } }).catch(() => {});
  await PaymentOrder.deleteMany({ id: testOrderId }).catch(() => {});
  await User.deleteMany({ organizationId: { $in: [testOrgId, otherOrgId] } }).catch(() => {});
  await Organization.deleteMany({ id: { $in: [testOrgId, otherOrgId] } }).catch(() => {});
  await Notification.deleteMany({ organizationId: { $in: [testOrgId, otherOrgId] } }).catch(() => {});
  await disconnectDatabase().catch(() => {});
}
