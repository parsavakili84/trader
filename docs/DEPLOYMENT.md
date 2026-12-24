# Deployment Guide (Render, GitHub Actions & Windows Electron)

## Render Web Service (`render.yaml`)

- **Runtime**: Node.js 22 (`engines.node: ">=22.0.0 <23.0.0"`).
- **Build Command**: `npm ci && npm run build` (uses committed `package-lock.json`).
- **Start Command**: `node dist-server/server.cjs`.
- **Health Check Path**: `/api/v1/health/live` (pure liveness probe; zero DB I/O or trading side effects).
- **Required Production Secrets**:
  - `SESSION_SECRET` (minimum 32 characters; server fails closed on startup if weak/missing in production).
  - `FIREBASE_SERVICE_ACCOUNT_JSON` (or ADC credentials) for durable Firestore persistence.
  - `APP_ADMIN_EMAIL`, `APP_ADMIN_USER`, `APP_ADMIN_PASS`, `APP_ADMIN_APPROVAL_PASS`.
  - `AAT_SCHEDULER_TOKEN` (minimum 16 chars; recommended 32+ chars) and `AAT_SCHEDULER_ACCOUNT_IDS`.

## Scheduled Autonomous Cycles (`.github/workflows/aat-cycle.yml`)

- Configure repository secrets `AAT_BASE_URL` and `AAT_SCHEDULER_TOKEN`.
- The workflow wakes Render via `/api/v1/health/live`, checks `/api/v1/health/ready`, and calls `POST /api/v1/jobs/run-cycle` with an idempotency key. Any missing secret, readiness error, or non-2xx response fails the job loudly so failures are never silently masked.

## Continuous Integration (`.github/workflows/ci.yml`)

Runs on every push and pull request with Node 22: `npm ci` -> `npm run lint` -> `npm test` -> `npm run build`, verifying `dist/index.html`, `dist-server/server.cjs`, and `build/icon.png`.

## Windows Desktop Build (`.github/workflows/build-windows-exe.yml`)

Packages the signed/unsigned NSIS installer and Portable `.exe` on Node 22 with `build/icon.png` verified before packaging.
