## Email Intelligence App (IMAP/ES + RAG) — Project Overview

This repository contains a full‑stack take‑home project that indexes emails into Elasticsearch, adds lightweight intent classification, exposes a simple REST API, and ships a small React UI for exploring/searching messages. I extended the original IMAP‑only brief to support a Mailtrap API ingestion mode so the app can run end‑to‑end without needing real IMAP credentials.

### What I built and why it matters

- Backend (TypeScript, Express):
  - Streams messages from IMAP using `imapflow` and indexes them into Elasticsearch.
  - Adds a Mailtrap API mode so the system is demo‑able without IMAP (polls Testing Inbox API, maps to email docs, reuses the same pipeline).
  - Classifies messages into labels like “Interested”, “Meeting Booked”, “Spam”, etc., using transparent regex rules with an LLM fallback.
  - Sends Slack/Webhook notifications for high‑value intents.
- Frontend (React + Vite + Tailwind):
  - Minimal, fast UI to search and browse emails and labels.
  - Proxies to the backend at `/api` during development.

The key engineering goal was to make the ingestion path resilient, diagnosable, and runnable in multiple environments (real IMAP or Mailtrap). To that end I added input validation, normalization, and richer logs around the IMAP client, and a clean integration for Mailtrap’s Testing API.

---

## Architecture

```
frontend (Vite/React)
  ↕ REST
backend (Express/TypeScript)
  ├─ IMAP path (ImapFlow) → index → classify → notify
  └─ Mailtrap path (HTTP polling) → index → classify → notify

Elasticsearch (emails index)
```

Core backend modules (in `backend/src`):

- `app.ts`: Express server, account loading, Mailtrap polling bootstrap, REST endpoints.
- `imapManager.ts`: manages IMAP connections, reconnection with backoff, IDLE fetch loop.
- `esClient.ts`: ES index management, CRUD, label updates.
- `classifier.ts`: rule‑based intent classification with optional LLM fallback.
- `integrations/`: `slack.ts`, `webhook.ts`, and new `mailtrap.ts` (Testing Inbox client).
- `syncWorker.ts`: backfill support.
- `utils/text.ts`: safe html→text.

Data model (see `models.ts`): `EmailDocument` mirrors what we index to ES (subject, addresses, date, text/html, attachments, labels, webhook flag).

---

## What I changed (highlights)

### 1) TLS robustness for IMAP

- Normalized `port/secure` pairs inside `ImapManager.connect`:
  - `993 ⇒ secure=true`, `143 ⇒ secure=false`.
- Enriched logs on connect/reconnect to include `host/port/secure` for quicker diagnosis.
- Validated suspicious configs when loading `IMAP_ACCOUNTS_JSON` and flagged SMTP‑looking hosts.

Why: The most common cause of TLS errors in IMAP is port/secure mismatch or using SMTP hosts for IMAP. The normalization + logs make this obvious and self‑healing.

### 2) Mailtrap API ingestion mode

- New `integrations/mailtrap.ts`:
  - `fetchMailtrapMessages` lists recent emails from Testing Inbox.
  - `fetchMailtrapBody` fetches HTML/text bodies.
- `app.ts` detects Mailtrap mode and starts a 15s poller that:
  - Maps Mailtrap messages into `EmailDocument`.
  - Indexes them and runs the same classification + webhook path as IMAP.

Why: Many candidates don’t have IMAP credentials handy. This enables an entirely self‑contained demo with a Mailtrap Testing Inbox.

### 3) Developer experience improvements

- Added warnings and error messages that clearly explain why a connection fails (e.g., SMTP host for IMAP, DNS failures).
- Provided `.env` guidance (see below) for both IMAP and Mailtrap.

---

## Running the project

Prereqs:

- Node 18+
- Elasticsearch 8.x running locally (default settings). You can also point to a remote ES by configuring `ELASTICSEARCH_URL` and credentials if your environment uses them (see `esClient.ts`).

### Option A — Mailtrap mode (no IMAP required)

1. Create a Testing Inbox in Mailtrap, get:
   - Account ID
   - Inbox ID
   - API Token
2. In `backend/.env` set:

```
USE_MAILTRAP_API=true
MAILTRAP_API_TOKEN=<token>
MAILTRAP_ACCOUNT_ID=<account_id>
MAILTRAP_INBOX_ID=<inbox_id>
MAILTRAP_BASE_URL=https://sandbox.api.mailtrap.io

# IMAP_ACCOUNTS_JSON can remain your existing SMTP entries; Mailtrap mode skips IMAP entirely
IMAP_ACCOUNTS_JSON=[{"id":"acct1","host":"sandbox.smtp.mailtrap.io","port":25,"secure":true,"user":"...","pass":"..."}]
```

