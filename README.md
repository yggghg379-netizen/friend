# PINKORI Friend

Standalone Friends and in-app notification API for PINKORI.

## Vercel environment variables

Add these to the Vercel project connected to this repository:

- `PINKORI_KV_REST_API_URL` — the existing Upstash Redis REST URL used by PINKORI ID.
- `PINKORI_KV_REST_API_TOKEN` — the matching Upstash Redis REST token.
- `PINKORI_WEB_CLIENT_ORIGIN` — `https://pinkori.vercel.app`
- `PINKORI_MOBILE_CLIENT_ORIGIN` — `https://pinkori-mobile-client.vercel.app`
- `PINKORI_STUDIO_ORIGIN` — `https://pinkoristudio.vercel.app`

Use the same Redis database as PINKORI ID. Do not create a new database for this service: account records and API sessions are shared there.

## Endpoints

- `GET /api/health` — service and Redis health check.
- `POST /api/friends` — authenticated Friends and notification actions. Requires `Authorization: Bearer <PINKORI API token>`.

Supported actions:

- `search`, `send`, `list`, `respond`, `remove`
- `notifications`, `markNotificationRead`, `markAllNotificationsRead`, `clearNotifications`
- `getNotificationSettings`, `updateNotificationSettings`

Notification settings currently cover incoming friend requests and accepted friend requests. Notifications are stored in Redis and are scoped to the authenticated PINKORI account.

## Authentication

This service does not create accounts or perform Discord OAuth. It validates the PINKORI API token against the existing `pinkori:api-session:<sha256(token)>` Redis record created by PINKORI ID.

The browser clients must call this service from an allowed origin. Never expose the Upstash credentials in browser code.
