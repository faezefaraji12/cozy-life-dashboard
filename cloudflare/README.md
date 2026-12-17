# Cozy Life cloud storage (Cloudflare Worker + D1)

This folder contains the independent backend that replaces the old Notion-backed Worker API. It keeps the dashboard's existing data format so the UI can be migrated without redesigning the dashboard.

## Important
- Do not paste passwords, API tokens, or Cloudflare secrets into chat or GitHub.
- The current dashboard remains connected to the old Worker until the cutover is completed.
- The migration endpoint imports the full backup only once and refuses to overwrite an existing import.
- The Worker stores a password hash (PBKDF2), not the password. Login sessions are random bearer tokens stored hashed in D1.

## D1 setup
1. In Cloudflare, create a D1 database named `cozy-life-db`.
2. Open the database's Console and run the complete contents of `schema.sql`.
3. Open the existing Worker named `cozy-life-notion-api` (keep its current workers.dev URL).
4. Replace its script with `worker.js`.
5. Add a D1 binding named `DB` pointing to `cozy-life-db`.
6. Deploy the Worker. Do not delete the old Worker before the new one is deployed and tested.

## API
- `GET /api/status` — reports whether password setup is required.
- `POST /api/setup` — one-time password setup; password must be at least 12 characters.
- `POST /api/login` — creates a 30-day session.
- `POST /api/logout` — revokes the current session.
- `GET /api/state`, `PUT /api/state`, `DELETE /api/state?key=...` — cloud key/value storage for `cozy-*` dashboard data.
- `POST /api/import` — one-time import of the full JSON backup.
- `GET /api/bootstrap`, `POST /api/daily-task`, `POST /api/reset-day`, `POST /api/daily-checkin`, `POST/PATCH /api/pages` — compatibility API for the dashboard's former Notion-backed panels.

The browser client must be updated to use the new session token and state endpoints before this Worker is considered live.
