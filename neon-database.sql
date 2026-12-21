-- Set-top-box schema (PostgreSQL, v3: schedule/EPG, guest remote, store,
-- themes, reminders, quality, remote lock)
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
  role          TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin','user')),
  theme         TEXT,                   -- JSON string, e.g. {"mode":"dark","accent":"violet"}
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
  PRIMARY KEY (channel_id, user_id)
);

CREATE TABLE IF NOT EXISTS shows (
  id               TEXT PRIMARY KEY,
  channel_id       TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  title            TEXT NOT NULL,
  youtube_video_id TEXT NOT NULL,
  youtube_url      TEXT NOT NULL DEFAULT '',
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
  quality    TEXT NOT NULL DEFAULT 'auto',  -- auto|360|480|720|1080
  guide_on   BOOLEAN NOT NULL DEFAULT false,
  last_actor_name TEXT,
  last_action     TEXT,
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
ALTER TABLE channels ADD COLUMN IF NOT EXISTS channel_number INTEGER;
ALTER TABLE channels ADD COLUMN IF NOT EXISTS logo_url TEXT NOT NULL DEFAULT '';
ALTER TABLE channels ADD COLUMN IF NOT EXISTS is_public BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE shows ADD COLUMN IF NOT EXISTS schedule_time TEXT;
ALTER TABLE tvs ADD COLUMN IF NOT EXISTS remote_locked BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE playback_state ADD COLUMN IF NOT EXISTS muted BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE playback_state ADD COLUMN IF NOT EXISTS previous_channel_id TEXT REFERENCES channels(id) ON DELETE SET NULL;
ALTER TABLE playback_state ADD COLUMN IF NOT EXISTS quality TEXT NOT NULL DEFAULT 'auto';
ALTER TABLE playback_state ADD COLUMN IF NOT EXISTS guide_on BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE playback_state ADD COLUMN IF NOT EXISTS last_actor_name TEXT;
ALTER TABLE playback_state ADD COLUMN IF NOT EXISTS last_action TEXT;
CREATE INDEX IF NOT EXISTS channels_public_idx ON channels(is_public) WHERE is_public;
CREATE INDEX IF NOT EXISTS reminders_user_idx ON reminders(user_id);
