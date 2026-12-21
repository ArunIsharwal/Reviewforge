import express from 'express';
import {
  getSuperAdminOverview,
  markSuperAdminAlertsRead,
} from '../controllers/super-admin.controller.js';
import { authenticate, requireSuperAdmin } from '../middleware/auth.js';

const router = express.Router();

// Strictly Platform Owner (Super Admin) only
router.use(authenticate, requireSuperAdmin);

router.get('/overview', getSuperAdminOverview);
router.patch('/alerts/read-all', markSuperAdminAlertsRead);

export default router;
