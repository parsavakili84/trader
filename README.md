# Market Radar + Autonomous AI Trader (AAT)

**Strictly Simulated Paper-Trading & Read-Only Market Research Platform** (`PAPER_SPOT_LONG_ONLY`).

- **Zero Real-Money Execution**: No brokerage adapters, no private exchange API keys, no shorting, no margin, and no leverage. Every order is simulated against validated public market feeds.
- **Per-Account Isolated AAT**: Each authenticated user owns an isolated virtual paper-trading portfolio, ledger, decision audit trail, and model checkpoints persisted with checksum verification and optimistic versioning.
- **Full-Stack Architecture**: React 19 + TypeScript + Vite + Tailwind CSS (Persian RTL & English LTR) fronted by a Node.js 22 + Express backend, Firebase Admin SDK (Firestore) primary persistence, optional Electron Windows desktop packaging, and Render Free Tier compatibility.

## Quick Start (Local Development)

```bash
cp .env.example .env
npm ci
npm run dev
```

The server listens on `http://localhost:3000`.

## Verification Commands

```bash
npm run lint    # TypeScript type-check (tsc --noEmit)
npm test        # Full unit + metamorphic anti-leakage + security/persistence suite
npm run build   # Production Vite web bundle + esbuild server bundle + tsc check
```

## Render Free Tier Caveats (Honest Disclosure)

- Render Free web services spin down after ~15 minutes of inactivity and take 30–60s to cold-start.
- The local filesystem on Render Free is **ephemeral**. Configure Firebase Firestore (`FIREBASE_SERVICE_ACCOUNT_JSON` or ADC) for durable persistence. In `NODE_ENV=production`, AAT refuses to fall back to ephemeral local JSON unless `AAT_ALLOW_EPHEMERAL_FALLBACK=1` is explicitly set.
- External GitHub Actions cron schedules (`.github/workflows/aat-cycle.yml`) are best-effort and not real-time guaranteed.

## Documentation Index

- `docs/ARCHITECTURE_AUDIT.md` — Initial repository audit findings
- `docs/SECURITY_AND_SAFETY_INVARIANTS.md` — Paper-only & security invariants
- `docs/QUANTITATIVE_INTEGRITY.md` — Quantitative audit and anti-leakage guarantees
- `docs/REMEDIATION_PLAN.md` — Remediation engineering plan
- `docs/ARCHITECTURE.md` — System components & request/cycle lifecycles
- `docs/MARKET_DATA.md` — Data sources, validation, and closed-candle isolation
- `docs/PAPER_EXECUTION.md` — Realistic spot execution, gap-SL, and accounting reconciliation
- `docs/LEARNING_AND_MODEL_GOVERNANCE.md` — MLP/SGD/LinUCB governance, provenance, and drift guards
- `docs/PERSISTENCE_AND_RECOVERY.md` — Per-account storage, checksums, durable leases, and fail-closed recovery
- `docs/DEPLOYMENT.md` — Render, Electron, and CI/CD deployment guide
- `docs/ENVIRONMENT_VARIABLES.md` — Complete environment variable reference
- `docs/TESTING.md` — Test suites and verification workflow
- `docs/MIGRATION_GUIDE.md` — Non-destructive migration from legacy `global_aat_v1`
