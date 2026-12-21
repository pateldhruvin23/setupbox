-- OPTIONAL update for an EXISTING Neon database.
-- You do NOT need to run this: the server adds these two columns
-- automatically on boot (auto-migration). This file is only here
-- if you prefer to run it yourself in Neon's SQL Editor.
-- Safe to run more than once.

ALTER TABLE playback_state ADD COLUMN IF NOT EXISTS muted BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE playback_state ADD COLUMN IF NOT EXISTS previous_channel_id TEXT REFERENCES channels(id) ON DELETE SET NULL;
