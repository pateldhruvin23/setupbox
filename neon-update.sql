-- OPTIONAL update for an EXISTING Neon database (v5: custom video
-- sources, store subscriptions,
-- screensaver, quality/restart, profile + email verification, plus the
-- earlier schedule/EPG, guest remote, themes, reminders, remote lock).
-- You do NOT need to run this: the server runs exactly these statements
-- automatically on boot (auto-migration). This file is only here if you
-- prefer to run it yourself in Neon's SQL Editor.
-- Safe to run more than once.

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
ALTER TABLE channels ADD COLUMN IF NOT EXISTS logo_url TEXT NOT NULL DEFAULT '';
ALTER TABLE channels ADD COLUMN IF NOT EXISTS is_public BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE channel_members ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'share';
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

-- YouTube auto-sync: follow a YouTube channel into a SetupBox channel.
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

-- v6.1 employees + per-feature permissions (also auto-migrated on boot)
ALTER TABLE users ADD COLUMN IF NOT EXISTS staff_permissions TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS staff_preset TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS staff_suspended BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_active_at TIMESTAMPTZ;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_role_check') THEN
    ALTER TABLE users DROP CONSTRAINT users_role_check;
  END IF;
  ALTER TABLE users ADD CONSTRAINT users_role_check
    CHECK (role IN ('super_admin','admin','employee','user'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
UPDATE users SET role = 'super_admin' WHERE role = 'admin';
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

-- v8.1 logo overlay + global settings (auto-migrated on boot too).
ALTER TABLE channels ADD COLUMN IF NOT EXISTS logo_overlay TEXT;
CREATE TABLE IF NOT EXISTS global_settings (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());

-- v9 premium/HR/face clock (auto-migrated on boot too; no manual SQL needed).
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

-- v10: AI auto-fill, uploader requests, remembered previous volume.
-- (Server auto-migrates on boot; this file is only a mirror.)
ALTER TABLE playback_state ADD COLUMN IF NOT EXISTS prev_volume INTEGER NOT NULL DEFAULT 50;
CREATE TABLE IF NOT EXISTS ai_autofill_rules (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS ai_batches (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS uploader_requests (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());

-- v10.1: subtitle files per show, AI link-check reports, title batches.
-- (Server auto-migrates on boot; this file is only a mirror.)
ALTER TABLE shows ADD COLUMN IF NOT EXISTS subtitle_url TEXT NOT NULL DEFAULT '';
ALTER TABLE shows ADD COLUMN IF NOT EXISTS subtitle_lang TEXT NOT NULL DEFAULT '';
CREATE TABLE IF NOT EXISTS ai_link_checks (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS ai_title_batches (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());

-- v10.2: aggregated analytics buckets carry their event count.
-- (Server auto-migrates on boot; this file is only a mirror.)
ALTER TABLE analytics_events ADD COLUMN IF NOT EXISTS event_count INTEGER NOT NULL DEFAULT 1;
