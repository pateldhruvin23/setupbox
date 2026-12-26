'use strict';
/**
 * Web Push (v6). The `web-push` package is required lazily so the server
 * still boots (with push simply unconfigured) if the dependency is not
 * installed, e.g. an older deployment that has not run npm install yet.
 *
 * Configure with env: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and optionally
 * VAPID_SUBJECT (a mailto: or https: URL; defaults to a mailto placeholder).
 * Generate a key pair with: npm run vapid
 *
 * Tests inject a fake transport via sender.setTransportForTest(fn), where
 * fn(subscription, payloadString) may throw an error with .statusCode
 * 404/410 to simulate a dead subscription (which is then deleted).
 */

const PREF_KEYS = ['newUploads', 'reminders', 'announcements', 'offers', 'aiAdds'];
const v10 = require('./v10');

function defaultNotificationPrefs() {
  return v10.defaultNotificationPrefs();
}

/** Merge stored/input prefs over the defaults; unknown keys are dropped. */
function normalizeNotificationPrefs(input, current) {
  // v10: master + per-type + per-channel (see v10.js). Merging order:
  // current first, then input wins.
  let out = v10.normalizeNotificationPrefs(current);
  if (input && typeof input === 'object') {
    out = v10.normalizeNotificationPrefs({ ...out, ...input, channels: { ...out.channels, ...(input.channels || {}) } });
    // explicit channel re-enable (true) must clear a stored off
    if (input.channels) {
      for (const [cid, v] of Object.entries(input.channels)) {
        if (v === true) delete out.channels[cid];
      }
    }
  }
  return out;
}

let webPushCache; // undefined = not tried yet, null = unavailable
function loadWebPush() {
  if (webPushCache !== undefined) return webPushCache;
  try {
    // eslint-disable-next-line global-require
    webPushCache = require('web-push');
  } catch {
    webPushCache = null;
  }
  return webPushCache;
}

function pushConfig(env = process.env) {
  const publicKey = String(env.VAPID_PUBLIC_KEY || '').trim();
  const privateKey = String(env.VAPID_PRIVATE_KEY || '').trim();
  const subject = String(env.VAPID_SUBJECT || '').trim() || 'mailto:admin@example.com';
  return {
    publicKey: publicKey || null,
    privateKey: privateKey || null,
    subject,
    configured: !!(publicKey && privateKey && loadWebPush()),
  };
}

/** The JSON string handed to the service worker's push event. */
function buildPushPayload({ title, body, url } = {}) {
  const safeUrl = typeof url === 'string' && url ? url : '/';
  return JSON.stringify({
    title: String(title || 'SetupBox').slice(0, 200),
    body: String(body || '').slice(0, 500),
    url: safeUrl,
    data: { url: safeUrl },
  });
}

function createPushSender({ store, env = process.env } = {}) {
  let testTransport = null;
  let vapidAppliedFor = null;

  const config = () => pushConfig(env);

  async function defaultTransport(subscription, payloadString) {
    const webPush = loadWebPush();
    const cfg = config();
    if (!webPush || !cfg.configured) {
      throw Object.assign(new Error('Push is not configured'), { statusCode: 0 });
    }
    const fingerprint = `${cfg.subject}|${cfg.publicKey}`;
    if (vapidAppliedFor !== fingerprint) {
      webPush.setVapidDetails(cfg.subject, cfg.publicKey, cfg.privateKey);
      vapidAppliedFor = fingerprint;
    }
    return webPush.sendNotification(subscription, payloadString);
  }

  /**
   * Send to every push subscription of the given users, honouring each
   * user's notification preference for `prefKey` (null = always send).
   * Banned users are skipped. Dead subscriptions (404/410 from the push
   * service) are deleted. Never throws for per-subscription failures.
   * Returns { configured, sent, failed, removed, skippedUsers }.
   */
  async function sendPushToUsers(userIds, payload, prefKey = null, channelId = null) {
    const ids = [...new Set((userIds || []).filter(Boolean))];
    const result = {
      configured: config().configured || !!testTransport,
      sent: 0, failed: 0, removed: 0, skippedUsers: 0,
    };
    if (!ids.length) return result;
    if (!testTransport && !config().configured) {
      result.skippedUsers = ids.length;
      return result;
    }
    const users = await Promise.all(ids.map((uid) => store.findUserById(uid).catch(() => null)));
    const allowed = [];
    users.forEach((user, i) => {
      if (!user || user.banned) { result.skippedUsers += 1; return; }
      // v10: master switch + per-type + per-channel filtering.
      if (!v10.shouldNotify(user.notificationPrefs, prefKey, channelId)) {
        result.skippedUsers += 1; return;
      }
      allowed.push(ids[i]);
    });
    if (!allowed.length) return result;
    const subs = await store.listPushSubscriptionsForUsers(allowed);
    const payloadString = buildPushPayload(payload || {});
    const transport = testTransport || defaultTransport;
    for (const sub of subs) {
      try {
        await transport({ endpoint: sub.endpoint, keys: sub.keys }, payloadString);
        result.sent += 1;
      } catch (e) {
        if (e && (e.statusCode === 404 || e.statusCode === 410)) {
          await store.deletePushSubscriptionByEndpoint(sub.endpoint).catch(() => {});
          result.removed += 1;
        } else {
          result.failed += 1;
        }
      }
    }
    return result;
  }

  return {
    config,
    configured: () => config().configured,
    publicKey: () => config().publicKey,
    sendPushToUsers,
    /** Test hook: fn(subscription, payloadString); pass null to clear. */
    setTransportForTest(fn) { testTransport = fn || null; },
  };
}

module.exports = {
  PREF_KEYS,
  defaultNotificationPrefs,
  normalizeNotificationPrefs,
  pushConfig,
  buildPushPayload,
  createPushSender,
};
