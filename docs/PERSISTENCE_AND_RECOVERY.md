# Persistence, Concurrency Locking & Fail-Closed Recovery

## Per-Account Storage Isolation (`server/aat/aatStore.ts`)

- All AAT documents are stored under `users/aat_${sha256(accountId).slice(0, 32)}/aat/*`:
  - `state_core` (version pointer, `snapshotChecksum`, account, positions, config, closed-bar cursors)
  - `ledger_trades` (orders, closed trades, ledger, equity curve, decisions, append-only journal)
  - `learning_models` (predictions, training runs, model versions, promotions, `trainedPredictionIds`)
  - `checkpoints` (MLP champion/challenger/previous, SGD baseline, running scaler, LinUCB bandit)
  - `cycle_lease` (durable distributed lock with monotonically increasing `fencingToken`)
- Global shared fallback (`global_aat_v1`) is permanently disabled for runtime user operations.

## Atomic/Ordered Commits & Integrity Verification

- Writes use `setUserSubDocsBatch` (Firestore `WriteBatch` or atomic local JSON commit) or ordered writes with `state_core` committed last.
- `computeSnapshotChecksum()` computes a SHA-256 digest over account balances, PnL, fees, slippage, positions count/cost basis, orders, closed trades, and ledger count.
- Optimistic version checks (`expectedVersion`) reject concurrent stale writes with `AatVersionConflictError`.

## Fail-Closed Recovery State Machine (`server/aat/aatService.ts`)

- States: `UNINITIALIZED -> RECOVERING -> READY | RECOVERY_REQUIRED | STORAGE_UNAVAILABLE`.
- If storage fails to load or production lacks Firestore (unless `AAT_ALLOW_EPHEMERAL_FALLBACK=1`), the account enters `STORAGE_UNAVAILABLE` (`503`) and refuses all mutations — **never** fabricating a replacement `$10,000` account.
- If a torn write or checksum mismatch is detected, the account enters `RECOVERY_REQUIRED` (`409`) until operator recovery.
- If persistence fails mid-cycle or the lease fencing token is lost before commit, in-memory engine state is immediately rolled back to the pre-cycle snapshot and version.

## Auth & Session Durability (`server/authStore.ts`)

- Authenticated sessions (`sessions`), hashed admin approval tokens (`approvalTokens`), brute-force IP lockouts (`lockouts`), and login request OTP failure counters (`otpAttempts`, auto-rejecting at 5 failures) are persisted in Firestore / local JSON across restarts.
