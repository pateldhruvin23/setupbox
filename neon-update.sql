-- OPTIONAL update for an EXISTING Neon database (v3: schedule/EPG, guest
-- remote, channel store, themes, reminders, quality, remote lock).
-- You do NOT need to run this: the server runs exactly these statements
-- automatically on boot (auto-migration). This file is only here if you
-- prefer to run it yourself in Neon's SQL Editor.
-- Safe to run more than once.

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
