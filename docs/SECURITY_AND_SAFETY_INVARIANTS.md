# Security and Safety Invariants

This document defines the **non-negotiable safety and security invariants** enforced across Market Radar + Autonomous AI Trader (AAT). Every invariant below is verified by automated tests.

---

## 1. Permanent Paper-Trading-Only Safety Boundary

1. **Zero Real-Money Execution**: The platform contains NO real brokerage adapters, NO live exchange order-submission endpoints, NO withdrawal/transfer APIs, and NO private exchange API key or secret storage.
2. **Long-Only Spot Simulation (AAT)**:
   - AAT permanently enforces `executionMode === "PAPER_SPOT_LONG_ONLY"`.
   - Short selling, margin borrowing, leverage (`> 1x`), perpetual/futures execution, and negative cash balances are unconditionally rejected by both config validation and the centralized risk engine.
3. **Fail-Closed Execution**:
   - If account recovery is incomplete (`recoveryState !== "READY"`), storage is unavailable, market data is stale/invalid/incomplete/synthetic, an instrument identity mismatch occurs, or accounting reconciliation fails, AAT MUST refuse to execute any simulated trade.
4. **Explicit Labeling**:
   - Every AAT API status payload, report, trade journal entry, and UI panel explicitly labels activity as `SIMULATED PAPER TRADING ONLY`.

---

## 2. Multi-User Account Isolation & Authorization

1. **No Shared Global Account**:
   - Every authenticated user operates on an isolated per-user AAT account (`accountId = sanitizeAatAccountId(session.user.userId)`).
   - Legacy `global_aat_v1` data is never exposed to arbitrary users; it is accessible only via an explicit, opt-in admin migration tool or single-owner environment binding (`AAT_SINGLE_OWNER_ACCOUNT_ID`).
2. **Server-Derived Identity**:
   - User-facing `/api/v1/*` routes derive `accountId` exclusively from the verified server-side session (`req.authSession.user.userId`).
   - Any client-supplied `accountId`, `userId`, or `ownerId` in request body, query parameters, or headers is ignored or rejected.
3. **Scheduler Authentication & Isolation**:
   - `POST /api/v1/jobs/run-cycle` with `Authorization: Bearer <AAT_SCHEDULER_TOKEN>` uses constant-time comparison (`crypto.timingSafeEqual`).
   - Scheduled cycles run strictly against server-configured account IDs (`AAT_SCHEDULER_ACCOUNT_IDS` or `AAT_SINGLE_OWNER_ACCOUNT_ID`), never client-chosen targets.
4. **Role Enforcement**:
   - Admin endpoints enforce `user.role === "admin"`.
   - Firestore client rules (`firestore.rules`) deny all direct client access (`allow read, write: if false`).

---

## 3. Authentication, Sessions, OTP & Secrets

1. **OTP Brute-Force Protection**:
   - Failed OTP attempts MUST be persisted immediately to the backing store (`incrementOtpAttempts`), locking and expiring the challenge after 5 failed attempts even across server restarts.
2. **Durable Sessions**:
   - Authenticated sessions and admin approval tokens are persisted in `AuthAndSyncStore` (Firestore or local fallback) so revocations and expirations remain authoritative across restarts and multiple instances.
3. **Secret Hygiene**:
   - Production (`NODE_ENV === "production"` outside Electron desktop mode) requires an explicit `SESSION_SECRET` (at least 32 characters) and refuses insecure random ephemeral fallback.
   - No personal email addresses (e.g., hardcoded owner emails), passwords, or API tokens exist anywhere in source code.
   - Logs redact `Authorization`, `Cookie`, tokens, OTPs, and passwords.
4. **Rate Limiting & Payload Validation**:
   - Auth login, OTP verification, second-password approval, admin routes, and AAT control/scheduler routes enforce bounded rate limits.
   - Every mutating endpoint validates payload schemas strictly and rejects unknown/malformed types with `400 Bad Request`.
5. **CSRF & Origin Enforcement**:
   - State-changing cookie-authenticated requests enforce same-origin checks (`enforceOrigin`) and `SameSite=Lax` + `HttpOnly` cookies (`Secure` on HTTPS).
