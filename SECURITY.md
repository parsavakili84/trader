# Security & Safety Invariants — Autonomous AI Trader (AAT) v1.0.0

## Strictly Paper Trading Only
- **ZERO** brokerage integrations, exchange API keys, withdrawal capabilities, or live order endpoints exist anywhere in the codebase.
- **ZERO** shorting, margin, or leverage is permitted inside AAT (`allowShortPositions: false`, `allowLeverage: false`, `allowMargin: false`, `allowRealOrders: false` are hardlocked in `sanitizeAatConfig`).
- AI models cannot override deterministic risk limits (`validateProposedSpotOrder` runs independently after signal generation).

## API & Secret Protection
- `/api/v1/health` returns minimal public status only (never exposes account balances, positions, trades, or secrets).
- All dashboard endpoints require authenticated HttpOnly session cookies (`requireFullAuth`).
- All browser-initiated mutating `POST` routes require CSRF origin validation (`requireCsrfOrigin`).
- `POST /api/v1/jobs/run-cycle` validates `AAT_SCHEDULER_TOKEN` using `crypto.timingSafeEqual` and rejects replayed `X-Idempotency-Key` values.
- `firestore.rules` denies all direct client reads/writes; all persistence is executed server-side.
- Telegram bot tokens, SMTP passwords, and scheduler tokens live strictly in server environment variables (`process.env`).

## Research Disclaimer
All trades, metrics, and maturity states produced by AAT are simulated research outputs based on public market data. Past simulated results do **not** guarantee future returns.
