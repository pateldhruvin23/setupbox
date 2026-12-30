# Load balancer / scaling — honest current state (v11.4.6)

## Today
- One Lightsail container (`setupbox-server`, Micro, scale 1, ~$10/mo,
  covered by AWS credits) behind Lightsail's own HTTPS endpoint, which
  already terminates TLS and routes to the container.
- v11.4.6 makes the code load-balancer-ready: `TRUST_PROXY` config,
  `/api/ping` (liveness, no DB), `/api/ready` (readiness: DB ready),
  `/api/health` (full report), graceful SIGTERM drain (stop new
  connections, close sockets, 10s cap), stateless JWT auth.

## What still pins us to ONE instance
- Socket.IO rooms, in-memory cache, rate-limit/PIN/2FA counters,
  promo mutex and background jobs are per-process. Two instances
  without shared state would split TV/remote rooms and double-run jobs.
- Fix when needed: Redis (e.g. Upstash free tier) + Socket.IO Redis
  adapter + shared cache/limits + sticky sessions. Deliberately NOT
  added now: extra service + failure modes for zero current benefit
  at Telnexa's size, and it must be tested against real Redis.

## Recommended order (cheapest first)
1. **Cloudflare free in front of your domain** (when you buy
   telnexa.co.uk): CDN cache for the frontend, WAF/bot protection,
   DDoS absorption. £0. This is the best "load balancer" for now.
   Then set `TRUST_PROXY=2`.
2. **Lightsail scale 2** (~$20/mo instead of $10): only together with
   the Redis work above. Do not just raise scale — realtime would break.
3. Managed load balancer (ALB etc.): real money + complexity, only at
   thousands of concurrent users. Not now.

Nothing has been scaled or bought. Costs above need your approval first.
