# Environment Variables Reference

| Variable | Required In Prod | Default | Purpose |
| --- | --- | --- | --- |
| `NODE_ENV` | Yes (`production`) | `development` | Enables production fail-closed checks (`SESSION_SECRET`, Firestore durability, HSTS). |
| `PORT` | No | `3000` | HTTP server port. |
| `HOST` | No | `0.0.0.0` | Bind host address. |
| `APP_URL` | Recommended | — | Allowed origin for credentialed CORS & CSRF origin checks. |
| `SESSION_SECRET` | **Yes (>=32 chars)** | Dev fallback | HMAC signing key for session cookies. Production refuses startup if missing/short. |
| `APP_ADMIN_USER` | Recommended | — | Initial admin username. |
| `APP_ADMIN_EMAIL` | **Yes (for OTP email)** | — | Admin email receiving login approval requests. No hardcoded fallback. |
| `APP_ADMIN_PASS` | Recommended | — | Initial admin login password. |
| `APP_ADMIN_APPROVAL_PASS` | Recommended | — | Secondary admin approval password. |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | **Yes (for durability)** | — | Firebase Admin SDK service account JSON for Firestore persistence. |
| `AAT_ALLOW_EPHEMERAL_FALLBACK` | No | `0` | Set to `1` ONLY to explicitly accept non-durable local JSON in production. |
| `AAT_SCHEDULER_TOKEN` | Yes (for cron) | — | Bearer token (`>=16` chars, timing-safe verified) for `POST /api/v1/jobs/run-cycle`. |
| `AAT_SCHEDULER_ACCOUNT_IDS` | Yes (for cron) | — | Comma-separated explicit user/account IDs eligible for scheduled cycles. |
| `AAT_SINGLE_OWNER_ACCOUNT_ID` | Optional | — | Single-owner fallback when `AAT_SCHEDULER_ACCOUNT_IDS` is empty. |
| `GEMINI_API_KEY` | Optional | — | Server-side key for read-only `/api/briefing` summaries. |
| `GEMINI_MODEL` | Optional | `gemini-helium` | Gemini model alias for `/api/briefing`. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `NOTIFY_EMAIL` | Optional | — | SMTP relay for admin OTP approval emails and AAT alerts. |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | Optional | — | Telegram notifications for AAT alerts. |
