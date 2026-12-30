-- Set-top-box schema (PostgreSQL, v5: custom video sources, store
-- subscriptions, screensaver,
-- quality/restart, profile + email verification, schedule/EPG, guest
-- remote, themes, reminders, remote lock)
-- Run: psql "$DATABASE_URL" -f server/schema.sql
-- The server also creates/migrates these tables on boot when DATABASE_URL
-- is set (CREATE TABLE IF NOT EXISTS + ADD COLUMN IF NOT EXISTS), so no
-- manual SQL is ever required; this file is the readable reference and is
-- safe to run repeatedly, including on an older database.

CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  email         TEXT UNIQUE NOT NULL,
  name          TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('super_admin','admin','employee','user')),
  theme         TEXT,                   -- JSON string, e.g. {"mode":"dark","accent":"violet"}
  avatar_url    TEXT NOT NULL DEFAULT '',  -- http(s) URL or <=500KB data URL
  email_verified BOOLEAN NOT NULL DEFAULT false,
  token_version INTEGER NOT NULL DEFAULT 0,  -- bumped to sign out everywhere
  verification_token_hash TEXT,         -- sha256 of the emailed token
  verification_expires_at TIMESTAMPTZ,
  reset_token_hash TEXT,
  reset_expires_at TIMESTAMPTZ,
  screensaver_settings TEXT,            -- JSON string, per-user screensaver prefs
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS channels (
  id             TEXT PRIMARY KEY,
  owner_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name           TEXT NOT NULL,
  description    TEXT NOT NULL DEFAULT '',
  share_code     TEXT UNIQUE NOT NULL,
  channel_number INTEGER,               -- dial number, unique per owner (app-enforced)
  logo_url       TEXT NOT NULL DEFAULT '',
  is_public      BOOLEAN NOT NULL DEFAULT false,  -- listed in the channel store
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Who can do what with a channel.
-- owner: everything | editor: edit shows | viewer: watch | remote: control playback
CREATE TABLE IF NOT EXISTS channel_members (
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       TEXT NOT NULL CHECK (role IN ('owner','editor','viewer','remote')),
  source     TEXT NOT NULL DEFAULT 'share',  -- 'owner' | 'share' | 'store' (view-only subscription)
  PRIMARY KEY (channel_id, user_id)
);

CREATE TABLE IF NOT EXISTS shows (
  id               TEXT PRIMARY KEY,
  channel_id       TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  title            TEXT NOT NULL,
  youtube_video_id TEXT NOT NULL DEFAULT '',  -- '' for non-YouTube sources
  youtube_url      TEXT NOT NULL DEFAULT '',
  source_type      TEXT NOT NULL DEFAULT 'youtube'
                   CHECK (source_type IN ('youtube','mp4','webm','hls','embed')),
  source_url       TEXT NOT NULL DEFAULT '',  -- direct media / embed URL ('' for youtube)
  poster_url       TEXT NOT NULL DEFAULT '',  -- http(s) URL or <=500KB data URL
  media_type       TEXT NOT NULL DEFAULT 'show'
                   CHECK (media_type IN ('show','movie','episode')),
  season_number    INTEGER CHECK (season_number >= 0),
  episode_number   INTEGER CHECK (episode_number >= 0),
  start_time       TIMESTAMPTZ,          -- legacy optional EPG slot
  schedule_time    TEXT,                 -- daily repeating start "HH:MM" (local)
  duration_sec     INTEGER,              -- programme length for EPG/schedule
  sort_order       INTEGER NOT NULL DEFAULT 0,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS shows_channel_idx ON shows(channel_id, sort_order);

-- A TV/browser screen. Created by /tv with a short pairing code,
-- then claimed by a logged-in phone/user.
CREATE TABLE IF NOT EXISTS tvs (
  id            TEXT PRIMARY KEY,
  owner_id      TEXT REFERENCES users(id) ON DELETE SET NULL,
  name          TEXT NOT NULL DEFAULT 'TV',
  pairing_code  TEXT UNIQUE NOT NULL,
  remote_locked BOOLEAN NOT NULL DEFAULT false,  -- owner-only remote control
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Extra people allowed to use the remote for a TV (beyond its owner).
CREATE TABLE IF NOT EXISTS remote_permissions (
  tv_id   TEXT NOT NULL REFERENCES tvs(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (tv_id, user_id)
);

-- Source of truth for "what is this TV playing right now".
-- Socket.IO pushes changes instantly; this row is what a reconnecting
-- TV/phone reads to catch up. Never poll this in a loop.
CREATE TABLE IF NOT EXISTS playback_state (
  tv_id      TEXT PRIMARY KEY REFERENCES tvs(id) ON DELETE CASCADE,
  channel_id TEXT REFERENCES channels(id) ON DELETE SET NULL,
  show_id    TEXT REFERENCES shows(id) ON DELETE SET NULL,
  playing    BOOLEAN NOT NULL DEFAULT true,
  volume     INTEGER NOT NULL DEFAULT 50 CHECK (volume BETWEEN 0 AND 100),
  muted      BOOLEAN NOT NULL DEFAULT false,
  quality    TEXT NOT NULL DEFAULT 'auto',  -- requested: auto|360|480|720|1080
  actual_quality TEXT,                      -- reported by the TV itself
  guide_on   BOOLEAN NOT NULL DEFAULT false,
  last_actor_name TEXT,
  last_action     TEXT,
  seek_to    DOUBLE PRECISION,              -- one-shot seek (restartShow: 0)
  restart_at TIMESTAMPTZ,                   -- when the restart was requested
  restart_override_show_id TEXT REFERENCES shows(id) ON DELETE SET NULL,
  restart_override_at TIMESTAMPTZ,          -- schedule tick holds off until next boundary
  previous_channel_id TEXT REFERENCES channels(id) ON DELETE SET NULL,
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Temporary guest remote access: owner creates a code + PIN, guest claims
-- it for a few hours without an account.
CREATE TABLE IF NOT EXISTS guest_sessions (
  id         TEXT PRIMARY KEY,
  tv_id      TEXT NOT NULL REFERENCES tvs(id) ON DELETE CASCADE,
  guest_code TEXT UNIQUE NOT NULL,
  pin_hash   TEXT NOT NULL,
  name       TEXT NOT NULL DEFAULT '',
  expires_at TIMESTAMPTZ NOT NULL,
  revoked    BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- "Remind me before this show starts" (daily repeating schedule).
CREATE TABLE IF NOT EXISTS reminders (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel_id     TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  show_id        TEXT NOT NULL REFERENCES shows(id) ON DELETE CASCADE,
  minutes_before INTEGER NOT NULL DEFAULT 5,
  notified_at    TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, show_id)
);

-- Auto-migration for databases created by older versions: the server runs
-- exactly these statements on every boot, so they never need running by
-- hand (they are mirrored in neon-update.sql for reference).
ALTER TABLE users ADD COLUMN IF NOT EXISTS theme TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url TEXT NOT NULL DEFAULT '';
-- Existing users are grandfathered verified: add nullable, backfill true,
-- then default false for new registrations.
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified BOOLEAN;
UPDATE users SET email_verified = true WHERE email_verified IS NULL;
ALTER TABLE users ALTER COLUMN email_verified SET DEFAULT false;
ALTER TABLE users ALTER COLUMN email_verified SET NOT NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS verification_token_hash TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS verification_expires_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS reset_token_hash TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS reset_expires_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS screensaver_settings TEXT;
ALTER TABLE channels ADD COLUMN IF NOT EXISTS channel_number INTEGER;
ALTER TABLE channel_members ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'share';
ALTER TABLE channels ADD COLUMN IF NOT EXISTS logo_url TEXT NOT NULL DEFAULT '';
ALTER TABLE channels ADD COLUMN IF NOT EXISTS is_public BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE shows ADD COLUMN IF NOT EXISTS schedule_time TEXT;
ALTER TABLE shows ADD COLUMN IF NOT EXISTS source_type TEXT NOT NULL DEFAULT 'youtube'
  CHECK (source_type IN ('youtube','mp4','webm','hls','embed'));
ALTER TABLE shows ADD COLUMN IF NOT EXISTS source_url TEXT NOT NULL DEFAULT '';
ALTER TABLE shows ADD COLUMN IF NOT EXISTS poster_url TEXT NOT NULL DEFAULT '';
ALTER TABLE shows ADD COLUMN IF NOT EXISTS media_type TEXT NOT NULL DEFAULT 'show'
  CHECK (media_type IN ('show','movie','episode'));
ALTER TABLE shows ADD COLUMN IF NOT EXISTS season_number INTEGER CHECK (season_number >= 0);
ALTER TABLE shows ADD COLUMN IF NOT EXISTS episode_number INTEGER CHECK (episode_number >= 0);
-- Non-YouTube shows store youtube_video_id = '' (column stays NOT NULL).
ALTER TABLE shows ALTER COLUMN youtube_video_id SET DEFAULT '';
ALTER TABLE tvs ADD COLUMN IF NOT EXISTS remote_locked BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE playback_state ADD COLUMN IF NOT EXISTS muted BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE playback_state ADD COLUMN IF NOT EXISTS previous_channel_id TEXT REFERENCES channels(id) ON DELETE SET NULL;
ALTER TABLE playback_state ADD COLUMN IF NOT EXISTS quality TEXT NOT NULL DEFAULT 'auto';
ALTER TABLE playback_state ADD COLUMN IF NOT EXISTS actual_quality TEXT;
ALTER TABLE playback_state ADD COLUMN IF NOT EXISTS guide_on BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE playback_state ADD COLUMN IF NOT EXISTS last_actor_name TEXT;
ALTER TABLE playback_state ADD COLUMN IF NOT EXISTS last_action TEXT;
ALTER TABLE playback_state ADD COLUMN IF NOT EXISTS seek_to DOUBLE PRECISION;
ALTER TABLE playback_state ADD COLUMN IF NOT EXISTS restart_at TIMESTAMPTZ;
ALTER TABLE playback_state ADD COLUMN IF NOT EXISTS restart_override_show_id TEXT REFERENCES shows(id) ON DELETE SET NULL;
ALTER TABLE playback_state ADD COLUMN IF NOT EXISTS restart_override_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS channels_public_idx ON channels(is_public) WHERE is_public;
CREATE INDEX IF NOT EXISTS reminders_user_idx ON reminders(user_id);

-- YouTube auto-sync: follow a YouTube channel into a Telnexa channel.
-- New uploads are added as shows by the server check (every
-- YT_SYNC_MINUTES, default 15). seen_video_ids/held_videos are JSON
-- arrays used for dedupe (deleted auto-added shows never re-add).
CREATE TABLE IF NOT EXISTS youtube_follows (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  youtube_channel_id TEXT NOT NULL,
  youtube_title TEXT NOT NULL DEFAULT '',
  youtube_thumbnail TEXT NOT NULL DEFAULT '',
  uploads_playlist_id TEXT,
  enabled BOOLEAN NOT NULL DEFAULT true,
  position TEXT NOT NULL DEFAULT 'end' CHECK (position IN ('beginning','end')),
  include_latest INTEGER NOT NULL DEFAULT 5,
  skip_shorts BOOLEAN NOT NULL DEFAULT true,
  skip_live BOOLEAN NOT NULL DEFAULT true,
  skip_premieres BOOLEAN NOT NULL DEFAULT false,
  max_shows INTEGER CHECK (max_shows IS NULL OR max_shows > 0),
  notifications BOOLEAN NOT NULL DEFAULT true,
  seen_video_ids TEXT NOT NULL DEFAULT '[]',
  held_videos TEXT NOT NULL DEFAULT '[]',
  last_checked_at TIMESTAMPTZ,
  last_added_at TIMESTAMPTZ,
  last_added_title TEXT,
  last_added_video_id TEXT,
  last_video_published_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (channel_id, youtube_channel_id)
);
CREATE INDEX IF NOT EXISTS youtube_follows_channel_idx ON youtube_follows(channel_id);
ALTER TABLE shows ADD COLUMN IF NOT EXISTS auto_follow_id TEXT;
ALTER TABLE shows ADD COLUMN IF NOT EXISTS auto_added_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS shows_auto_follow_idx ON shows(auto_follow_id) WHERE auto_follow_id IS NOT NULL;

-- v6: push subscriptions, captions + notification prefs, banned users,
-- featured/hidden store channels, analytics, admin audit, announcements.
-- (The server also runs these automatically on boot — auto-migration.)
ALTER TABLE users ADD COLUMN IF NOT EXISTS banned BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS captions_enabled BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS notification_prefs TEXT;
ALTER TABLE channels ADD COLUMN IF NOT EXISTS featured BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE channels ADD COLUMN IF NOT EXISTS hidden_from_store BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT UNIQUE NOT NULL,
  keys TEXT NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS push_subscriptions_user_idx ON push_subscriptions(user_id);
CREATE TABLE IF NOT EXISTS analytics_events (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  channel_id TEXT REFERENCES channels(id) ON DELETE CASCADE,
  show_id TEXT REFERENCES shows(id) ON DELETE SET NULL,
  type TEXT NOT NULL CHECK (type IN ('play','heartbeat','store_add','share','channel_view')),
  seconds INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS analytics_events_created_idx ON analytics_events(created_at);
CREATE INDEX IF NOT EXISTS analytics_events_channel_idx ON analytics_events(channel_id, created_at);
CREATE TABLE IF NOT EXISTS admin_audit (
  id TEXT PRIMARY KEY,
  admin_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  details TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS admin_audit_created_idx ON admin_audit(created_at DESC);
CREATE TABLE IF NOT EXISTS announcements (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '/',
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- v6.1 employees + permissions
ALTER TABLE users ADD COLUMN IF NOT EXISTS staff_permissions TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS staff_preset TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS staff_suspended BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_active_at TIMESTAMPTZ;
CREATE TABLE IF NOT EXISTS employee_invites (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  permissions TEXT NOT NULL DEFAULT '[]',
  preset TEXT,
  invited_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- v7: categories + 24/7 auto programming settings (JSON per channel).
ALTER TABLE channels ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT '';
ALTER TABLE channels ADD COLUMN IF NOT EXISTS programming_settings TEXT;
ALTER TABLE shows ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT '';
ALTER TABLE shows ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '';

-- v8 advanced admin: staff meta JSON on users + generic JSON-record
-- tables (id + data + timestamps) for roles/tasks/attendance/chat/
-- approvals/banners/flags/alerts/search logs/trusted devices.
ALTER TABLE users ADD COLUMN IF NOT EXISTS staff_meta TEXT;
CREATE TABLE IF NOT EXISTS staff_roles (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS staff_tasks (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS attendance_records (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS staff_messages (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS staff_chat_channels (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS approvals (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS scheduled_announcements (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS banners (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS feature_flags (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS alerts (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS search_logs (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS trusted_devices (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());

-- v9 premium-only channels + generic JSON-record tables.
ALTER TABLE channels ADD COLUMN IF NOT EXISTS premium_only BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS promo_codes (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS promo_redemptions (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS billing_invoices (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS leave_requests (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS holidays (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS shift_rota (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS shift_swaps (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS onboarding_templates (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS onboarding_records (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS kb_articles (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS meetings (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS staff_folders (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS staff_files (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS global_settings (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());

CREATE TABLE IF NOT EXISTS cricket_matches (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS cricket_follows (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS takeovers (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS channel_trailers (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS ad_campaigns (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS ad_events (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
-- v11.4.1: R2 free-tier guard usage state (also auto-migrated in store.js).
CREATE TABLE IF NOT EXISTS r2_usage (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());

-- v11.4.2: ad-free promo expiry (also auto-migrated in store.js).
ALTER TABLE users ADD COLUMN IF NOT EXISTS ad_free_until TIMESTAMPTZ;
-- v11.4.6: admin TOTP 2FA + Google account link.
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_backup_hashes TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS google_sub TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS users_google_sub_idx ON users(google_sub) WHERE google_sub IS NOT NULL;

-- v11.4.5 performance indexes (also auto-migrated on boot).
CREATE INDEX IF NOT EXISTS shows_channel_sort_idx ON shows(channel_id, sort_order, created_at);
CREATE INDEX IF NOT EXISTS channel_members_user_idx ON channel_members(user_id, channel_id);
CREATE INDEX IF NOT EXISTS channels_owner_idx ON channels(owner_id);
CREATE INDEX IF NOT EXISTS channels_public_store_idx ON channels(is_public, hidden_from_store) WHERE is_public;
CREATE INDEX IF NOT EXISTS reminders_user_channel_idx ON reminders(user_id, channel_id);
CREATE INDEX IF NOT EXISTS playback_channel_idx ON playback_state(channel_id) WHERE channel_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS users_email_lower_idx ON users(lower(email));
