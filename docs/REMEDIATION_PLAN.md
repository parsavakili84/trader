# Phased Remediation Plan

This plan sequences all corrective engineering work from highest-risk safety, isolation, and persistence fixes down to CI/CD, observability, comprehensive testing, and documentation — preserving all working Market Radar, ML Pipeline, Arena, and AAT features.

## Phase 0 — Architecture, Safety & Quantitative Audit (Completed)
- Inspect backend, frontend, quant/ML, persistence, auth, CI/CD, and Electron configuration.
- Publish `docs/ARCHITECTURE_AUDIT.md`, `docs/SECURITY_AND_SAFETY_INVARIANTS.md`, `docs/QUANTITATIVE_INTEGRITY.md`, and `docs/REMEDIATION_PLAN.md`.

## Phase 1 — Account Isolation, Locking, Atomic Persistence & Safe Recovery
- Replace `global_aat_v1` singleton with per-user server-derived `accountId` across `AatStore`, `AatService`, and `aatRoutes.ts`.
- Add bounded per-account LRU engine registry in `AatService` and explicit paper-only invariant guards.
- Implement explicit `AatRecoveryState` (`UNINITIALIZED | RECOVERING | READY | DEGRADED | RECOVERY_REQUIRED | STORAGE_UNAVAILABLE`) and remove the unsafe `finally { this.hydrated = true; }` blank-account fallback.
- Add durable per-account cycle lease (`acquireLease`, `renewLease`, `releaseLease`) with fencing tokens, optimistic `stateVersion`, and checksum-verified atomic/versioned commits.
- Provide non-destructive one-time legacy `global_aat_v1` migration utility for single-owner/admin deployments.

## Phase 2 — Market Data Integrity, Closed-Candle Ledger & Anti-Leakage
- Eliminate hardcoded volume `100` fabrication in `server.ts` and `server/arena/arenaService.ts`.
- Strictly separate `closedBars` (`closeTime <= nowMs - 1000`) from `incompleteBar` in `src/aat/dataValidation.ts`, attach `dataClassification` and `instrumentIdentity`, and enforce instrument lock on open positions.
- Add persistent per-symbol `lastProcessedClosedBarTimeBySymbol` and `processedDecisionKeys` in `src/aat/engine.ts` for idempotent closed-candle decisions and chronological missed-candle recovery.
- Fix historical volume-profile look-ahead leak in `src/quant/arenaFeatureEncoder.ts` and verify zero leakage with metamorphic tests.

## Phase 3 — Paper Execution Realism, Accounting Invariants & Centralized Risk
- Use L2 `bestAsk`/`bestBid` (or conservative spread + execution delay fallback) for live paper fills and strictly `bars[i + 1].open` for historical backtest/replay.
- Add conservative gap-through SL handling (`adverse_first`) and append-only immutable trade journal entries.
- Enforce centralized risk limits (`maxPositionNotionalUsd`, `maxOrderFrequencyPerDay`, `maxPermittedSlippageBps`, `suspendedSymbols`, per-account + global kill switches, `riskConfigVersion`) and fail-closed accounting reconciliation.

## Phase 4 — ML Provenance, Deduplication & Honest Documentation
- Add full training provenance metadata to AAT model checkpoints and deduplicate resolved online training samples (`trainedPredictionIds`).
- Reject non-real data (`SYNTHETIC | DEMO | INCOMPLETE`) from online training and support safe degraded learning mode on severe drift.
- Correct inaccurate `GAE` comment in `src/quant/arenaNeuralNet.ts`.

## Phase 5 — Auth, OTP, Persistent Sessions, Secrets & Validation
- Persist `otpAttempts` on every failed OTP verification in `server/authStore.ts` and `server/authRoutes.ts`.
- Persist sessions and admin approval tokens in `AuthAndSyncStore` across restarts; enforce explicit `SESSION_SECRET` in production; remove hardcoded personal email default (`parsa.vakili84@gmail.com`).
- Add rate limiting across auth, OTP, approval, admin, and AAT mutating/scheduler endpoints, plus strict request payload validation and secret-scrubbing structured logs.

## Phase 6 — CI/CD, Node 22, Lockfile, Electron Icon, Health & Render
- Align Node 22 across `.nvmrc`, `package.json`, `render.yaml`, and `.github/workflows/*`.
- Generate valid `package-lock.json` and create missing `build/icon.png` for Electron packaging.
- Separate liveness (`/api/health/live`, `/api/v1/health/live`) from readiness (`/api/health/ready`, `/api/v1/health/ready`) so liveness never triggers DB hydration or trading cycles.
- Harden `.github/workflows/aat-cycle.yml` and add `.github/workflows/ci.yml`.

## Phase 7 — Frontend Observability, Comprehensive Testing & Full Documentation
- Surface `recoveryState`, `dataClassification`, account scope, last processed closed candle, and storage/scheduler health in `src/lib/aatApi.ts` and `src/components/AatDashboardView.tsx`.
- Build and execute comprehensive automated tests covering isolation, safety, leakage, persistence/recovery, concurrency/idempotency, accounting invariants, auth/OTP/sessions, and E2E cycle recovery.
- Complete all remaining documentation files under `docs/` and update `README.md`, then verify build, lint, test suite, live server health, and Playwright browser render.
