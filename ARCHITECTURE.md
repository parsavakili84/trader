# Autonomous AI Trader (AAT) v1.0.0 — Architecture

## Runtime Note
This workspace runs on **Node.js 22 / TypeScript / Express / React / Vite** with **Firebase Firestore** (server-side via `firebase-admin` + local JSON fallback). All AAT modules requested in the specification are implemented natively on this runtime so the entire application builds, tests, runs on port 3000 in AI Studio, and deploys cleanly to Render Free Tier without requiring a separate Python/FastAPI daemon.

> Existing **Market Radar** (technical/macro/ML scanner) and **AI Trading Arena** (multi-agent leveraged deep-RL competition) remain completely intact alongside **AAT v1.0.0**.

## Architectural Attribution
- **`PkLavc/Autotrader`**: Strict separation between forecasting (untrusted signal generator) and deterministic risk/portfolio construction, hard allocation/cash-reserve caps, validation gates aborting stale/corrupted data, and immutable accounting snapshots.
- **`HKUDS/AI-Trader`**: Decoupled service boundaries, agent lifecycle orchestration, anti-lookahead timestamp filtering on historical replay and news headlines, and standardized execution/health reporting.

## Module Layout
- `src/aat/types.ts` — Domain schema, config defaults, maturity states, ledger & model types.
- `src/aat/dataValidation.ts` — OHLCV integrity, duplicate/future rejection, gap detection, freshness gate.
- `src/aat/intelligence.ts` — Causal market regime classifier & abnormal volume detector.
- `src/aat/features.ts` — Strictly causal 20-feature extractor (`aat_feat_v1`) + Welford training-only z-score normalizer.
- `src/aat/models.ts` — CPU-only trainable **MLP `[20 → 32 → 16]`** (ReLU, AdamW, L2) with 3 heads (`Direction`, `Return`, `Risk`), **Online Linear SGD** baseline, and **LinUCB** contextual bandit.
- `src/aat/strategies.ts` — 5 approved spot-only strategies (`Momentum`, `Mean Reversion`, `Trend Following`, `Breakout`, `Volatility Adaptive`).
- `src/aat/riskAndLedger.ts` — Hard deterministic risk limits (spot long-only, zero leverage, max 15% allocation, min 20% cash reserve, max 0.5% risk/trade, 3% daily DD, 15% portfolio DD kill switch, fees + slippage) and reconcilable immutable ledger.
- `src/aat/engine.ts` — 23-step idempotent orchestrator, delayed horizon resolution (`1h`/`4h`/`24h`), maturity gate, reports, and deduplicated notifications.
- `server/aat/aatMarketData.ts` — Public read-only Binance Spot primary + Bybit Spot fallback + optional RSS headline baseline.
- `server/aat/aatStore.ts` — Compact 4-document server-side persistence adapter.
- `server/aat/aatService.ts` — Single-flight cycle mutex, lazy hydration, Email/Telegram relay.
- `server/aat/aatRoutes.ts` — Versioned `/api/v1/*` REST API protected by auth/CSRF and timing-safe `AAT_SCHEDULER_TOKEN`.
- `src/components/AatDashboardView.tsx` — 9-page institutional dark dashboard (EN LTR & FA RTL).

## Migration Path to Persistent Worker + PostgreSQL
Because `AatStore` and `fetchValidatedSpotSeries` are isolated behind clean interfaces, moving to a dedicated always-on worker and managed PostgreSQL requires only swapping `AatStore` for a PostgreSQL repository while keeping the entire `src/aat/*` quantitative engine, models, risk rules, and React frontend unchanged.
