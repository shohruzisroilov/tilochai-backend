import { Router } from 'express';
import { adminAuthHook } from './admin/adminAuth.js';
import { adminUserRoutes } from './admin/adminUserRoutes.js';
import { adminStatsRoutes } from './admin/adminStatsRoutes.js';
import { adminSettingsRoutes } from './admin/adminSettingsRoutes.js';
import { adminContentRoutes } from './admin/adminContentRoutes.js';

const router = Router();
router.use(adminAuthHook);

router.use(adminUserRoutes);
router.use(adminStatsRoutes);
router.use(adminSettingsRoutes);
router.use(adminContentRoutes);

export { router as adminRoutes };
