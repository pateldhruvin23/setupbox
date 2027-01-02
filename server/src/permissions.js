'use strict';
/**
 * v6.1 staff roles + per-feature permissions.
 *
 * Roles (users.role):
 *   super_admin — full access, manages employees (ADMIN_EMAILS accounts
 *                 and legacy 'admin' rows are migrated to this)
 *   employee    — staff with a custom permission set (toggle switches
 *                 in Admin → Employees)
 *   user        — normal account, no admin access
 *
 * Permission keys are stable strings stored as JSON on the user row
 * (users.staff_permissions). The client renders toggles from
 * PERMISSION_DEFS; the server enforces the same keys per endpoint.
 */
const PERMISSION_DEFS = [
  { key: 'overview.view', group: 'Dashboard', label: 'View overview', hint: 'Headline totals and recent activity' },
  { key: 'analytics.view', group: 'Dashboard', label: 'View analytics', hint: 'Plays, watch time, active users, top content' },
  { key: 'users.view', group: 'People', label: 'View users', hint: 'Browse and search accounts' },
  { key: 'users.verify', group: 'People', label: 'Verify users', hint: 'Mark emails verified or unverified' },
  { key: 'users.ban', group: 'People', label: 'Ban / unban users', hint: 'Suspend accounts and restore them' },
  { key: 'users.delete', group: 'People', label: 'Delete users', hint: 'Permanently delete accounts and their channels' },
  { key: 'channels.view', group: 'Content', label: 'View channels', hint: 'Browse and search every channel' },
  { key: 'channels.feature', group: 'Content', label: 'Feature / hide channels', hint: 'Feature in Store/home or hide from Store' },
  { key: 'channels.delete', group: 'Content', label: 'Delete channels', hint: 'Permanently delete any channel' },
  { key: 'channels.editAll', group: 'Content', label: 'Edit all channels (Manager)', hint: 'Edit every channel incl. owner channels, shows, logos and auto-sync' },
  { key: 'announcements.send', group: 'Communication', label: 'Send announcements', hint: 'Push + in-app announcement to everyone opted in' },
  { key: 'audit.view', group: 'System', label: 'View audit log', hint: 'See staff actions and permission changes' },
  { key: 'data.export', group: 'System', label: 'Export data', hint: 'Download users/channels/analytics as CSV' },
  // v8 advanced admin — one toggle per new section.
  { key: 'live.view', group: 'Dashboard', label: 'Live dashboard', hint: 'Online now, watching now, live activity' },
  { key: 'analytics.advanced', group: 'Dashboard', label: 'Advanced analytics', hint: 'Retention, funnel, searches, devices, countries' },
  { key: 'dashboard.customize', group: 'Dashboard', label: 'Customise dashboard', hint: 'Reorder / hide own dashboard widgets' },
  { key: 'activity.view', group: 'People', label: 'Employee activity', hint: 'Online staff, last login, recent actions' },
  { key: 'roles.manage', group: 'People', label: 'Custom roles builder', hint: 'Create / clone / edit staff roles' },
  { key: 'tasks.view', group: 'People', label: 'View tasks', hint: 'See team tasks (own tasks always visible)' },
  { key: 'tasks.assign', group: 'People', label: 'Assign tasks', hint: 'Create and assign work to employees' },
  { key: 'attendance.view', group: 'People', label: 'View attendance', hint: 'Timesheets and clock records (own always visible)' },
  { key: 'attendance.manage', group: 'People', label: 'Manage attendance', hint: 'Edit shifts, export timesheets' },
  { key: 'performance.view', group: 'People', label: 'Performance reports', hint: 'Per-employee weekly / monthly reports' },
  { key: 'chat.use', group: 'Communication', label: 'Internal chat', hint: 'Staff-only messaging and channels' },
  { key: 'announcements.schedule', group: 'Communication', label: 'Schedule announcements', hint: 'Timed / recurring announcements' },
  { key: 'banners.manage', group: 'Communication', label: 'Banners & notices', hint: 'Homepage banners and maintenance notice' },
  { key: 'approvals.view', group: 'System', label: 'View approvals', hint: 'Major-action approval queue and problems' },
  { key: 'approvals.decide', group: 'System', label: 'Decide approvals', hint: 'Approve / reject major actions (never own)' },
  { key: 'problems.report', group: 'System', label: 'Report a problem', hint: 'Escalate problems to the super admin' },
  { key: 'security.manage', group: 'System', label: 'IP / device security', hint: 'Allowed IPs and trusted devices per employee' },
  { key: 'bulk.actions', group: 'Content', label: 'Bulk actions', hint: 'Multi-select users / channels actions' },
  { key: 'alerts.view', group: 'System', label: 'Alerts centre', hint: 'Spikes, failures and overdue alerts' },
  { key: 'flags.manage', group: 'System', label: 'Feature flags', hint: 'Turn features on/off, maintenance mode' },
  { key: 'settings.manage', group: 'System', label: 'Global settings', hint: 'User-side settings/features for everyone (site, defaults, limits, home)' },
  { key: 'health.view', group: 'System', label: 'System health', hint: 'Server, database, email, push, API status' },
  // v9 — premium/billing, HR (profile/leave/rota/payroll/onboarding),
  // knowledge base, meetings, files, homepage offers, face clock.
  { key: 'billing.view', group: 'Money', label: 'View billing & premium', hint: 'Premium users, invoices, Stripe status' },
  { key: 'billing.manage', group: 'Money', label: 'Manage premium', hint: 'Grant / revoke premium (approval-gated)' },
  { key: 'promo.manage', group: 'Money', label: 'Promo codes', hint: 'Create codes, see campaign usage' },
  { key: 'staffprofile.view', group: 'People', label: 'View employee profiles', hint: 'Departments, managers, ID cards (own always visible)' },
  { key: 'staffprofile.manage', group: 'People', label: 'Manage employee profiles', hint: 'Edit any profile, department, manager, joining date' },
  { key: 'leave.manage', group: 'People', label: 'Manage leave', hint: 'Approve/reject leave, holidays, balances (own leave always)' },
  { key: 'rota.view', group: 'People', label: 'View full rota', hint: 'See everyone\'s shifts (own shifts always visible)' },
  { key: 'rota.manage', group: 'People', label: 'Manage rota', hint: 'Assign shifts, approve swap requests' },
  { key: 'payroll.view', group: 'Money', label: 'View payroll', hint: 'Monthly payslips for all staff (own always visible)' },
  { key: 'payroll.manage', group: 'Money', label: 'Manage payroll', hint: 'Set hourly rates, export payroll' },
  { key: 'onboarding.view', group: 'People', label: 'View onboarding', hint: 'See all onboarding progress (own always visible)' },
  { key: 'onboarding.manage', group: 'People', label: 'Manage onboarding', hint: 'Templates, assign checklists, sign-off' },
  { key: 'kb.view', group: 'Communication', label: 'Knowledge base', hint: 'Read staff SOPs and guides' },
  { key: 'kb.edit', group: 'Communication', label: 'Edit knowledge base', hint: 'Create / edit SOP articles' },
  { key: 'meetings.view', group: 'Communication', label: 'View meetings', hint: 'Staff meetings and minutes (invited always visible)' },
  { key: 'meetings.manage', group: 'Communication', label: 'Manage meetings', hint: 'Book meetings, minutes, action items' },
  { key: 'files.view', group: 'Communication', label: 'Staff files', hint: 'Browse / upload shared staff files' },
  { key: 'files.manage', group: 'Communication', label: 'Manage staff files', hint: 'Folders and folder permissions' },
  { key: 'offers.manage', group: 'Communication', label: 'Homepage offers & ads', hint: 'Ads / offers / announcements on the user homepage' },
  { key: 'face.manage', group: 'System', label: 'Face clock admin', hint: 'Reset employee face, grant one-time clock bypass' },
  { key: 'ads.manage', group: 'Money', label: 'Ad campaigns', hint: 'Approve, pause, reject advertiser campaigns and see stats' },
  { key: 'cricket.manage', group: 'Content', label: 'Live Score', hint: 'Create matches and update live scores' },
  { key: 'takeover.manage', group: 'Content', label: 'Birthday / festival takeover', hint: 'Schedule celebration takeovers' },
  { key: 'remote.manage', group: 'System', label: 'Advanced remote access', hint: 'See remote devices, grants and audit across TVs' },
  { key: 'ai_team.view', group: 'AI Team', label: 'View AI Team', hint: 'See AI employees, tasks, reports and approvals' },
  { key: 'ai_team.manage', group: 'AI Team', label: 'Manage AI Team', hint: 'Give AI employees tasks and edit their profiles' },
  { key: 'ai_team.approve', group: 'AI Team', label: 'Approve AI actions', hint: 'Approve major actions from the AI Approval Inbox' },
  { key: 'bills.manage', group: 'Money', label: 'Bills management', hint: 'Create, edit, print bills/invoices' },
  { key: 'finance.manage', group: 'Money', label: 'Financial management', hint: 'Income/expense, profit/loss, finance reports (admin/manager)' },
  { key: 'rota.ai', group: 'People', label: 'AI staff scheduler', hint: 'Generate weekly rota with AI (publish approval-gated)' },
];
const PERMISSION_KEYS = PERMISSION_DEFS.map((d) => d.key);

