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
