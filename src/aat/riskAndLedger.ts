/**
 * Deterministic Hard Risk Manager & Spot-Only Paper Trading Ledger for AAT v1.0.0.
 *
 * Inspired by PkLavc/Autotrader:
 * - Forecasting/AI models NEVER bypass hard risk limits.
 * - Strictly SPOT LONG-ONLY: zero shorting, zero leverage, zero margin.
 * - Reconcilable immutable ledger tracking every deposit, fill, fee, and slippage charge.
 */

import {
  assertPaperOnlyConfig,
  type AatAccountState,
  type AatClosedTradeRecord,
  type AatConfig,
  type AatDataClassification,
  type AatInstrumentIdentity,
  type AatLedgerEntry,
  type AatMarketRegime,
  type AatOrderRecord,
  type AatPositionRecord,
  type AatStrategyId,
} from "./types";

function r2(v: number): number {
  return Math.round((Number.isFinite(v) ? v : 0) * 100) / 100;
}

function rQty(v: number): number {
  return Math.round((Number.isFinite(v) ? v : 0) * 100_000_000) / 100_000_000;
}

function rPrice(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0;
  if (v >= 1000) return Math.round(v * 100) / 100;
  if (v >= 10) return Math.round(v * 1000) / 1000;
  return Math.round(v * 100_000) / 100_000;
}

export function createInitialAccount(initialBalanceUsd: number, nowUtc = new Date().toISOString()): {
  account: AatAccountState;
  depositEntry: AatLedgerEntry;
} {
  const bal = r2(Math.max(100, initialBalanceUsd));
  const dateUtc = nowUtc.slice(0, 10);
  const account: AatAccountState = {
    initialBalanceUsd: bal,
    cashUsd: bal,
    reservedCashUsd: 0,
    availableCashUsd: bal,
    positionsValueUsd: 0,
    totalEquityUsd: bal,
    peakEquityUsd: bal,
    dailyStartEquityUsd: bal,
    dailyStartDateUtc: dateUtc,
    realizedPnlUsd: 0,
    unrealizedPnlUsd: 0,
    totalFeesUsd: 0,
    totalSlippageUsd: 0,
    totalTurnoverUsd: 0,
    currentDrawdownPct: 0,
    maxDrawdownPct: 0,
    dailyDrawdownPct: 0,
    killSwitchTriggered: false,
    killSwitchReason: null,
    reconciled: true,
    reconciliationDiffUsd: 0,
    accountingIncidents: [],
  };
  const depositEntry: AatLedgerEntry = {
    id: `led-init-${Date.now()}`,
    cycleId: "bootstrap",
    orderId: null,
    type: "INITIAL_DEPOSIT",
    symbol: null,
    amountUsd: bal,
    cashAfterUsd: bal,
    note: `Initial virtual paper trading capital ($${bal.toFixed(2)} USD).`,
    timestampUtc: nowUtc,
  };
  return { account, depositEntry };
}

