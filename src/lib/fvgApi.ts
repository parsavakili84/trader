import { apiFetch } from "./authApi";
import type { Timeframe } from "../quant/types";
import type {
  FvgBotConfig,
  FvgPaperTrade,
  FvgTradePlan,
  HtfTrendBias,
  HtfTrendState,
} from "../quant/fvgBotStrategy";

export interface FvgServerEventDto {
  id: string;
  timestampUtc: string;
  symbol: string;
  kind: "TRIGGER_LONG" | "TRIGGER_SHORT" | "TP1_HIT" | "TP2_HIT" | "TP3_HIT" | "SL_HIT";
  severity: "BULLISH" | "BEARISH" | "INFO";
  titleEn: string;
  titleFa: string;
  bodyEn: string;
  bodyFa: string;
}

export interface FvgSymbolSummaryDto {
  symbol: string;
  timeframe: Timeframe;
  spotPrice: number;
  activeBullZones: number;
  activeBearZones: number;
  htf4h: HtfTrendState;
  htf1d: HtfTrendState;
  combinedHtfBias: HtfTrendBias;
  triggeredPlan: FvgTradePlan | null;
  topActivePlan: FvgTradePlan | null;
  updatedAtUtc: string;
}

export interface FvgStateDto {
  ownerId: string;
  storageBackend: string;
  dirty: boolean;
  config: FvgBotConfig;
  watchlistSymbols: string[];
  timeframe: Timeframe;
  paperTrades: FvgPaperTrade[];
  recentEvents: FvgServerEventDto[];
  symbolSummaries: Record<string, FvgSymbolSummaryDto>;
  lastTickAtUtc: string | null;
  lastTickDurationMs: number;
  lastTickError: string | null;
  totalTicks: number;
  updatedAtUtc: string;
}

async function reqJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await apiFetch(path, {
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    ...init,
  });
  const data = (await res.json()) as T & { ok?: boolean; error?: string };
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

export async function fetchFvgServerState(): Promise<FvgStateDto> {
  const data = await reqJson<{ ok: boolean; state: FvgStateDto }>("/api/fvg/state");
  return data.state;
}

export async function saveFvgServerConfig(payload: {
  config?: Partial<FvgBotConfig>;
  watchlistSymbols?: string[];
  timeframe?: Timeframe;
  flushNow?: boolean;
}): Promise<FvgStateDto> {
  const data = await reqJson<{ ok: boolean; state: FvgStateDto }>("/api/fvg/config", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return data.state;
}

export async function openFvgServerTrade(trade: FvgPaperTrade): Promise<FvgStateDto> {
  const data = await reqJson<{ ok: boolean; state: FvgStateDto }>("/api/fvg/trades", {
    method: "POST",
    body: JSON.stringify({ trade }),
  });
  return data.state;
}

export async function closeFvgServerTrade(tradeId: string, exitPrice?: number): Promise<FvgStateDto> {
  const data = await reqJson<{ ok: boolean; state: FvgStateDto }>(
    `/api/fvg/trades/${encodeURIComponent(tradeId)}/close`,
    {
      method: "POST",
      body: JSON.stringify({ exitPrice }),
    }
  );
  return data.state;
}

export async function saveFvgServerTradeNotes(
  tradeId: string,
  payload: { note?: string; tags?: string[] }
): Promise<FvgStateDto> {
  const data = await reqJson<{ ok: boolean; state: FvgStateDto }>(
    `/api/fvg/trades/${encodeURIComponent(tradeId)}/notes`,
    {
      method: "PATCH",
      body: JSON.stringify(payload),
    }
  );
  return data.state;
}

export async function clearFvgServerTrades(): Promise<FvgStateDto> {
  const data = await reqJson<{ ok: boolean; state: FvgStateDto }>("/api/fvg/trades", {
    method: "DELETE",
  });
  return data.state;
}

export async function runFvgServerTick(): Promise<FvgStateDto> {
  const data = await reqJson<{ ok: boolean; state: FvgStateDto }>("/api/fvg/tick", {
    method: "POST",
  });
  return data.state;
}
