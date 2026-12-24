# Market Radar + Autonomous AI Trader (AAT) — Architecture Audit

**Audit Date:** 2026-12-24  
**Scope:** Full-stack audit of Express + TypeScript backend (`server.ts`, `server/*`), React 19 + Vite frontend (`src/*`), quantitative & ML engines (`src/aat/*`, `src/quant/*`), persistence (`server/authStore.ts`, `server/aat/aatStore.ts`, `server/ml/mlStore.ts`), deployment (`render.yaml`, `.github/workflows/*`, `package.json`), and Electron packaging.

---

## 1. Executive Summary

Market Radar + Autonomous AI Trader (AAT) is a substantial, functioning research and **paper-trading-only** platform with real Binance/Yahoo public market feeds, an institutional-style AAT v2.0 desk engine, a multi-agent Trading Arena, an authenticated Express gateway, and Firebase Admin SDK / Firestore persistence.

However, a deep engineering audit identified **critical architectural, quantitative, persistence, security, and operational defects** that must be remediated before relying on long-running autonomous execution:

| Severity | Category | Concrete Defect Verified in Code | Primary Files |
|---|---|---|---|
| **CRITICAL** | Account Isolation | Single shared `AAT_OWNER_ID = "global_aat_v1"` and singleton `AatService.engine`; every authenticated user reads and mutates the same paper account, positions, settings, models, and journal. | `server/aat/aatStore.ts`, `server/aat/aatService.ts`, `server/aat/aatRoutes.ts` |
| **CRITICAL** | Storage Recovery | `AatService.ensureHydrated()` catches DB load errors and executes `finally { this.hydrated = true; }`, silently initializing a blank $10,000 account and overwriting persisted history on DB outage. | `server/aat/aatService.ts` |
| **CRITICAL** | Concurrency & Atomicity | Process-local `isCycleRunning` boolean; 4 unbundled `Promise.all` Firestore writes in `AatStore.save()` with no lease, fencing token, or optimistic state version. | `server/aat/aatStore.ts`, `server/aat/aatService.ts` |
| **CRITICAL** | Auth Security | Failed OTP verification computes `attempts = (loginReq.otpAttempts || 0) + 1` in memory without persisting it back to `store`, enabling unlimited brute-force guesses on 6-digit OTPs. | `server/authRoutes.ts` |
| **CRITICAL** | Temporal Integrity | `validateAndSanitizeBars()` does not exclude unfinished live candles (`closeTime > nowMs`); incomplete candles enter features, strategies, and online training. | `src/aat/dataValidation.ts` |
| **CRITICAL** | Look-Ahead Leakage | `prepareRealMarketSeries()` computes `volumeProfile = computeVolumeProfile(bars.slice(-160), 28)` once on the series tail and reuses it for all historical bar indices `idx < n - 1` in `encodeSingleBarFeatures()`. | `src/quant/arenaFeatureEncoder.ts` |
| **HIGH** | Market Data Fabrication | Yahoo Finance ingestion replaces missing/zero volume with hardcoded `100` (`v > 0 ? v : 100`). | `server.ts`, `server/arena/arenaService.ts` |
| **HIGH** | Session & Secret Hygiene | Sessions & approval tokens stored in process-local `Map` (lost on restart); `SESSION_SECRET` falls back to random bytes in production; hardcoded personal email default `"parsa.vakili84@gmail.com"` in `server/authRoutes.ts`. | `server/authRoutes.ts`, `server/authStore.ts` |
| **HIGH** | Execution Realism | Live paper fills default to decision candle `close` instead of executable L2 `bestAsk`/`bestBid` or explicit delay/next-open; SL gap-through not conservatively priced; trade journal mutates entries in place instead of append-only. | `src/aat/engine.ts`, `src/aat/riskAndLedger.ts`, `src/aat/deskAgents.ts` |
| **HIGH** | Build & CI/CD | Missing `package-lock.json` (`npm ci` fails on Render/CI); Node 20 vs Node 22 mismatch in `build-windows-exe.yml`; missing `build/icon.png` referenced by `electron-builder`; `/api/v1/health` triggers AAT/Arena side effects; `aat-cycle.yml` exits 0 when secrets are missing. | `package.json`, `render.yaml`, `.github/workflows/*`, `server.ts` |
| **MEDIUM** | ML Provenance & Claims | `arenaNeuralNet.ts` docstring claims `GAE (lambda=0.95)` while implementing 1-step TD advantage over PER; AAT online learning lacks explicit `trainedPredictionIds` deduplication and full dataset/provenance metadata on checkpoints. | `src/quant/arenaNeuralNet.ts`, `src/aat/models.ts`, `src/aat/engine.ts` |

---

## 2. Subsystem Architecture Inventory

1. **Web Server & Market Gateway (`server.ts`)**
   - Express server on port `3000` serving Vite dev middlewares (dev) or `dist/` static files (prod).
   - Market data endpoints: `/api/market-data`, `/api/historical-ohlcv`, `/api/orderbook`, `/api/macro`, `/api/candles`, `/api/health`.
   - Mounts Auth/Sync (`registerAuthAndSyncRoutes`), ML (`registerMlRoutes`), Arena (`registerArenaRoutes`), and AAT (`registerAatRoutes`).
2. **Authentication & Persistence (`server/authRoutes.ts`, `server/authSecurity.ts`, `server/authStore.ts`)**
   - Cookie-based sessions (`__Host-mr_session` / `mr_session`) with CSRF origin checks and optional 2-step OTP / second-password admin approval.
   - `AuthAndSyncStore` wraps Firebase Admin SDK Firestore (configured via `firebase-applet-config.json`, targeting named DB `firestoreDatabaseId`) with `.market-radar-store.json` local fallback.
   - `firestore.rules` correctly denies all direct client reads/writes (`allow read, write: if false`).
3. **Autonomous AI Trader (`src/aat/*`, `server/aat/*`)**
   - Pure-TS domain core (`engine.ts`, `dataValidation.ts`, `features.ts`, `models.ts`, `intelligence.ts`, `strategies.ts`, `strategiesV2.ts`, `riskAndLedger.ts`, `riskPortfolioV2.ts`, `marketContext.ts`, `deskAgents.ts`, `quantValidation.ts`).
   - Backend service (`aatService.ts`, `aatStore.ts`, `aatMarketData.ts`, `aatRoutes.ts`) exposing `/api/v1/*`.
   - Frontend dashboard (`src/components/AatDashboardView.tsx`, `src/components/AatDeskPanels.tsx`, `src/lib/aatApi.ts`).
4. **Legacy Market Radar, ML Pipeline & Trading Arena (`src/quant/*`, `server/ml/*`, `server/arena/*`)**
   - Preserved intact; targeted anti-leakage, volume fabrication, and accurate documentation fixes applied without breaking existing UI or tests.

---

## 3. Preservation Commitments

All remediation changes preserve:
- Existing Market Radar overview, chart, verdict, macro panel, Persian RTL interface, and multi-asset scanner.
- Existing ML Pipeline (`src/quant/mlPipeline.ts`, `server/ml/*`) and Trading Arena (`src/quant/arenaEngine.ts`, `server/arena/*`).
- Existing AAT v2.0 Institutional Desk views and APIs (`/api/v1/desk*`), upgraded with strict per-user isolation, fail-closed recovery, accurate provenance, and append-only accounting.
- Non-destructive migration path from legacy `global_aat_v1` data without resetting or deleting prior history.