export function markToMarketPositions(
  account: AatAccountState,
  positions: AatPositionRecord[],
  latestPrices: Record<string, number>,
  config: AatConfig,
  nowUtc = new Date().toISOString()
): { breachedDailyDd: boolean; breachedPortfolioDd: boolean } {
  assertPaperOnlyConfig(config);
  const todayUtc = nowUtc.slice(0, 10);
  if (account.dailyStartDateUtc !== todayUtc) {
    account.dailyStartDateUtc = todayUtc;
    account.dailyStartEquityUsd = Math.max(0.01, account.totalEquityUsd);
    account.dailyDrawdownPct = 0;
  }

  let positionsValue = 0;
  let unrealized = 0;

  for (const p of positions) {
    const px = latestPrices[p.symbol];
    if (typeof px === "number" && Number.isFinite(px) && px > 0) {
      p.currentPrice = rPrice(px);
      if (px > p.peakPrice) {
        p.peakPrice = rPrice(px);
        // Optional conservative trailing ratchet once price moves > +2.5% favorably
        if (px >= p.avgEntryPrice * 1.025) {
          const candidateTrail = rPrice(px * 0.98);
          if (candidateTrail > p.trailingStopPrice) {
            p.trailingStopPrice = candidateTrail;
          }
        }
      }
    }
    p.marketValueUsd = r2(p.quantity * p.currentPrice);
    p.unrealizedPnlUsd = r2(p.marketValueUsd - p.costBasisUsd);
    p.unrealizedPnlPct = p.costBasisUsd > 0 ? r2((p.unrealizedPnlUsd / p.costBasisUsd) * 100) : 0;
    positionsValue += p.marketValueUsd;
    unrealized += p.unrealizedPnlUsd;
  }

  account.positionsValueUsd = r2(positionsValue);
  account.unrealizedPnlUsd = r2(unrealized);
  account.totalEquityUsd = r2(account.cashUsd + account.positionsValueUsd);
  account.availableCashUsd = r2(Math.max(0, account.cashUsd - account.reservedCashUsd));

  if (account.totalEquityUsd > account.peakEquityUsd) {
    account.peakEquityUsd = account.totalEquityUsd;
  }

  const peak = Math.max(0.01, account.peakEquityUsd);
  const currentDdFrac = Math.max(0, (peak - account.totalEquityUsd) / peak);
  account.currentDrawdownPct = r2(currentDdFrac * 100);
  if (account.currentDrawdownPct > account.maxDrawdownPct) {
    account.maxDrawdownPct = account.currentDrawdownPct;
  }

  const dailyBase = Math.max(0.01, account.dailyStartEquityUsd);
  const dailyDdFrac = Math.max(0, (dailyBase - account.totalEquityUsd) / dailyBase);
  account.dailyDrawdownPct = r2(dailyDdFrac * 100);

  const breachedDailyDd = dailyDdFrac >= config.maxDailyDrawdown;
  const breachedPortfolioDd = currentDdFrac >= config.maxPortfolioDrawdown;

  if (breachedPortfolioDd && !account.killSwitchTriggered) {
    account.killSwitchTriggered = true;
    account.killSwitchReason = `Maximum portfolio drawdown limit breached (${account.currentDrawdownPct.toFixed(2)}% >= ${(config.maxPortfolioDrawdown * 100).toFixed(1)}%).`;
  }

  reconcileAccount(account, positions, nowUtc);

  return { breachedDailyDd, breachedPortfolioDd };
}

/**
 * Verifies exact financial accounting invariant:
 *   initialBalance + realizedPnl - totalFees - totalSlippage == cash + costBasisOfOpenPositions
 * plus non-negative spot cash and strictly positive spot quantities.
 */
