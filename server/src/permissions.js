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
  { key: 'users.view', group: 'Users', label: 'View users', hint: 'Browse and search accounts' },
  { key: 'users.verify', group: 'Users', label: 'Verify users', hint: 'Mark emails verified or unverified' },
  { key: 'users.ban', group: 'Users', label: 'Ban / unban users', hint: 'Suspend accounts and restore them' },
  { key: 'users.delete', group: 'Users', label: 'Delete users', hint: 'Permanently delete accounts and their channels' },
  { key: 'channels.view', group: 'Channels', label: 'View channels', hint: 'Browse and search every channel' },
  { key: 'channels.feature', group: 'Channels', label: 'Feature / hide channels', hint: 'Feature in Store/home or hide from Store' },
  { key: 'channels.delete', group: 'Channels', label: 'Delete channels', hint: 'Permanently delete any channel' },
  { key: 'announcements.send', group: 'Communication', label: 'Send announcements', hint: 'Push + in-app announcement to everyone opted in' },
  { key: 'audit.view', group: 'System', label: 'View audit log', hint: 'See staff actions and permission changes' },
  { key: 'data.export', group: 'System', label: 'Export data', hint: 'Download users/channels/analytics as CSV' },
];
const PERMISSION_KEYS = PERMISSION_DEFS.map((d) => d.key);

const PRESETS = {
  support: {
    label: 'Support',
    hint: 'Help users, verify emails, see channels',
    permissions: ['overview.view', 'users.view', 'users.verify', 'channels.view'],
  },
  moderator: {
    label: 'Moderator',
    hint: 'Keep the platform clean',
    permissions: ['overview.view', 'users.view', 'users.ban', 'channels.view',
      'channels.feature', 'channels.delete', 'audit.view'],
  },
  analyst: {
    label: 'Analyst',
    hint: 'Read-only numbers',
    permissions: ['overview.view', 'analytics.view', 'data.export'],
  },
  manager: {
    label: 'Manager',
    hint: 'Almost everything except managing employees',
    permissions: [...PERMISSION_KEYS],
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
    return normalizePermissions(user.staffPermissions);
  }
  return [];
}

const hasPermission = (user, key) => effectivePermissions(user).includes(key);

module.exports = {
  PERMISSION_DEFS, PERMISSION_KEYS, PRESETS,
  normalizePermissions, isSuperAdmin, isEmployee, isStaff,
  effectivePermissions, hasPermission,
};
