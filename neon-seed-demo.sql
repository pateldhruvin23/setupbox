-- Run this in Neon's SQL Editor AFTER neon-database.sql (the tables).
-- It creates the demo admin login + demo channels/shows, so
-- demo@example.com / demo1234 works with Neon too (not just demo mode).
-- Safe to run more than once. Delete the demo user before going public.

INSERT INTO users (id, email, name, password_hash, role, theme)
VALUES (
  'demo-user-1',
  'demo@example.com',
  'Demo',
  '$2b$10$.moK9.1MZFM0NzeJUXdjd.IZfzhCpAN0ecl25dKeaIXik/STOmXNK',
  'admin',
  '{"mode":"dark","accent":"violet"}'
)
ON CONFLICT (email) DO NOTHING;

INSERT INTO channels (id, owner_id, name, description, share_code, channel_number, logo_url, is_public)
VALUES
  ('demo-channel-1', 'demo-user-1', 'Demo Channel', 'Edit or delete me in /admin', 'DEMO1234',
   101, 'https://picsum.photos/seed/setupbox101/200/200', true),
  ('demo-channel-2', 'demo-user-1', 'Music', 'Demo music channel', 'DEMOMUS1',
   102, 'https://picsum.photos/seed/setupbox102/200/200', false),
  ('demo-channel-3', 'demo-user-1', 'Kids', 'Demo kids channel', 'DEMOKID1',
   103, 'https://picsum.photos/seed/setupbox103/200/200', false)
ON CONFLICT (id) DO NOTHING;

INSERT INTO channel_members (channel_id, user_id, role)
VALUES
  ('demo-channel-1', 'demo-user-1', 'owner'),
  ('demo-channel-2', 'demo-user-1', 'owner'),
  ('demo-channel-3', 'demo-user-1', 'owner')
ON CONFLICT DO NOTHING;

INSERT INTO shows (id, channel_id, title, youtube_video_id, youtube_url, schedule_time, duration_sec, sort_order)
VALUES
  ('demo-show-1', 'demo-channel-1', 'Morning demo video', 'aqz-KE-bpKQ',
   'https://www.youtube.com/watch?v=aqz-KE-bpKQ', '06:00', 1800, 0),
  ('demo-show-2', 'demo-channel-1', 'YouTube Developers demo', 'M7lc1UVf-VE',
   'https://www.youtube.com/watch?v=M7lc1UVf-VE', '09:00', 1800, 1),
  ('demo-show-3', 'demo-channel-1', 'Nature documentary clip', 'LXb3EKWsInQ',
   'https://www.youtube.com/watch?v=LXb3EKWsInQ', '12:00', 1800, 2),
  ('demo-show-4', 'demo-channel-1', 'Afternoon demo video', 'aqz-KE-bpKQ',
   'https://www.youtube.com/watch?v=aqz-KE-bpKQ', '15:00', 1800, 3),
  ('demo-show-5', 'demo-channel-1', 'Evening nature', 'LXb3EKWsInQ',
   'https://www.youtube.com/watch?v=LXb3EKWsInQ', '18:00', 1800, 4),
  ('demo-show-6', 'demo-channel-1', 'Late demo video', 'aqz-KE-bpKQ',
   'https://www.youtube.com/watch?v=aqz-KE-bpKQ', '21:00', 1800, 5),
  ('demo-show-7', 'demo-channel-2', 'Lo-fi beats to relax to', 'jfKfPfyJRdk',
   'https://www.youtube.com/watch?v=jfKfPfyJRdk', '07:00', 1800, 0),
  ('demo-show-8', 'demo-channel-2', 'Classic music video', 'dQw4w9WgXcQ',
   'https://www.youtube.com/watch?v=dQw4w9WgXcQ', '10:00', 1800, 1),
  ('demo-show-9', 'demo-channel-2', 'Evening lo-fi', 'jfKfPfyJRdk',
   'https://www.youtube.com/watch?v=jfKfPfyJRdk', '19:00', 1800, 2),
  ('demo-show-10', 'demo-channel-3', 'Cartoon time', 'aqz-KE-bpKQ',
   'https://www.youtube.com/watch?v=aqz-KE-bpKQ', '08:00', 1800, 0),
  ('demo-show-11', 'demo-channel-3', 'Sing-along songs', 'M7lc1UVf-VE',
   'https://www.youtube.com/watch?v=M7lc1UVf-VE', '11:00', 1800, 1),
  ('demo-show-12', 'demo-channel-3', 'Nature for kids', 'LXb3EKWsInQ',
   'https://www.youtube.com/watch?v=LXb3EKWsInQ', '16:00', 1800, 2)
ON CONFLICT (id) DO NOTHING;
