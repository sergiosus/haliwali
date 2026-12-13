# Jitsi Meet — private rooms via JWT

## Current state (audit finding JIT-1, HIGH)

Production runs `jitsi/*:unstable` with `ENABLE_AUTH=0`, `ENABLE_GUESTS=1` and
prosody `authentication = "jitsi-anonymous"`. Anyone can open
`https://meet.haliwali.ru/<room>` — including guessed `Haliwali-<chatId>`
rooms — and join or eavesdrop on calls.

## Implemented application-side support (this repo)

- `app/lib/serverJitsiJwt.ts` — HS256 JWT signing (node:crypto, no new deps).
- `app/api/calls/jitsi-token/route.ts` — `POST {callId}`; requires session,
  rejects moderation-blocked users, enforces call participant + state +
  pending-TTL server-side; derives the room from the stored call record.
- `app/components/WebRtcCallModal.tsx` — fetches the token before loading
  the Jitsi iframe API; passes `jwt` to `JitsiMeetExternalAPI`.
- Env: `JITSI_JWT_APP_SECRET` (required to enable), `JITSI_JWT_APP_ID`,
  `JITSI_JWT_AUDIENCE`, `JITSI_JWT_TTL_SECONDS`.

## Rollout (see `jitsi-jwt.env.example` for the exact env block)

1. Deploy app with `JITSI_JWT_APP_SECRET` **unset** → `enabled:false`,
   anonymous joins continue (zero behavior change).
2. Apply `docker-compose.override.yml` (localhost port bindings + limits)
   and set Jitsi JWT envs; set the same `JITSI_JWT_APP_SECRET` on the app;
   restart both in one maintenance window.
3. Verify: anonymous `https://meet.haliwali.ru/TestRoom` must now fail;
   an authorized in-app call must connect.

## Verify installed Jitsi version before pinning

```sh
ssh root@<vps> 'docker inspect docker-jitsi-meet_web_1 --format "{{.Config.Image}}"'
ssh root@<vps> 'docker exec docker-jitsi-meet_web_1 cat /usr/share/jitsi-meet/interface_config.js | head -5'
```

Choose the closest `stable-*` tag on Docker Hub (`jitsi/web`,
`jitsi/prosody`, `jitsi/jicofo`, `jitsi/jvb`) that is >= the running
`unstable` build, and replace `STABLE_TAG_HERE` in the override file.
JWT env names (`JWT_APP_ID`, `JWT_APP_SECRET`, `JWT_ACCEPTED_ISSUERS`,
`JWT_ACCEPTED_AUDIENCES`) are stable across recent docker-jitsi-meet
releases; confirm against the running version's `env.example` in
`/opt/docker-jitsi-meet/` before applying.
