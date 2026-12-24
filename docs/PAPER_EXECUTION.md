# Paper Execution Model, Risk Controls & Accounting

## Spot Paper Execution (`src/aat/riskAndLedger.ts`, `src/aat/engine.ts`)

- **Mode**: Permanently locked to `PAPER_SPOT_LONG_ONLY` (spot buys funded strictly by available virtual cash; spot sells bounded strictly by held position quantity).
- **Price Sourcing**:
  - When a live Binance L2 order book snapshot is available: BUY fills reference `bestAsk` (`L2_ASK`) and SELL fills reference `bestBid` (`L2_BID`).
  - When L2 is unavailable: conservative delayed fallback (`LAST_CLOSE_DELAYED`) applies an additional adverse slippage penalty (`+2 bps`).
- **Transaction Costs**: Explicit fee (`tradingFeeBps`) and slippage (`slippageBps` + half-spread + adverse execution adjustment) are deducted from cash and recorded as separate immutable ledger entries (`BUY_FILL`/`SELL_FILL`, `FEE`, `SLIPPAGE`).
- **Missed-Candle Chronological SL/TP Recovery**: Between scheduled cycles (e.g., Render cold-start gaps), all newly closed bars since `lastProcessedClosedBarTimeBySymbol[symbol]` are replayed chronologically. If a candle gaps below the active stop loss, exit fills at `Math.min(bar.open, activeStop)` (gap-through realism), never at an unattainable ideal stop price.

## Centralized Risk Gate (`evaluateRiskGate`)

Every BUY order must pass all hard limits:
- Paper-only invariant (`assertPaperOnlyConfig`)
- Real-exchange healthy data (`dataClassification === "REAL_EXCHANGE"`)
- Account reconciled (`account.reconciled === true`)
- Neither global nor per-account kill switch active
- Symbol not in `config.suspendedSymbols`
- Daily order frequency <= `config.maxOrderFrequencyPerDay`
- Estimated spread/slippage <= `config.maxPermittedSlippageBps`
- Max open positions, max position allocation %, `maxPositionNotionalUsd`, minimum cash reserve %, daily drawdown, and portfolio drawdown limits

## Double-Entry Reconciliation & Append-Only Journal

- `reconcileAccount()` checks `cashUsd + positionsCostBasis == initialBalanceUsd + realizedPnlUsd - totalFeesUsd - totalSlippageUsd` within `$0.02`. Any discrepancy logs a `CRITICAL` entry in `account.accountingIncidents` and blocks new risk-increasing entries.
- Trade journal records (`AatJournalEntry`) are strictly append-only: entries record `entryKind: "ENTRY"` and post-trade reviews append a new `entryKind: "EXIT_REVIEW"` record referencing `linkedEntryId`.