3. Start backend from `backend/`:

```
npm run dev
```

4. Start frontend from `frontend/`:

```
npm run dev
```

5. Open `http://localhost:5173` and search/browse. New Mailtrap emails will appear within ~15s of arrival.

### Option B — Real IMAP

1. Provide valid IMAP accounts in `backend/.env`:

```
IMAP_ACCOUNTS_JSON=[
  {"id":"acct1","host":"imap.gmail.com","port":993,"secure":true,"user":"you@gmail.com","pass":"<app-password>"}
]
```

2. Start backend and frontend as above.

Notes:

- Gmail typically requires an App Password (2FA enabled).
- Outlook 365 uses `outlook.office365.com:993` and may require OAuth depending on your tenant; this project assumes basic auth for simplicity.

---

## API quick reference

- `GET /api/status` — lists account connection status.
- `GET /api/emails?q=...&account=...&folder=...&fromDate=...&toDate=...` — search messages.
- `GET /api/emails/:id` — fetch a single message by id.
- `GET /api/labels` — returns supported labels and examples.
- `POST /api/emails/:id/label` — manually set a label.
- `POST /api/sync/:accountId` — backfill from IMAP for the past 30 days (IMAP mode only).
- `POST /api/rag/ingest` / `POST /api/rag/query` — RAG endpoints (basic scaffolding for enrichment and semantic queries).

Elasticsearch

- Ensures an `emails` index on startup; see `esClient.ts` for mappings/ops.

---

## Classification

- Rule‑based patterns target phrases for:
  - Interested, Meeting Booked, Not Interested, Spam, Out of Office.
- A compact confidence calculation gates results; if below threshold, falls back to an LLM call (OpenRouter) when configured via env.
- All classification output is stored back to ES; “Interested” can trigger Slack/Webhook notifications.

Env (optional):

```
LLM_API_URL=https://openrouter.ai/api/v1/chat/completions
OPENROUTER_API_KEY=
LLM_MODEL=openai/gpt-oss-20b:free
```

---

## Troubleshooting

- DNS/ENOTFOUND: Verify hostnames (especially when testing IMAP). Mailtrap SMTP hosts are not valid IMAP servers.
- TLS errors: If you see `ERR_SSL_WRONG_VERSION_NUMBER`, it’s usually a port/secure mismatch; normalization should fix 143/993 pairs, but confirm your host is an IMAP server.
- Nothing shows in the UI (Mailtrap mode): Ensure `MAILTRAP_ACCOUNT_ID`, `MAILTRAP_INBOX_ID`, and `MAILTRAP_API_TOKEN` are set, and that new emails are actually arriving in the Testing Inbox.
- Frontend start error about `@vitejs/plugin-react`: run `npm i -D @vitejs/plugin-react` in `frontend/`.

---

## Design choices (for reviewers)

- Clear separation of ingestion (IMAP/Mailtrap) from indexing/classification: both paths share downstream logic, making the system easy to extend (e.g., add POP3 or Gmail API).
- Resilience and observability: reconnection/backoff, normalization, and structured logs help diagnose real‑world mail stack issues quickly.
- Pragmatic classification: simple, explainable rules first; only call an LLM when needed. Easy to test, cheap to run.
- Small but cohesive UI to validate end‑to‑end behavior without over‑engineering the frontend.

Tradeoffs:

- Basic auth for IMAP for simplicity; OAuth would be required for production Gmail/Outlook.
- Polling for Mailtrap instead of webhooks; keeps infra simple for a take‑home.

---

## What I’d do next with more time

- OAuth2 and token refresh for Gmail/Outlook.
- Provider‑specific fetchers (Gmail API, Outlook Graph) with delta sync.
- Background job queue for classification and webhook delivery retries.
- CI pipeline with unit/integration tests against a containerized GreenMail and Elasticsearch.
- Richer UI: facets by label/account/date, preview with HTML rendering and safe sanitization.

---

## Repo layout

```
backend/
  src/
    app.ts
    imapManager.ts
    esClient.ts
    classifier.ts
    integrations/
      mailtrap.ts
      slack.ts
      webhook.ts
    ...
frontend/
  src/
    App.tsx
    main.tsx
    index.css
```

If you have any questions, I’m happy to walk through the code live and discuss design tradeoffs.