const PRESETS = {
  support: {
    label: 'Support',
    hint: 'Help users, verify emails, see channels',
    permissions: ['overview.view', 'live.view', 'users.view', 'users.verify', 'channels.view', 'tasks.view', 'chat.use', 'problems.report', 'dashboard.customize', 'kb.view', 'meetings.view', 'files.view'],
  },
  moderator: {
    label: 'Moderator',
    hint: 'Keep the platform clean',
    permissions: ['overview.view', 'live.view', 'users.view', 'users.ban', 'channels.view',
      'channels.feature', 'channels.delete', 'audit.view', 'tasks.view', 'chat.use', 'problems.report', 'bulk.actions', 'dashboard.customize'],
  },
  analyst: {
    label: 'Analyst',
    hint: 'Read-only numbers',
    permissions: ['overview.view', 'live.view', 'analytics.view', 'analytics.advanced', 'data.export', 'tasks.view', 'chat.use', 'dashboard.customize'],
  },
  manager: {
    label: 'Manager',
    hint: 'Manager: all channels + global settings + AI approvals; only super admin manages roles, security, flags, billing and payroll rates',
    permissions: PERMISSION_KEYS.filter((k) => !['roles.manage', 'security.manage', 'flags.manage', 'billing.manage', 'payroll.manage'].includes(k)),
  },
};

