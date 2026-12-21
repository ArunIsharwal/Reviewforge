import express from 'express';
import {
  getSuperAdminOverview,
  markSuperAdminAlertsRead,
  getSuperAdminSystemStatus,
  downloadDatabaseBackup,
} from '../controllers/super-admin.controller.js';
import { authenticate, requireSuperAdmin } from '../middleware/auth.js';

const router = express.Router();

// Strictly Platform Owner (Super Admin) only
router.use(authenticate, requireSuperAdmin);

router.get('/overview', getSuperAdminOverview);
router.patch('/alerts/read-all', markSuperAdminAlertsRead);
router.get('/system-status', getSuperAdminSystemStatus);
router.get('/backup', downloadDatabaseBackup);

export default router;
