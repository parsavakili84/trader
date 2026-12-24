/**
 * Typed client wrapper for Autonomous AI Trader (AAT) v1.0.0 API (`/api/v1/*`).
 */

import { apiFetch } from "./authApi";
import { markServerDirty } from "./localSyncBuffer";
import type {
  AatClosedTradeRecord,
  AatConfig,
  AatCycleAuditRecord,
  AatLedgerEntry,
  AatModelVersionMeta,
  AatOrderRecord,
  AatPredictionRecord,
  AatPromotionAuditRecord,
  AatReportRecord,
  AatStatusPayload,
  AatTrainingRunRecord,
} from "../aat/types";

export async function fetchAatStatus(): Promise<AatStatusPayload> {
  const res = await apiFetch("/api/v1/agent/status", { method: "GET" });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; status?: AatStatusPayload; error?: string };
  if (!res.ok || !data.ok || !data.status) {
    throw new Error(data.error || "Failed to load AAT status.");
  }
  return data.status;
}

export async function runAatCycle(idempotencyKey?: string): Promise<{
  ok: boolean;
  busy?: boolean;
  audit?: AatCycleAuditRecord;
  status: AatStatusPayload;
}> {
  const res = await apiFetch("/api/v1/jobs/run-cycle", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ idempotencyKey: idempotencyKey || `manual-${Date.now()}` }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    busy?: boolean;
    audit?: AatCycleAuditRecord;
    status?: AatStatusPayload;
    error?: string;
  };
  if ((!res.ok && res.status !== 409) || !data.status) {
    throw new Error(data.error || "Failed to execute AAT cycle.");
  }
  if (data.ok) markServerDirty();
  return { ok: Boolean(data.ok), busy: data.busy, audit: data.audit, status: data.status };
}

export async function pauseAatAgent(): Promise<AatStatusPayload> {
  const res = await apiFetch("/api/v1/agent/pause", { method: "POST" });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; status?: AatStatusPayload; error?: string };
  if (!res.ok || !data.status) throw new Error(data.error || "Failed to pause AAT.");
  markServerDirty();
  return data.status;
}

export async function resumeAatAgent(): Promise<AatStatusPayload> {
  const res = await apiFetch("/api/v1/agent/resume", { method: "POST" });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; status?: AatStatusPayload; error?: string };
  if (!res.ok || !data.status) throw new Error(data.error || "Failed to resume AAT.");
  markServerDirty();
  return data.status;
}

export async function resetAatDrift(): Promise<AatStatusPayload> {
  const res = await apiFetch("/api/v1/agent/reset-drift", { method: "POST" });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; status?: AatStatusPayload; error?: string };
  if (!res.ok || !data.status) throw new Error(data.error || "Failed to reset drift baseline.");
  markServerDirty();
  return data.status;
}

export async function setAatKillSwitch(action: "ENGAGE" | "CLEAR", reason?: string): Promise<{ ok: boolean; message: string; status: AatStatusPayload }> {
  const res = await apiFetch("/api/v1/agent/kill-switch", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, reason }),
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string; status?: AatStatusPayload; error?: string };
  if (!res.ok || !data.status) throw new Error(data.error || "Failed to update kill switch.");
  markServerDirty();
  return { ok: Boolean(data.ok), message: data.message || "", status: data.status };
}

export async function suspendAatSymbol(symbol: string, suspend: boolean): Promise<{ ok: boolean; suspendedSymbols: string[]; status: AatStatusPayload }> {
  const res = await apiFetch("/api/v1/agent/suspend-symbol", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ symbol, suspend }),
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; suspendedSymbols?: string[]; status?: AatStatusPayload; error?: string };
  if (!res.ok || !data.status) throw new Error(data.error || "Failed to update symbol suspension.");
  markServerDirty();
  return { ok: Boolean(data.ok), suspendedSymbols: data.suspendedSymbols ?? [], status: data.status };
}

export async function fetchAatTrades(limit = 50): Promise<{
  orders: AatOrderRecord[];
  closedTrades: AatClosedTradeRecord[];
  ledger: AatLedgerEntry[];
}> {
  const res = await apiFetch(`/api/v1/trades?limit=${limit}`, { method: "GET" });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    orders?: AatOrderRecord[];
    closedTrades?: AatClosedTradeRecord[];
    ledger?: AatLedgerEntry[];
  };
  if (!res.ok || !data.ok) throw new Error("Failed to load AAT trades.");
  return {
    orders: data.orders ?? [],
    closedTrades: data.closedTrades ?? [],
    ledger: data.ledger ?? [],
  };
}

