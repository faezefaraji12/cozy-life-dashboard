# Cozy Life OS — secure Notion bridge

This Worker is the private server-side bridge between the public GitHub Pages dashboard and the user's Notion workspace.

## Why this exists
The dashboard is static and public. A Notion integration token must never be placed in `index.html`, browser JavaScript, or any committed file. This Worker keeps the token server-side and requires a separate app password for dashboard requests.

## 1. Create a Notion integration
1. Open https://www.notion.so/profile/integrations and create an internal integration named **Cozy Life Dashboard**.
2. Copy its Internal Integration Secret. Do not paste it into ChatGPT, GitHub files, or a public document.
3. In Notion, open **Share** on each of these databases/pages and invite the integration:
   - 🌷 One-Page Daily Check-In
   - Daily Tasks
   - Monthly Snapshot
   - Finance Ledger
   - 📏 Body Measurements
   - Achievements
   - Level & Rewards
   - Category XP

## 2. Create the Cloudflare Worker
1. Sign in at https://dash.cloudflare.com/ and open **Workers & Pages**.
2. Create a Worker named `cozy-life-notion-api`.
3. Replace its starter code with the contents of `worker/index.js` from this repository and deploy.
4. Open **Settings → Variables and Secrets** and add two items of type **Secret**:
   - `NOTION_TOKEN`: the Notion Internal Integration Secret
   - `APP_PASSWORD`: create a long, unique password (at least 32 characters). Do not reuse your Notion token.
5. Deploy the Worker again after adding the secrets.

## 3. Verify
Open `https://YOUR-WORKER.workers.dev/api/health`. It should return:
`{"ok":true,"service":"cozy-life-notion-api"}`

The protected data endpoint is `/api/bootstrap`; it requires:
`Authorization: Bearer YOUR_APP_PASSWORD`

## API routes
- `GET /api/health` — public health check.
- `GET /api/bootstrap` — reads the eight allowlisted Notion data sources.
- `POST /api/pages` — creates a row in one of the allowlisted data sources. JSON body: `{"sourceKey":"tasks","properties":{...Notion properties...}}`.
- `PATCH /api/pages` — updates a page. JSON body: `{"pageId":"...","properties":{...Notion properties...}}`.

Allowed source keys: `habits`, `tasks`, `monthly`, `finance`, `body`, `achievements`, `levels`, `categoryXP`.

## Important
- Never commit secrets or put them in the static dashboard.
- The API password is required for every private read/write request.
- The Worker currently supplies the secure API layer. The dashboard UI still needs its connection settings and Notion-property mapping added before it can read/write live records.
- The API reads up to 300 newest rows per source per request. Historical data beyond that will need cursor-based loading.
