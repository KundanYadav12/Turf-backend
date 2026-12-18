const express = require('express');
const router = express.Router();
const adminController = require('../controllers/adminController');
const { authenticateUser } = require('../middleware/authMiddleware');
const { authorizeRoles } = require('../middleware/rbacMiddleware');

router.use(authenticateUser, authorizeRoles('ADMIN', 'SUPER_ADMIN'));

// Tournament View Analytics Super Admin Insights
const tournamentAnalyticsController = require('../controllers/tournamentAnalyticsController');
router.get('/tournament-analytics', tournamentAnalyticsController.getSuperadminOverview);
router.get('/tournament-analytics/:id', tournamentAnalyticsController.getSuperadminTournamentDetail);

router.get('/dashboard', adminController.getAdminDashboardStats);
router.get('/users', adminController.getUsers);
router.get('/users/:id/profile', adminController.getUserProfileById);
router.patch('/users/:id/status', adminController.updateUserStatus);
router.get('/venues', adminController.getVenues);
router.patch('/venues/:id/status', adminController.updateVenueStatus);

// Privacy Policy Super Admin Management
const privacyPolicyController = require('../controllers/privacyPolicyController');
router.get('/privacy-policy/versions', privacyPolicyController.getAllPolicyVersions);
router.post('/privacy-policy/draft', privacyPolicyController.savePolicyDraft);
router.post('/privacy-policy/:id/publish', privacyPolicyController.publishPolicy);
router.post('/privacy-policy/:id/restore', privacyPolicyController.restorePolicyVersion);

// Account Deletion Super Admin Management
const accountDeletionController = require('../controllers/accountDeletionController');
router.get('/account-deletions', accountDeletionController.getAdminDeletionRequests);
router.get('/account-deletions/audits', accountDeletionController.getAdminDeletionAudits);
router.get('/account-deletions/:userId', accountDeletionController.getAdminDeletionRequestDetails);
router.post('/account-deletions/:userId/restore', accountDeletionController.restoreAccount);
router.post('/account-deletions/:userId/permanent-delete', accountDeletionController.permanentDeleteAccount);

// Mobile App Update Management (Super Admin)
const appUpdateController = require('../controllers/appUpdateController');
const updateUpload = require('../middleware/updateUploadMiddleware');

router.get('/mobile-updates/analytics', appUpdateController.getAnalytics);
router.get('/mobile-updates/releases', appUpdateController.getReleases);
router.post(
  '/mobile-updates/releases',
  updateUpload.fields([
    { name: 'bundle', maxCount: 1 },
    { name: 'apk', maxCount: 1 }
  ]),
  appUpdateController.createRelease
);
router.put(
  '/mobile-updates/releases/:id',
  updateUpload.fields([
    { name: 'bundle', maxCount: 1 },
    { name: 'apk', maxCount: 1 }
  ]),
  appUpdateController.updateRelease
);
router.post('/mobile-updates/releases/:id/publish', appUpdateController.publishRelease);
router.post('/mobile-updates/releases/:id/rollback', appUpdateController.rollbackRelease);
router.delete('/mobile-updates/releases/:id', appUpdateController.deleteRelease);

// Software Branding Super Admin Management
const brandingController = require('../controllers/brandingController');
const brandingUpload = require('../middleware/brandingUploadMiddleware');

router.get('/branding', brandingController.getAdminBranding);
router.put(
  '/branding',
  brandingUpload.fields([
    { name: 'logo', maxCount: 1 },
    { name: 'favicon', maxCount: 1 }
  ]),
  brandingController.updateBranding
);
router.post('/branding/reset', brandingController.resetBranding);
router.get('/branding/audit-logs', brandingController.getAuditLogs);
router.put('/features', brandingController.updateFeatureToggles);
router.put('/branding/toggles', brandingController.updateFeatureToggles);

// Splash Screen Theme Manager (Strictly Superadmin Only)
const splashThemeController = require('../controllers/splashThemeController');
const splashUpload = require('../middleware/splashUploadMiddleware');

router.get('/splash-themes', authorizeRoles('ADMIN', 'SUPER_ADMIN'), splashThemeController.listThemes);
router.get('/splash-themes/audit-logs', authorizeRoles('ADMIN', 'SUPER_ADMIN'), splashThemeController.getAuditLogs);
router.put('/splash-themes/settings/mode', authorizeRoles('ADMIN', 'SUPER_ADMIN'), splashThemeController.updateSettings);
router.post('/splash-themes/upload', authorizeRoles('ADMIN', 'SUPER_ADMIN'), splashUpload.single('file'), splashThemeController.uploadAsset);
router.post('/splash-themes', authorizeRoles('ADMIN', 'SUPER_ADMIN'), splashThemeController.createTheme);
router.put('/splash-themes/:id', authorizeRoles('ADMIN', 'SUPER_ADMIN'), splashThemeController.updateTheme);
router.post('/splash-themes/:id/duplicate', authorizeRoles('ADMIN', 'SUPER_ADMIN'), splashThemeController.duplicateTheme);
router.post('/splash-themes/:id/publish', authorizeRoles('ADMIN', 'SUPER_ADMIN'), splashThemeController.publishTheme);
router.post('/splash-themes/:id/archive', authorizeRoles('ADMIN', 'SUPER_ADMIN'), splashThemeController.archiveTheme);
router.delete('/splash-themes/:id', authorizeRoles('ADMIN', 'SUPER_ADMIN'), splashThemeController.deleteTheme);

// Superadmin Database Explorer & Editor
const adminDbController = require('../controllers/adminDbController');
router.get('/database/info', adminDbController.getDatabaseInfo);
router.get('/database/tables', adminDbController.listTables);
router.get('/database/tables/:tableName', adminDbController.getTableRows);
router.put('/database/tables/:tableName/rows', adminDbController.updateTableRow);
router.post('/database/tables/:tableName/rows', adminDbController.insertTableRow);
router.delete('/database/tables/:tableName/rows', adminDbController.deleteTableRow);

module.exports = router;