export async function fetchAatPredictions(limit = 60): Promise<{
  predictions: AatPredictionRecord[];
  pendingCount: number;
  resolvedCount: number;
}> {
  const res = await apiFetch(`/api/v1/predictions?limit=${limit}`, { method: "GET" });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    predictions?: AatPredictionRecord[];
    pendingCount?: number;
    resolvedCount?: number;
  };
  if (!res.ok || !data.ok) throw new Error("Failed to load AAT predictions.");
  return {
    predictions: data.predictions ?? [],
    pendingCount: data.pendingCount ?? 0,
    resolvedCount: data.resolvedCount ?? 0,
  };
}

export async function fetchAatLearning(): Promise<{
  trainingRuns: AatTrainingRunRecord[];
  scalerCount: number;
  championTrainedSamples: number;
  challengerTrainedSamples: number;
  sgdTrainedSamples: number;
}> {
  const res = await apiFetch("/api/v1/learning", { method: "GET" });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    trainingRuns?: AatTrainingRunRecord[];
    scalerCount?: number;
    championTrainedSamples?: number;
    challengerTrainedSamples?: number;
    sgdTrainedSamples?: number;
  };
  if (!res.ok || !data.ok) throw new Error("Failed to load AAT learning data.");
  return {
    trainingRuns: data.trainingRuns ?? [],
    scalerCount: data.scalerCount ?? 0,
    championTrainedSamples: data.championTrainedSamples ?? 0,
    challengerTrainedSamples: data.challengerTrainedSamples ?? 0,
    sgdTrainedSamples: data.sgdTrainedSamples ?? 0,
  };
}

export async function fetchAatModels(): Promise<{
  modelVersions: AatModelVersionMeta[];
  promotions: AatPromotionAuditRecord[];
  canRollback: boolean;
}> {
  const res = await apiFetch("/api/v1/models", { method: "GET" });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    modelVersions?: AatModelVersionMeta[];
    promotions?: AatPromotionAuditRecord[];
    canRollback?: boolean;
  };
  if (!res.ok || !data.ok) throw new Error("Failed to load AAT models.");
  return {
    modelVersions: data.modelVersions ?? [],
    promotions: data.promotions ?? [],
    canRollback: Boolean(data.canRollback),
  };
}

export async function rollbackAatModel(): Promise<{ ok: boolean; message: string; status: AatStatusPayload }> {
  const res = await apiFetch("/api/v1/models/rollback", { method: "POST" });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string; status?: AatStatusPayload; error?: string };
  if (!res.ok || !data.status) throw new Error(data.error || "Rollback failed.");
  markServerDirty();
  return { ok: Boolean(data.ok), message: data.message || "", status: data.status };
}

export async function promoteAatChallenger(
  forceManual = true
): Promise<{ ok: boolean; promoted: boolean; message: string; status: AatStatusPayload }> {
  const res = await apiFetch("/api/v1/models/promote", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ forceManual }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    promoted?: boolean;
    message?: string;
    status?: AatStatusPayload;
    error?: string;
  };
  if (!res.ok || !data.status) throw new Error(data.error || "Challenger promotion failed.");
  if (data.promoted) markServerDirty();
  return {
    ok: Boolean(data.ok),
    promoted: Boolean(data.promoted),
    message: data.message || "",
    status: data.status,
  };
}

export async function generateAatReport(period: "DAILY" | "WEEKLY" | "MATURITY"): Promise<AatReportRecord> {
  const res = await apiFetch("/api/v1/reports/generate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ period }),
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; report?: AatReportRecord; error?: string };
  if (!res.ok || !data.report) throw new Error(data.error || "Failed to generate report.");
  markServerDirty();
  return data.report;
}

export async function updateAatSettings(partial: Partial<AatConfig>): Promise<AatStatusPayload> {
  const res = await apiFetch("/api/v1/settings", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(partial),
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; status?: AatStatusPayload; error?: string };
  if (!res.ok || !data.status) throw new Error(data.error || "Failed to save AAT settings.");
  markServerDirty();
  return data.status;
}

// AAT v2.0 Institutional Quantitative Trading Desk API Wrappers
import type { AatDeskEvaluation, AatJournalEntry } from "../aat/deskAgents";
import type { AatAdvancedMarketContext, AatOrderBookSnapshot } from "../aat/marketContext";
import type { CalibrationReport, MonteCarloStressResult } from "../aat/quantValidation";
import type { AatExecutionQualitySummary, AatPortfolioRiskSnapshot } from "../aat/riskPortfolioV2";
import type { RelativeStrengthRankItem, StrategyBacktestResult, StrategyRegistryEntry } from "../aat/strategiesV2";