const parseJson = (t) => {
  if (!t) return null;
  if (typeof t === 'object') return t;
  try { return JSON.parse(t); } catch { return null; }
};

/** Normalise any input (array of keys, or {key:boolean}) to a clean array. */
function normalizePermissions(input) {
  const src = parseJson(input);
  let keys = [];
  if (Array.isArray(src)) keys = src;
  else if (src && typeof src === 'object') {
    keys = Object.entries(src).filter(([, v]) => !!v).map(([k]) => k);
  }
  return [...new Set(keys.filter((k) => PERMISSION_KEYS.includes(k)))];
}

const isSuperAdmin = (user) => !!user && (user.role === 'super_admin' || user.role === 'admin');
const isEmployee = (user) => !!user && user.role === 'employee';
const isStaff = (user) => isSuperAdmin(user) || isEmployee(user);

/** Effective permission keys for a user ([] for normal users). */
function effectivePermissions(user) {
  if (!user) return [];
  if (isSuperAdmin(user)) return [...PERMISSION_KEYS];
  if (isEmployee(user)) {
    if (user.staffSuspended) return [];
    const own = normalizePermissions(user.staffPermissions);
    // v11.2: Manager preset always carries current manager powers, so
    // existing Manager-preset staff gain edit-all/settings without
    // re-saving toggles. Super admin stays above (roles/security).
    if (user.staffPreset === 'manager') return [...new Set([...own, ...PRESETS.manager.permissions])];
    return own;
  }
  return [];
}
/** Manager = super admin, Manager preset, or explicit edit-all grant. */
const isManager = (user) => !!user && !user.staffSuspended
  && (isSuperAdmin(user) || user.staffPreset === 'manager'
    || effectivePermissions(user).includes('channels.editAll'));
const staffRoleLabel = (user) => (isSuperAdmin(user) ? 'Super Admin'
  : isManager(user) ? 'Manager' : isEmployee(user) ? 'Employee' : 'User');

const hasPermission = (user, key) => effectivePermissions(user).includes(key);

module.exports = {
  PERMISSION_DEFS, PERMISSION_KEYS, PRESETS,
  normalizePermissions, isSuperAdmin, isEmployee, isStaff,
  effectivePermissions, hasPermission, isManager, staffRoleLabel,
};
