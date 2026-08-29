import { Router } from 'express';
import { adminAuthHook, adminLoginRoutes } from './admin/adminAuth.js';
import { adminUserRoutes } from './admin/adminUserRoutes.js';
import { adminStatsRoutes } from './admin/adminStatsRoutes.js';
import { adminSettingsRoutes } from './admin/adminSettingsRoutes.js';
import { adminContentRoutes } from './admin/adminContentRoutes.js';
import { adminListingRoutes } from './admin/adminListingRoutes.js';

const router = Router();

// POST /admin/login must be reachable without a token — it is what issues one.
router.use(adminLoginRoutes);

router.use(adminAuthHook);

router.use(adminUserRoutes);
router.use(adminStatsRoutes);
router.use(adminSettingsRoutes);
router.use(adminContentRoutes);
router.use(adminListingRoutes);

export { router as adminRoutes };
