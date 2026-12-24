# Quantitative Integrity Audit & Specification

This document records the quantitative, temporal, execution, accounting, and machine-learning integrity findings from the repository audit and specifies the exact invariants enforced after remediation.

---

## 1. Temporal Correctness & Closed-Candle Separation

### Defects Found
- `src/aat/dataValidation.ts`: Only checked `time * 1000 > nowMs + 60_000`. Unfinished live candles where `bar.openTime <= nowMs < bar.closeTime` passed validation and entered `closedBars`, feature computation, strategy scoring, and online training.
- `server.ts` (lines 287, 416) and `server/arena/arenaService.ts` (line 237): Missing/zero Yahoo Finance volume was silently fabricated as `100`.
- `src/aat/engine.ts`: No persistent per-symbol `lastProcessedClosedBarTime` ledger; repeated 15-minute scheduler runs during the same 1h candle could re-evaluate the same closed bar and emit duplicate decisions.

### Enforced Invariants
1. **Strict Closed-Candle Boundary**: A candle is closed iff `bar.closeTime <= nowMs - 1000` (1-second clock skew safety buffer) and `bar.time * 1000 <= nowMs`. Any live candle with `closeTime > nowMs - 1000` is isolated into `incompleteBar` and excluded from `closedBars`, signals, backtests, and training.
2. **Honest Missing Volume**: Missing/zero volume from upstream providers is stored as `0` with explicit metadata (`volumeMissingCount`, `dataClassification`) — never replaced with a fabricated constant like `100`.
3. **Explicit Data Classification & Instrument Identity**:
   - Every market series carries `dataClassification`: `LIVE | HISTORICAL | SYNTHETIC | DEMO | STALE | INCOMPLETE | INVALID | MISSING`.
   - Every series and open position carries `instrumentIdentity`: `{ provider, exchange, symbol, instrumentType, baseCurrency, quoteCurrency, sourceId }`. Open positions reject silent provider/instrument switches.
4. **Chronological Processing Ledger**:
   - AAT persists `lastProcessedClosedBarTimeBySymbol` and bounded `processedDecisionKeys`.
   - Multiple scheduler ticks within the same closed bar perform **position risk monitoring only** (stop-loss / take-profit / drawdown checks) without generating duplicate entry decisions.
   - After downtime, missed closed candles are detected and processed chronologically (bounded recovery window) without skipping silently or looking ahead.

---

## 2. Anti-Leakage Audit & Remediation

### Findings Across Codebase
1. **`src/quant/arenaFeatureEncoder.ts` (LEAKAGE FIXED)**:
   - Previously computed `volumeProfile = computeVolumeProfile(bars.slice(-160), 28)` once on the full series tail and indexed into that future-contaminated POC/VAH/VAL when encoding historical bar `idx < bars.length - 1`.
   - **Remediation**: Compute causal rolling volume profiles using strictly `bars.slice(Math.max(0, idx - 159), idx + 1)` at each bar `idx` (with caching per index).
2. **`src/quant/historicalTrainer.ts` (AUDITED — SAFE WITH NOTE)**:
   - `extractCausalHistoricalFeatureSamples()` computed `volumeProfile` on `sortedBars.slice(-400)` and passed it to `buildFeatureMatrix()`, which ignores `_volumeProfile` and computes causal 48-bar trailing VWAP instead. To eliminate dead/misleading code, we ensure causal-only arguments and add metamorphic leakage tests.
3. **`src/aat/features.ts` & `src/aat/quantValidation.ts`**:
   - `buildCausalFeatureVector(bars, idx)` uses strictly `0..idx`.
   - `AatOnlineScaler` updates only causally on resolved/historical train windows; purged walk-forward backtests fit scalers and parameters strictly inside each training fold with a purge gap (`horizonBars`) before validation/OOS.
4. **Metamorphic Leakage Tests**:
   - Automated tests mutate all bars `> idx` (prices and volumes) and assert exact bitwise equality of feature vectors at `idx` in both AAT (`buildCausalFeatureVector`) and Arena (`encodeSingleBarFeatures` / `buildArenaSequenceTensor`).

---

## 3. Paper Execution & Accounting Invariants

### Execution Realism
- **Live Paper Entries**: Use real L2 order book `bestAsk` (for BUY) and `bestBid` (for SELL) when available, plus explicit size-aware market impact and commission (`10 bps` default). When L2 book is unavailable, apply explicit conservative spread + execution-delay slippage penalty rather than optimistic same-close fill.
- **Historical Replay / Backtest**: Signals generated on closed bar `i` execute strictly at `bars[i + 1].open` plus slippage and commission — never at `bars[i].close`.
- **Adverse-First & Gap-Through Stop-Loss**:
  - If both SL and TP could trigger within a candle, SL is evaluated first (`adverse_first`).
  - If price gaps past the stop-loss (`open < stopLoss` for longs, or mark price jumps below stop), fill executes at the conservative gapped price (`min(stopLoss, referencePrice)`) plus slippage, never at a better-than-market limit price.

### Double-Entry Accounting Invariants
Every financial mutation verifies:
1. `cash >= 0` (spot long-only, no hidden borrowing).
2. `equity ≈ cash + sum(position.quantity * position.currentPrice)` (within floating-point tolerance `$0.02`).
3. `realizedPnl === sum(closedTrades.netPnlUsd)` and `totalFeesPaid === sum(orders.feeUsd)`.
4. Ledger entries carry monotonic `balanceAfterUsd` and are strictly append-only.
5. Trade journal entries are strictly append-only (exit reviews append linked `EXIT_REVIEW` records rather than mutating the original `ENTRY` record).
6. If any invariant fails, the cycle halts fail-closed and raises an explicit accounting incident.

---

## 4. Honest ML Algorithm Inventory

No algorithm is claimed unless mathematically implemented:
- **AAT Primary Neural Model (`src/aat/models.ts`)**: `AatMlpNetwork` — 2-hidden-layer MLP (`20 -> 32 -> 16`, ReLU, L2/AdamW) with 3 heads (3-class direction softmax cross-entropy, forward return MSE, softplus forward volatility MSE).
- **AAT Baseline (`src/aat/models.ts`)**: `AatOnlineLinearSgd` — online multiclass linear softmax + linear return regressor trained via L2-regularized SGD.
- **AAT Strategy Allocator (`src/aat/models.ts`)**: `LinUcbBandit` — diagonal-covariance contextual bandit (`d = 5`) over the 5 base strategies.
- **Market Radar ML Pipeline (`src/quant/mlPipeline.ts`)**: L2-regularized logistic regression + 2-layer SiLU residual MLP (`19 -> 16 -> 8 -> 1` with skip connection), purged 5-segment split (`train | purge | cal | purge | oos`), Platt/temperature calibration, inverse-Brier ensemble.
- **Trading Arena Neural Net (`src/quant/arenaNeuralNet.ts`)**: Pure-TS sequence network with 2-head last-query temporal attention (`T=8`), 3x SwiGLU GRN blocks, 1-step GRU cell (no multi-step BPTT), clipped surrogate ratio policy gradient using **1-step TD advantage** (NOT multi-step GAE), Twin Clipped Dueling Critics, auxiliary ruin head, and Prioritized Experience Replay (PER).
- **Legacy RL Policy (`src/quant/deepRlModel.ts`)**: Tabular discrete-state loss-averse Q-learning with UCB exploration bonus.
