# Deployment Guide — Render Free Tier + GitHub Actions

## Honest Free-Tier Constraints
A free Render web service sleeps during inactivity and does **not** guarantee a permanent background worker or exact cron timing. AAT handles this honestly via:
1. Lightweight startup & lazy hydration (`<512 MB RAM`, CPU-only models).
2. External durable persistence (server-side Firestore `firebase-admin` — never rely on ephemeral container disk).
3. Idempotent scheduled invocation via `.github/workflows/aat-cycle.yml`.

## Required Environment Variables (Server Only — Never Commit Secrets)
- `SESSION_SECRET` — Strong random string for encrypted HttpOnly session cookies.
- `AAT_SCHEDULER_TOKEN` — Random string (`>= 16 chars`) authenticating `POST /api/v1/jobs/run-cycle`.
- `APP_ADMIN_USER`, `APP_ADMIN_EMAIL`, `APP_ADMIN_PASS`, `APP_ADMIN_APPROVAL_PASS` — Vault admin access.
- Optional alerts: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `NOTIFY_EMAIL`.

## GitHub Actions Setup
Add two repository secrets in GitHub Settings → Secrets and variables → Actions:
- `AAT_BASE_URL` (e.g., `https://your-service.onrender.com`)
- `AAT_SCHEDULER_TOKEN` (must match the Render env var)

## Health & Recovery Checks
- `GET /api/v1/health` — Public minimal status (no balances, no positions, no secrets).
- Repeating the same `X-Idempotency-Key` returns `SKIPPED_IDEMPOTENT` and never duplicates simulated orders.
- Overlapping requests return HTTP `409` while the single-flight lock is held.
