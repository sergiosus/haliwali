# Nginx configuration — haliwali.ru (non-Jitsi scope)

These are **candidate** configs verified against the application code —
not yet applied to production.

## Files

| File | Target on server | Purpose |
|---|---|---|
| `haliwali.ru.conf` | `/etc/nginx/sites-available/haliwali.ru` | app vhost: 13m body limit, timeouts, security headers, XFF contract |
| `meet.haliwali.ru.conf` | `/etc/nginx/sites-available/meet.haliwali.ru` | Jitsi vhost (headers/websocket map only — port binding is a separate Jitsi task, out of scope) |
| `nginx-hardening.conf` | `/etc/nginx/nginx.conf` (http block) | `server_tokens off` + `$connection_upgrade` map |

## Verified against app code

- **X-Forwarded-For**: `app/lib/serverAbuse.ts` `extractIp()` reads the
  **last** XFF entry; `$proxy_add_x_forwarded_for` appends the real TCP
  peer last → client-injected leftmost entries cannot spoof the IP.
  Requires `TRUST_FORWARDED_HEADERS=true` in `.env.production`
  (production default is distrust → all clients share one bucket).
- **Body size**: largest app body is `POST /api/chat/upload` —
  `CHAT_UPLOAD_MAX_BYTES` = 10 MB + `UPLOAD_BODY_OVERHEAD_BYTES` 256 KB
  ≈ 10.3 MB (`app/lib/chatUploadConstraints.ts`,
  `app/lib/serverUploadGuard.ts`). Listing photos: 5 MB + overhead.
  `client_max_body_size 13m` covers both with headroom; the nginx
  default of 1m currently breaks chat uploads >1 MB.
- **Security headers are app-owned**: `next.config.ts` already sends CSP,
  `X-Frame-Options: SAMEORIGIN`, `Permissions-Policy` (with explicit
  `meet.haliwali.ru` mic/camera delegation), `Referrer-Policy`,
  `X-Content-Type-Options`. The vhost deliberately does NOT `add_header`
  these — duplicate `Permissions-Policy` headers intersect and the
  stricter nginx value would break Jitsi A/V. `server_tokens off` in
  nginx.conf hides the version.

## Install (non-destructive order)

```sh
# 1. Backup current configs
cp /etc/nginx/sites-available/haliwali.ru /root/haliwali.ru.nginx.bak
cp /etc/nginx/sites-available/meet.haliwali.ru /root/meet.haliwali.ru.nginx.bak
cp /etc/nginx/nginx.conf /root/nginx.conf.bak

# 2. Install files
install -m644 deploy/nginx/haliwali.ru.conf /etc/nginx/sites-available/haliwali.ru
install -m644 deploy/nginx/meet.haliwali.ru.conf /etc/nginx/sites-available/meet.haliwali.ru
# Add the two directives from nginx-hardening.conf into the http {} block
# of /etc/nginx/nginx.conf (server_tokens off; + map $http_upgrade ...).

# 3. Validate + graceful reload (zero downtime)
nginx -t && systemctl reload nginx

# 4. Smoke tests
curl -sI https://haliwali.ru/ | grep -iE "server:|x-frame|x-content|permissions"
curl -sI https://meet.haliwali.ru/ | grep -iE "content-security|x-content"
# Upload test: send a >1 MB file through the app's chat upload and confirm
# it reaches the app (no nginx 413).
```

## Rollback

```sh
cp /root/haliwali.ru.nginx.bak /etc/nginx/sites-available/haliwali.ru
cp /root/meet.haliwali.ru.nginx.bak /etc/nginx/sites-available/meet.haliwali.ru
cp /root/nginx.conf.bak /etc/nginx/nginx.conf
nginx -t && systemctl reload nginx
```

## Notes / caveats

- `meet.haliwali.ru.conf` assumes Jitsi stays reachable at
  `https://127.0.0.1:8443` — unchanged by this scope. Jitsi port
  binding changes are explicitly out of scope.
- If `TRUST_FORWARDED_HEADERS` is not `true` in production env, IP rate
  limits fall back to a single shared bucket (safe, coarse) — verify
  the env var during deployment.
