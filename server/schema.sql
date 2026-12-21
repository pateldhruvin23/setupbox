-- Set-top-box MVP schema (PostgreSQL)
-- Run: psql "$DATABASE_URL" -f server/schema.sql
-- The server also creates these tables on boot when DATABASE_URL is set
-- (CREATE TABLE IF NOT EXISTS), so this file is the readable reference.

CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  email         TEXT UNIQUE NOT NULL,
  name          TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin','user')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS channels (
  id          TEXT PRIMARY KEY,
  owner_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  share_code  TEXT UNIQUE NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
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
  start_time       TIMESTAMPTZ,          -- optional EPG/schedule slot
  duration_sec     INTEGER,              -- optional, for EPG later
  sort_order       INTEGER NOT NULL DEFAULT 0,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS shows_channel_idx ON shows(channel_id, sort_order);

-- A TV/browser screen. Created by /tv with a short pairing code,
-- then claimed by a logged-in phone/user.
CREATE TABLE IF NOT EXISTS tvs (
  id          TEXT PRIMARY KEY,
  owner_id    TEXT REFERENCES users(id) ON DELETE SET NULL,
  name        TEXT NOT NULL DEFAULT 'TV',
  pairing_code TEXT UNIQUE NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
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
  previous_channel_id TEXT REFERENCES channels(id) ON DELETE SET NULL,
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- If playback_state already existed before muted/previous_channel_id were
-- added, the server runs these automatically on boot (auto-migration).
-- They are also in neon-update.sql if you ever want to run them by hand:
ALTER TABLE playback_state ADD COLUMN IF NOT EXISTS muted BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE playback_state ADD COLUMN IF NOT EXISTS previous_channel_id TEXT REFERENCES channels(id) ON DELETE SET NULL;
