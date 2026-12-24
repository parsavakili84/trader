# Market Data Engineering & Validation

## Public Read-Only Data Sources

- **Crypto Spot (Primary AAT)**: Binance public REST (`data-api.binance.vision`, `api.binance.com`) with Bybit public spot fallback (`api.bybit.com`), plus Binance L2 depth snapshots for execution spread & top-of-book pricing.
- **Commodities & FX (Market Radar)**: Yahoo Finance public chart API (`GC=F`, `SI=F`, major FX pairs) with Binance/Bybit physical gold proxy (`PAXGUSDT`/`XAUTUSDT`) during COMEX/FX weekend closures.
- **Optional Headlines**: Anti-lookahead filtered public RSS headlines (only items published strictly at or before the current cycle timestamp are consumed).

## Strict Validation Rules (`src/aat/dataValidation.ts`)

1. **Future-Open Rejection**: Any candle with `time * 1000 > nowMs` is rejected as malformed (`malformedRejected`).
2. **Unfinished Candle Isolation**: Any candle whose `closeTime > nowMs` is separated into `incompleteBar` and excluded from the closed-candle array (`bars`) used for feature extraction, signals, and training.
3. **Honest Missing Volume**: Missing or zero volumes are preserved as `0` and counted in `missingVolumeCount` — never fabricated (e.g., no synthetic `100` fallback in Yahoo or AAT feeds).
4. **Data Classification Enforcement**: Series tagged `SYNTHETIC` or `DEMO` are unconditionally marked unhealthy (`healthy: false`) and blocked by the AAT Risk Gate and historical bootstrap.
5. **Instrument Identity**: Each validated series carries a canonical `AatInstrumentIdentity` (`canonicalId`, `symbol`, `venue`, `assetClass`, `quoteCurrency`) attached to positions and orders.
6. **Staleness & Continuity**: Out-of-order or duplicate timestamps are deduplicated, missing intervals counted, and stale series (`freshnessSec > maxStaleMinutes * 60`) rejected.
