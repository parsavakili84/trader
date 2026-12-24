# System Architecture

## High-Level Topology

```
Browser (React 19 + Vite + Tailwind, RTL/LTR)
   │  Session cookie (HttpOnly, SameSite=Lax/None) + Origin CSRF check
   ▼
Express Server (Node.js 22, server.ts)
   ├── Auth & Sync Routes (/api/auth/*, /api/sync/*) -> AuthStore (Firestore / local JSON)
   ├── Read-Only Market Proxy (/api/ohlcv, /api/historical-ohlcv, /api/gold-macro, /api/crypto-microstructure)
   ├── ML Pipeline & Deep RL Trading Arena (/api/ml/*, /api/arena/*)
   └── Autonomous AI Trader (/api/v1/*)
         ├── AatRoutes (strict validation, server-derived accountId, rate limiter)
         ├── AatService (per-account LRU runtime, fail-closed recovery, durable leases)
         ├── AutonomousTraderEngine (pure domain engine, risk gate, ledger, 8-agent desk, MLP/SGD/LinUCB)
         └── AatStore (per-account versioned docs + SHA-256 checksum + lease fencing)
```

## Key Architectural Rules

1. **Strict Paper-Only Boundary**: `assertPaperOnlyConfig()` is enforced across config sanitization, risk gating, and service mutations. Live trading, shorting, margin, and leverage cannot be enabled via API or config.
2. **Server-Derived Account Scope**: Every `/api/v1/*` authenticated route derives `accountId` from `req.authSession.user.userId` and rejects cross-account query/body spoofing with `403 FORBIDDEN_ACCOUNT_SCOPE`.
3. **Side-Effect-Free Probes**: `/api/health/live` and `/api/v1/health/live` perform zero storage I/O and trigger zero background jobs. `/api/health/ready` and `/api/v1/health/ready` inspect storage durability read-only.
4. **Electron Compatibility**: Desktop builds bundle `dist/` and `dist-server/server.cjs` with `MARKET_RADAR_ELECTRON=1` and `build/icon.png`.