export function reconcileAccount(
  account: AatAccountState,
  positions: AatPositionRecord[],
  nowUtc = new Date().toISOString()
): boolean {
  const invalidPos = positions.some(
    (p) => !Number.isFinite(p.quantity) || p.quantity <= 0 || !Number.isFinite(p.costBasisUsd) || p.costBasisUsd < 0
  );
  const openCostBasis = positions.reduce((s, p) => s + p.costBasisUsd, 0);
  const expectedNetValue = account.initialBalanceUsd + account.realizedPnlUsd - account.totalFeesUsd - account.totalSlippageUsd;
  const actualNetValue = account.cashUsd + openCostBasis;
  const diff = Math.abs(expectedNetValue - actualNetValue);
  account.reconciliationDiffUsd = r2(diff);
  const cashOk = Number.isFinite(account.cashUsd) && account.cashUsd >= -0.01;
  const ok = !invalidPos && cashOk && Number.isFinite(diff) && diff <= 0.15;
  account.reconciled = ok;

  if (!ok) {
    if (!Array.isArray(account.accountingIncidents)) {
      account.accountingIncidents = [];
    }
    const msg = invalidPos
      ? "Invalid spot position quantity or negative cost basis detected."
      : !cashOk
        ? `Negative spot cash invariant violation ($${account.cashUsd.toFixed(2)}).`
        : `Ledger reconciliation divergence of $${diff.toFixed(2)} (expected $${expectedNetValue.toFixed(2)} vs actual $${actualNetValue.toFixed(2)}).`;
    const latest = account.accountingIncidents[0];
    if (!latest || latest.message !== msg || latest.timestampUtc.slice(0, 19) !== nowUtc.slice(0, 19)) {
      account.accountingIncidents.unshift({
        id: `acc-inc-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        timestampUtc: nowUtc,
        severity: "CRITICAL",
        diffUsd: r2(diff),
        message: msg,
      });
      if (account.accountingIncidents.length > 40) {
        account.accountingIncidents = account.accountingIncidents.slice(0, 40);
      }
    }
  }
  return ok;
}

export interface RiskValidationResult {
  approved: boolean;
  rejectionReason: string | null;
  approvedNotionalUsd: number;
  approvedQty: number;
  stopLossPrice: number | null;
  takeProfitPrice: number | null;
}

const DISALLOWED_BUY_DATA_CLASSES = new Set<AatDataClassification>([
  "SYNTHETIC",
  "DEMO",
  "STALE",
  "INCOMPLETE",
  "INVALID",
  "MISSING",
]);

export function validateProposedSpotOrder(params: {
  side: "BUY" | "SELL";
  symbol: string;
  referencePrice: number;
  dataStale: boolean;
  dataClassification?: AatDataClassification;
  instrumentIdentity?: AatInstrumentIdentity;
  stopPct: number;
  takeProfitPct: number;
  reduceFraction?: number; // 0.5 for REDUCE_POSITION, 1.0 for full SELL
  account: AatAccountState;
  positions: AatPositionRecord[];
  config: AatConfig;
  globalKillSwitchActive?: boolean;
  ordersTodayCount?: number;
  estimatedSlippageBps?: number;
  allowRiskExitOnDegradedData?: boolean;
}): RiskValidationResult {
  const { side, symbol, referencePrice, dataStale, stopPct, takeProfitPct, account, positions, config } = params;
  assertPaperOnlyConfig(config);

  const reject = (rejectionReason: string): RiskValidationResult => ({
    approved: false,
    rejectionReason,
    approvedNotionalUsd: 0,
    approvedQty: 0,
    stopLossPrice: null,
    takeProfitPrice: null,
  });

  if (!Number.isFinite(referencePrice) || referencePrice <= 0) {
    return reject("Blocked: invalid reference market price.");
  }

  const dataClass = params.dataClassification;
  if (dataClass && DISALLOWED_BUY_DATA_CLASSES.has(dataClass)) {
    if (side === "BUY" || !params.allowRiskExitOnDegradedData) {
      return reject(`Blocked: market data classification '${dataClass}' is not eligible for live paper trading.`);
    }
  }

  if (dataStale && (side === "BUY" || !params.allowRiskExitOnDegradedData)) {
    return reject("Blocked: market data is stale.");
  }

  const existing = positions.find((p) => p.symbol === symbol);

  if (side === "SELL") {
    // Spot-only: SELL is strictly closing or reducing an existing LONG position (no shorting!)
    if (!existing || existing.quantity <= 0) {
      return reject("Blocked: short selling is strictly disabled in SPOT paper-only mode.");
    }
    if (
      existing.instrumentIdentity &&
      params.instrumentIdentity &&
      (existing.instrumentIdentity.exchange !== params.instrumentIdentity.exchange ||
        existing.instrumentIdentity.quoteCurrency !== params.instrumentIdentity.quoteCurrency)
    ) {
      return reject(
        `Blocked: instrument identity mismatch (${existing.instrumentIdentity.exchange}:${existing.instrumentIdentity.quoteCurrency} vs ${params.instrumentIdentity.exchange}:${params.instrumentIdentity.quoteCurrency}).`
      );
    }
    const frac = Math.min(1, Math.max(0.1, params.reduceFraction ?? 1));
    const qty = frac >= 0.999 ? existing.quantity : rQty(existing.quantity * frac);
    return {
      approved: true,
      rejectionReason: null,
      approvedNotionalUsd: r2(qty * referencePrice),
      approvedQty: qty,
      stopLossPrice: null,
      takeProfitPrice: null,
    };
  }

  // BUY validations (strict deterministic limits — NEVER bypassable by models or strategies)
  if (params.globalKillSwitchActive) {
    return reject("Blocked: global emergency kill switch is active.");
  }
  if (account.killSwitchTriggered) {
    return reject(`Blocked: kill switch active (${account.killSwitchReason || "drawdown limit"}).`);
  }
  if (!account.reconciled) {
    return reject(
      `Blocked: accounting reconciliation mismatch ($${account.reconciliationDiffUsd.toFixed(2)}); new buys suspended until reconciled.`
    );
  }
  if (Array.isArray(config.suspendedSymbols) && config.suspendedSymbols.includes(symbol)) {
    return reject(`Blocked: ${symbol} is suspended by risk policy.`);
  }
  const maxDailyOrders = config.maxOrderFrequencyPerDay ?? 24;
  if (typeof params.ordersTodayCount === "number" && params.ordersTodayCount >= maxDailyOrders) {
    return reject(`Blocked: daily order frequency limit reached (${params.ordersTodayCount}/${maxDailyOrders}).`);
  }
  const maxSlip = config.maxPermittedSlippageBps ?? 35;
  if (typeof params.estimatedSlippageBps === "number" && params.estimatedSlippageBps > maxSlip) {
    return reject(
      `Blocked: estimated execution slippage (${params.estimatedSlippageBps.toFixed(1)} bps) exceeds limit (${maxSlip} bps).`
    );
  }
  if (account.dailyDrawdownPct >= config.maxDailyDrawdown * 100) {
    return reject(
      `Blocked: daily drawdown limit hit (${account.dailyDrawdownPct.toFixed(2)}% >= ${(config.maxDailyDrawdown * 100).toFixed(1)}%).`
    );
  }
  if (existing) {
    return reject(`Blocked: duplicate open spot position already exists for ${symbol}.`);
  }
  if (positions.length >= config.maxOpenPositions) {
    return reject(`Blocked: maximum open positions limit reached (${positions.length}/${config.maxOpenPositions}).`);
  }

  const equity = Math.max(0, account.totalEquityUsd);
  const minCashReserveUsd = equity * config.minCashReserve;
  const deployableCash = Math.max(0, account.availableCashUsd - minCashReserveUsd);

  if (deployableCash < 25) {
    return reject(
      `Blocked: minimum cash reserve (${(config.minCashReserve * 100).toFixed(0)}%) leaves insufficient deployable cash ($${deployableCash.toFixed(2)}).`
    );
  }

  const safeStopPct = Math.min(0.10, Math.max(0.01, stopPct));
  const safeTpPct = Math.min(0.25, Math.max(safeStopPct * 1.4, takeProfitPct));

  // Risk-based position sizing capped by allocation, absolute notional cap & deployable cash
  const riskBudgetUsd = equity * config.maxRiskPerTrade;
  const riskSizedNotional = riskBudgetUsd / safeStopPct;
  const allocationCapUsd = equity * config.maxPositionAllocation;
  const absoluteNotionalCapUsd = config.maxPositionNotionalUsd ?? Math.max(5_000, account.initialBalanceUsd * 0.5);
  const costFactor = 1 + (config.tradingFeeBps + config.slippageBps) / 10_000;
  const maxCashNotional = deployableCash / costFactor;

  const approvedNotionalUsd = r2(Math.min(riskSizedNotional, allocationCapUsd, absoluteNotionalCapUsd, maxCashNotional));
  if (approvedNotionalUsd < 20) {
    return reject(`Blocked: risk-capped notional too small ($${approvedNotionalUsd.toFixed(2)} < $20 minimum).`);
  }

  const approvedQty = rQty(approvedNotionalUsd / referencePrice);
  const stopLossPrice = rPrice(referencePrice * (1 - safeStopPct));
  const takeProfitPrice = rPrice(referencePrice * (1 + safeTpPct));

  return {
    approved: true,
    rejectionReason: null,
    approvedNotionalUsd,
    approvedQty,
    stopLossPrice,
    takeProfitPrice,
  };
}

export function executeSimulatedBuy(params: {
  cycleId: string;
  idempotencyKey: string;
  symbol: string;
  instrumentIdentity?: AatInstrumentIdentity;
  referencePrice: number;
  executionPriceSource?: AatOrderRecord["executionPriceSource"];
  spreadBps: number;
  extraSlippageBps?: number;
  qty: number;
  stopLossPrice: number;
  takeProfitPrice: number;
  strategyId: AatStrategyId | "ENSEMBLE";
  modelVersion: string;
  regime: AatMarketRegime;
  reason: string;
  account: AatAccountState;
  positions: AatPositionRecord[];
  orders: AatOrderRecord[];
  ledger: AatLedgerEntry[];
  config: AatConfig;
  nowUtc?: string;
}): AatOrderRecord {
  assertPaperOnlyConfig(params.config);
  const nowUtc = params.nowUtc ?? new Date().toISOString();
  const extraSlip = Math.max(0, params.extraSlippageBps ?? 0);
  const slipFrac = (params.config.slippageBps + extraSlip + params.spreadBps * 0.5) / 10_000;
  const feeFrac = params.config.tradingFeeBps / 10_000;
  const baseNotional = r2(params.qty * params.referencePrice);
  const slippageUsd = r2(baseNotional * slipFrac);
  const fillPrice = rPrice(params.referencePrice * (1 + slipFrac));
  const feeUsd = r2((baseNotional + slippageUsd) * feeFrac);
  const totalDebit = r2(baseNotional + slippageUsd + feeUsd);

  const orderId = `ord-buy-${params.symbol}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

  // Final atomic cash guard (spot-only: cash must never go negative)
  if (!Number.isFinite(baseNotional) || baseNotional <= 0 || totalDebit > params.account.cashUsd + 0.01) {
    const rejected: AatOrderRecord = {
      id: orderId,
      cycleId: params.cycleId,
      idempotencyKey: params.idempotencyKey,
      symbol: params.symbol,
      side: "BUY",
      type: "MARKET",
      state: "REJECTED",
      requestedQty: params.qty,
      filledQty: 0,
      referencePrice: rPrice(params.referencePrice),
      fillPrice: 0,
      executionPriceSource: params.executionPriceSource ?? "CLOSED_BAR_CLOSE_DELAYED",
      notionalUsd: baseNotional,
      feeUsd: 0,
      slippageUsd: 0,
      spreadUsd: 0,
      stopLossPrice: params.stopLossPrice,
      takeProfitPrice: params.takeProfitPrice,
      strategyId: params.strategyId,
      modelVersion: params.modelVersion,
      reason: params.reason,
      rejectionReason: "Insufficient cash after simulated fee and slippage.",
      createdAtUtc: nowUtc,
      filledAtUtc: null,
    };
    params.orders.unshift(rejected);
    return rejected;
  }

  // Update cash & immutable ledger (exact accounting: costBasis = baseNotional; fee & slippage tracked explicitly)
  params.account.cashUsd = r2(params.account.cashUsd - baseNotional);
  params.ledger.unshift({
    id: `led-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
    cycleId: params.cycleId,
    orderId,
    type: "BUY_FILL",
    symbol: params.symbol,
    amountUsd: -baseNotional,
    cashAfterUsd: params.account.cashUsd,
    note: `Spot BUY ${params.qty} ${params.symbol} @ $${params.referencePrice.toFixed(2)} (simulated)`,
    timestampUtc: nowUtc,
  });

  if (slippageUsd > 0) {
    params.account.cashUsd = r2(params.account.cashUsd - slippageUsd);
    params.account.totalSlippageUsd = r2(params.account.totalSlippageUsd + slippageUsd);
    params.ledger.unshift({
      id: `led-slip-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      cycleId: params.cycleId,
      orderId,
      type: "SLIPPAGE",
      symbol: params.symbol,
      amountUsd: -slippageUsd,
      cashAfterUsd: params.account.cashUsd,
      note: `Simulated execution slippage + half-spread (${(slipFrac * 10000).toFixed(1)} bps).`,
      timestampUtc: nowUtc,
    });
  }

  if (feeUsd > 0) {
    params.account.cashUsd = r2(params.account.cashUsd - feeUsd);
    params.account.totalFeesUsd = r2(params.account.totalFeesUsd + feeUsd);
    params.ledger.unshift({
      id: `led-fee-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      cycleId: params.cycleId,
      orderId,
      type: "FEE",
      symbol: params.symbol,
      amountUsd: -feeUsd,
      cashAfterUsd: params.account.cashUsd,
      note: `Simulated spot trading fee (${params.config.tradingFeeBps} bps).`,
      timestampUtc: nowUtc,
    });
  }

  params.account.totalTurnoverUsd = r2(params.account.totalTurnoverUsd + baseNotional);

  params.positions.push({
    symbol: params.symbol,
    instrumentIdentity: params.instrumentIdentity,
    quantity: params.qty,
    avgEntryPrice: rPrice(params.referencePrice),
    currentPrice: rPrice(params.referencePrice),
    marketValueUsd: baseNotional,
    costBasisUsd: baseNotional,
    unrealizedPnlUsd: 0,
    unrealizedPnlPct: 0,
    stopLossPrice: params.stopLossPrice,
    takeProfitPrice: params.takeProfitPrice,
    trailingStopPrice: params.stopLossPrice,
    strategyId: params.strategyId,
    modelVersion: params.modelVersion,
    openedAtUtc: nowUtc,
    peakPrice: rPrice(params.referencePrice),
    regimeAtEntry: params.regime,
  });

  const order: AatOrderRecord = {
    id: orderId,
    cycleId: params.cycleId,
    idempotencyKey: params.idempotencyKey,
    symbol: params.symbol,
    side: "BUY",
    type: "MARKET",
    state: "FILLED",
    requestedQty: params.qty,
    filledQty: params.qty,
    referencePrice: rPrice(params.referencePrice),
    fillPrice,
    executionPriceSource: params.executionPriceSource ?? "CLOSED_BAR_CLOSE_DELAYED",
    notionalUsd: baseNotional,
    feeUsd,
    slippageUsd,
    spreadUsd: r2((baseNotional * (params.spreadBps * 0.5)) / 10_000),
    stopLossPrice: params.stopLossPrice,
    takeProfitPrice: params.takeProfitPrice,
    strategyId: params.strategyId,
    modelVersion: params.modelVersion,
    reason: params.reason,
    rejectionReason: null,
    createdAtUtc: nowUtc,
    filledAtUtc: nowUtc,
  };
  params.orders.unshift(order);
  reconcileAccount(params.account, params.positions, nowUtc);
  return order;
}

export function executeSimulatedSell(params: {
  cycleId: string;
  idempotencyKey: string;
  symbol: string;
  referencePrice: number;
  executionPriceSource?: AatOrderRecord["executionPriceSource"];
  spreadBps: number;
  extraSlippageBps?: number;
  qty: number;
  strategyId: AatStrategyId | "ENSEMBLE" | "RISK_ENGINE";
  modelVersion: string;
  reason: string;
  account: AatAccountState;
  positions: AatPositionRecord[];
  orders: AatOrderRecord[];
  closedTrades: AatClosedTradeRecord[];
  ledger: AatLedgerEntry[];
  config: AatConfig;
  nowUtc?: string;
}): { order: AatOrderRecord; closedTrade: AatClosedTradeRecord } | null {
  assertPaperOnlyConfig(params.config);
  const idx = params.positions.findIndex((p) => p.symbol === params.symbol);
  if (idx < 0) return null;

  const pos = params.positions[idx];
  const nowUtc = params.nowUtc ?? new Date().toISOString();
  const sellQty = Math.min(pos.quantity, params.qty);
  if (!Number.isFinite(sellQty) || sellQty <= 0) return null;

  const fullClose = sellQty >= pos.quantity - 1e-9;
  const costSlice = fullClose ? pos.costBasisUsd : r2(pos.costBasisUsd * (sellQty / pos.quantity));
  const grossProceeds = r2(sellQty * params.referencePrice);
  const extraSlip = Math.max(0, params.extraSlippageBps ?? 0);
  const slipFrac = (params.config.slippageBps + extraSlip + params.spreadBps * 0.5) / 10_000;
  const feeFrac = params.config.tradingFeeBps / 10_000;
  const slippageUsd = r2(grossProceeds * slipFrac);
  const fillPrice = rPrice(params.referencePrice * (1 - slipFrac));
  const feeUsd = r2(Math.max(0, grossProceeds - slippageUsd) * feeFrac);
  const grossPnlUsd = r2(grossProceeds - costSlice);
  const netPnlUsd = r2(grossPnlUsd - feeUsd - slippageUsd);
  const returnPct = costSlice > 0 ? r2((netPnlUsd / costSlice) * 100) : 0;

  const orderId = `ord-sell-${params.symbol}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

  params.account.cashUsd = r2(params.account.cashUsd + grossProceeds);
  params.ledger.unshift({
    id: `led-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
    cycleId: params.cycleId,
    orderId,
    type: "SELL_FILL",
    symbol: params.symbol,
    amountUsd: grossProceeds,
    cashAfterUsd: params.account.cashUsd,
    note: `Spot SELL ${sellQty} ${params.symbol} @ $${params.referencePrice.toFixed(2)} (simulated)`,
    timestampUtc: nowUtc,
  });

  if (slippageUsd > 0) {
    params.account.cashUsd = r2(params.account.cashUsd - slippageUsd);
    params.account.totalSlippageUsd = r2(params.account.totalSlippageUsd + slippageUsd);
    params.ledger.unshift({
      id: `led-slip-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      cycleId: params.cycleId,
      orderId,
      type: "SLIPPAGE",
      symbol: params.symbol,
      amountUsd: -slippageUsd,
      cashAfterUsd: params.account.cashUsd,
      note: `Simulated exit slippage + half-spread (${(slipFrac * 10000).toFixed(1)} bps).`,
      timestampUtc: nowUtc,
    });
  }

  if (feeUsd > 0) {
    params.account.cashUsd = r2(params.account.cashUsd - feeUsd);
    params.account.totalFeesUsd = r2(params.account.totalFeesUsd + feeUsd);
    params.ledger.unshift({
      id: `led-fee-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      cycleId: params.cycleId,
      orderId,
      type: "FEE",
      symbol: params.symbol,
      amountUsd: -feeUsd,
      cashAfterUsd: params.account.cashUsd,
      note: `Simulated spot trading fee (${params.config.tradingFeeBps} bps).`,
      timestampUtc: nowUtc,
    });
  }

  params.account.realizedPnlUsd = r2(params.account.realizedPnlUsd + grossPnlUsd);
  params.account.totalTurnoverUsd = r2(params.account.totalTurnoverUsd + grossProceeds);

  if (fullClose) {
    params.positions.splice(idx, 1);
  } else {
    pos.quantity = rQty(pos.quantity - sellQty);
    pos.costBasisUsd = r2(pos.costBasisUsd - costSlice);
    pos.marketValueUsd = r2(pos.quantity * params.referencePrice);
  }

  // Risk-adjusted reward score: net return penalized by fees/slippage & asymmetric loss aversion
  const rawReward = costSlice > 0 ? netPnlUsd / costSlice : 0;
  const rewardScore = Math.round((rawReward >= 0 ? rawReward * 10 : rawReward * 15) * 1000) / 1000;

  const closedTrade: AatClosedTradeRecord = {
    id: `trd-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    symbol: params.symbol,
    strategyId: pos.strategyId,
    modelVersion: pos.modelVersion,
    entryPrice: pos.avgEntryPrice,
    exitPrice: rPrice(params.referencePrice),
    quantity: sellQty,
    grossPnlUsd,
    feesUsd: feeUsd,
    slippageUsd,
    netPnlUsd,
    returnPct,
    openedAtUtc: pos.openedAtUtc,
    closedAtUtc: nowUtc,
    regimeAtEntry: pos.regimeAtEntry,
    exitReason: params.reason,
    rewardScore,
  };
  params.closedTrades.unshift(closedTrade);

  const order: AatOrderRecord = {
    id: orderId,
    cycleId: params.cycleId,
    idempotencyKey: params.idempotencyKey,
    symbol: params.symbol,
    side: "SELL",
    type: "MARKET",
    state: "FILLED",
    requestedQty: sellQty,
    filledQty: sellQty,
    referencePrice: rPrice(params.referencePrice),
    fillPrice,
    executionPriceSource: params.executionPriceSource ?? "CLOSED_BAR_CLOSE_DELAYED",
    notionalUsd: grossProceeds,
    feeUsd,
    slippageUsd,
    spreadUsd: r2((grossProceeds * (params.spreadBps * 0.5)) / 10_000),
    stopLossPrice: null,
    takeProfitPrice: null,
    strategyId: params.strategyId,
    modelVersion: params.modelVersion,
    reason: params.reason,
    rejectionReason: null,
    createdAtUtc: nowUtc,
    filledAtUtc: nowUtc,
  };
  params.orders.unshift(order);
  reconcileAccount(params.account, params.positions, nowUtc);
  return { order, closedTrade };
}
