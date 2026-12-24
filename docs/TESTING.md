# Testing & Verification Guide

## Running the Full Suite

```bash
npm run lint   # TypeScript strict type-checking (tsc --noEmit)
npm test       # Node built-in test runner via tsx --test
npm run build  # Vite frontend build + esbuild server bundle + tsc check
```

## Registered Test Suites (`package.json`)

1. `src/quant/quant.test.ts` — Core technical indicators, structure, and quantitative calculations.
2. `src/quant/mlPipeline.test.ts` — Market Radar ML pipeline feature engineering and training checks.
3. `src/quant/arena.test.ts` — Multi-agent Trading Arena simulation and Deep RL checks.
4. `src/aat/aat.test.ts` — AAT v1.0 core cycle, paper ledger, models, and maturity gating.
5. `src/aat/aatV2.test.ts` — AAT v2.0 8-agent quant desk, strategies, Monte Carlo, and calibration.
6. `src/aat/remediation.test.ts` — Paper-only config enforcement, future/incomplete/missing-volume/synthetic data validation, metamorphic anti-leakage tests (AAT & Arena volume profile), L2/gap-SL execution realism, accounting reconciliation property tests, centralized risk gate, append-only journal, closed-candle idempotency, and deduplicated online training.
7. `server/authSecurity.test.ts` — Password hashing, CSRF origin checks, brute-force lockouts, and auth security primitives.
8. `server/aatSecurityAndPersistence.test.ts` — Multi-account isolation, cross-account spoofing (`403`), fail-closed `STORAGE_UNAVAILABLE` (`503`) & `RECOVERY_REQUIRED` (`409`), mid-cycle commit rollback, durable cycle lease & fencing token takeover, persistent sessions/approval tokens/OTP attempt exhaustion across restarts, pure liveness zero-I/O check, and strict API schema validation (`400`/`401`).
