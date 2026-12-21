-- Run this in Neon's SQL Editor AFTER neon-database.sql (the tables).
-- It creates the demo admin login + one demo channel/show, so
-- demo@example.com / demo1234 works with Neon too (not just demo mode).
-- Safe to run more than once. Delete the demo user before going public.

INSERT INTO users (id, email, name, password_hash, role)
VALUES (
  'demo-user-1',
  'demo@example.com',
  'Demo',
  '$2b$10$.moK9.1MZFM0NzeJUXdjd.IZfzhCpAN0ecl25dKeaIXik/STOmXNK',
  'admin'
)
ON CONFLICT (email) DO NOTHING;

INSERT INTO channels (id, owner_id, name, description, share_code)
VALUES (
  'demo-channel-1',
  'demo-user-1',
  'Demo Channel',
  'Edit or delete me in /admin',
  'DEMO1234'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO channel_members (channel_id, user_id, role)
VALUES ('demo-channel-1', 'demo-user-1', 'owner')
ON CONFLICT DO NOTHING;

INSERT INTO shows (id, channel_id, title, youtube_video_id, youtube_url, sort_order)
VALUES (
  'demo-show-1',
  'demo-channel-1',
  'Demo video — replace with your own YouTube link',
  'aqz-KE-bpKQ',
  'https://www.youtube.com/watch?v=aqz-KE-bpKQ',
  0
)
ON CONFLICT (id) DO NOTHING;