export interface AatDeskPayload {
  deskVersion: string;
  marketContexts: AatAdvancedMarketContext[];
  deskEvaluations: AatDeskEvaluation[];
  strategyRegistry: StrategyRegistryEntry[];
  relativeStrengthRanking: RelativeStrengthRankItem[];
  strategyBacktests: StrategyBacktestResult[];
  calibrationReport: CalibrationReport | null;
  driftPsi: number;
  validationReport: MonteCarloStressResult | null;
  portfolioRisk: AatPortfolioRiskSnapshot | null;
  executionSummary: AatExecutionQualitySummary | null;
}

export async function fetchAatDesk(): Promise<AatDeskPayload> {
  const res = await apiFetch("/api/v1/desk", { method: "GET" });
  const data = (await res.json().catch(() => ({}))) as AatDeskPayload & { ok?: boolean; error?: string };
  if (!res.ok || !data.ok) throw new Error(data.error || "Failed to load AAT desk data.");
  return data;
}

export async function fetchAatDeskRisk(): Promise<{
  portfolioRisk: AatPortfolioRiskSnapshot | null;
  configLimits: {
    maxOpenPositions: number;
    maxPositionAllocation: number;
    minCashReserve: number;
    maxRiskPerTrade: number;
    maxDailyDrawdown: number;
    maxPortfolioDrawdown: number;
    portfolioHeatLimitPct: number;
  };
  driftPsi: number;
  calibrationReport: CalibrationReport | null;
}> {
  const res = await apiFetch("/api/v1/desk/risk", { method: "GET" });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    portfolioRisk: AatPortfolioRiskSnapshot | null;
    configLimits: {
      maxOpenPositions: number;
      maxPositionAllocation: number;
      minCashReserve: number;
      maxRiskPerTrade: number;
      maxDailyDrawdown: number;
      maxPortfolioDrawdown: number;
      portfolioHeatLimitPct: number;
    };
    driftPsi: number;
    calibrationReport: CalibrationReport | null;
    error?: string;
  };
  if (!res.ok || !data.ok) throw new Error(data.error || "Failed to load risk metrics.");
  return data;
}

export async function fetchAatDeskJournal(limit = 60): Promise<{ entries: AatJournalEntry[]; total: number }> {
  const res = await apiFetch(`/api/v1/desk/journal?limit=${limit}`, { method: "GET" });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    entries?: AatJournalEntry[];
    total?: number;
    error?: string;
  };
  if (!res.ok || !data.ok) throw new Error(data.error || "Failed to load trade journal.");
  return { entries: data.entries ?? [], total: data.total ?? 0 };
}

export async function fetchAatDeskExecution(): Promise<{
  executionSummary: AatExecutionQualitySummary | null;
  orderBooks: AatOrderBookSnapshot[];
  recentOrders: AatOrderRecord[];
  volumeProfileNote: string;
}> {
  const res = await apiFetch("/api/v1/desk/execution", { method: "GET" });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    executionSummary: AatExecutionQualitySummary | null;
    orderBooks?: AatOrderBookSnapshot[];
    recentOrders?: AatOrderRecord[];
    volumeProfileNote?: string;
    error?: string;
  };
  if (!res.ok || !data.ok) throw new Error(data.error || "Failed to load execution analytics.");
  return {
    executionSummary: data.executionSummary ?? null,
    orderBooks: data.orderBooks ?? [],
    recentOrders: data.recentOrders ?? [],
    volumeProfileNote: data.volumeProfileNote || "OHLCV-derived approximation (not true exchange order book).",
  };
}

export async function runAatValidation(): Promise<{
  validationReport: MonteCarloStressResult;
  strategyBacktests: StrategyBacktestResult[];
  calibrationReport: CalibrationReport;
  driftPsi: number;
  symbolEvaluated: string;
  barsUsed: number;
}> {
  const res = await apiFetch("/api/v1/desk/validate", { method: "POST" });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    validationReport?: MonteCarloStressResult;
    strategyBacktests?: StrategyBacktestResult[];
    calibrationReport?: CalibrationReport;
    driftPsi?: number;
    symbolEvaluated?: string;
    barsUsed?: number;
    error?: string;
  };
  if (!res.ok || !data.ok || !data.validationReport || !data.calibrationReport) {
    throw new Error(data.error || "Validation lab run failed.");
  }
  return {
    validationReport: data.validationReport,
    strategyBacktests: data.strategyBacktests ?? [],
    calibrationReport: data.calibrationReport,
    driftPsi: data.driftPsi ?? 0,
    symbolEvaluated: data.symbolEvaluated ?? "BTCUSDT",
    barsUsed: data.barsUsed ?? 0,
  };
}

