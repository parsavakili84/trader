/**
 * Client wrapper for the authenticated Autonomous Real-Market Trading Arena API (`/api/sim-arena/*`).
 * Uses existing `apiFetch` session cookie + CSRF origin handling.
 */

import { apiFetch } from "./authApi";
import type {
  ArenaAlertsRuntimeStatus,
  ArenaConfig,
  ArenaProfileId,
  ArenaProfileSummary,
  ArenaStatePayload,
} from "../quant/arenaTypes";
import { markServerDirty } from "./localSyncBuffer";
import type { MarketSpecialistSummary } from "../quant/deepMarketTrainer";
import type { Timeframe } from "../quant/types";

export interface ArenaTickResponse {
  ok: boolean;
  profileId?: ArenaProfileId;
  busy?: boolean;
  skippedCooldown?: boolean;
  tradesOpened?: number;
  tradesClosed?: number;
  evolved?: boolean;
  durationMs?: number;
  state?: ArenaStatePayload;
  error?: string;
}

export interface ArenaTickAllResponse {
  ok: boolean;
  results: Array<{
    profileId: ArenaProfileId;
    ok: boolean;
    busy?: boolean;
    skippedCooldown?: boolean;
    tradesOpened: number;
    tradesClosed: number;
    evolved: boolean;
    durationMs: number;
    error?: string;
  }>;
  profiles: ArenaProfileSummary[];
  state?: ArenaStatePayload;
  error?: string;
}

export async function fetchArenaProfilesOverview(): Promise<ArenaProfileSummary[]> {
  const res = await apiFetch("/api/sim-arena/profiles", { method: "GET" });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    profiles?: ArenaProfileSummary[];
    error?: string;
  };
  if (!res.ok || !data.ok || !Array.isArray(data.profiles)) {
    throw new Error(data.error || "Failed to load arena profiles.");
  }
  return data.profiles;
}

export async function fetchArenaState(profileId: ArenaProfileId = "gold"): Promise<ArenaStatePayload> {
  const res = await apiFetch(`/api/sim-arena/state?profile=${encodeURIComponent(profileId)}`, { method: "GET" });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    state?: ArenaStatePayload;
    error?: string;
  };
  if (!res.ok || !data.ok || !data.state) {
    throw new Error(data.error || "Failed to load Trading Arena state.");
  }
  return data.state;
}

export async function triggerArenaTick(profileId: ArenaProfileId = "gold"): Promise<ArenaTickResponse> {
  const res = await apiFetch(`/api/sim-arena/tick?profile=${encodeURIComponent(profileId)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ profileId }),
  });
  const data = (await res.json().catch(() => ({}))) as ArenaTickResponse;
  if (!res.ok && !data.busy) {
    throw new Error(data.error || "Live arena tick failed.");
  }
  if (data.ok) markServerDirty();
  return data;
}

export async function triggerAllArenaProfilesTick(
  activeProfileId: ArenaProfileId = "gold"
): Promise<ArenaTickAllResponse> {
  const res = await apiFetch(`/api/sim-arena/tick-all?profile=${encodeURIComponent(activeProfileId)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ profileId: activeProfileId }),
  });
  const data = (await res.json().catch(() => ({}))) as ArenaTickAllResponse;
  if (!res.ok || !data.ok) {
    throw new Error(data.error || "Parallel arena profiles tick failed.");
  }
  markServerDirty();
  return data;
}

export async function triggerArenaWarmStart(profileId: ArenaProfileId = "gold"): Promise<{
  ok: boolean;
  barsProcessed: number;
  transitionsLearned: number;
  state: ArenaStatePayload;
}> {
  const res = await apiFetch(`/api/sim-arena/warm-start?profile=${encodeURIComponent(profileId)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ profileId }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    barsProcessed?: number;
    transitionsLearned?: number;
    state?: ArenaStatePayload;
    error?: string;
  };
  if (!res.ok || !data.ok || !data.state) {
    throw new Error(data.error || "Real-history warm-start failed.");
  }
  markServerDirty();
  return {
    ok: true,
    barsProcessed: data.barsProcessed ?? 0,
    transitionsLearned: data.transitionsLearned ?? 0,
    state: data.state,
  };
}

export async function triggerArenaEvolve(profileId: ArenaProfileId = "gold"): Promise<ArenaStatePayload> {
  const res = await apiFetch(`/api/sim-arena/evolve?profile=${encodeURIComponent(profileId)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ profileId }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    state?: ArenaStatePayload;
    error?: string;
  };
  if (!res.ok || !data.ok || !data.state) {
    throw new Error(data.error || "Generation evolution failed.");
  }
  markServerDirty();
  return data.state;
}

export async function updateArenaConfig(
  partial: Partial<ArenaConfig>,
  profileId: ArenaProfileId = "gold"
): Promise<ArenaStatePayload> {
  const res = await apiFetch(`/api/sim-arena/config?profile=${encodeURIComponent(profileId)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...partial, profileId }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    state?: ArenaStatePayload;
    error?: string;
  };
  if (!res.ok || !data.ok || !data.state) {
    throw new Error(data.error || "Failed to update arena configuration.");
  }
  markServerDirty();
  return data.state;
}

export async function resetArena(
  keepBrains: boolean,
  profileId: ArenaProfileId = "gold"
): Promise<ArenaStatePayload> {
  const res = await apiFetch(`/api/sim-arena/reset?profile=${encodeURIComponent(profileId)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ keepBrains, profileId }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    state?: ArenaStatePayload;
    error?: string;
  };
  if (!res.ok || !data.ok || !data.state) {
    throw new Error(data.error || "Failed to reset arena.");
  }
  markServerDirty();
  return data.state;
}

export async function fetchArenaAlertsStatus(): Promise<ArenaAlertsRuntimeStatus> {
  const res = await apiFetch("/api/sim-arena/alerts/status", { method: "GET" });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    status?: ArenaAlertsRuntimeStatus;
  };
  if (!res.ok || !data.ok || !data.status) {
    return { emailConfigured: false, telegramConfigured: false };
  }
  return data.status;
}

export async function sendArenaAlertsTest(profileId: ArenaProfileId = "gold"): Promise<{
  email: { attempted: boolean; ok: boolean; error?: string };
  telegram: { attempted: boolean; ok: boolean; error?: string };
}> {
  const res = await apiFetch(`/api/sim-arena/alerts/test?profile=${encodeURIComponent(profileId)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ profileId }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    result?: {
      email: { attempted: boolean; ok: boolean; error?: string };
      telegram: { attempted: boolean; ok: boolean; error?: string };
    };
    error?: string;
  };
  if (!res.ok || !data.ok || !data.result) {
    throw new Error(data.error || "Failed to send Arena test alert.");
  }
  return data.result;
}

export interface MarketBrainsListResponse {
  ok: boolean;
  summaries: MarketSpecialistSummary[];
  busyScopes: string[];
  storageBackend: string;
}

export interface TrainMarketBrainResult {
  ok: boolean;
  summary?: MarketSpecialistSummary;
  promoted?: boolean;
  reason?: string;
  durationMs?: number;
  error?: string;
}

export interface TrainAllMarketBrainsResponse {
  ok: boolean;
  results: Array<{
    symbol: string;
    scopeKey: string;
    ok: boolean;
    promoted?: boolean;
    reason?: string;
    summary?: MarketSpecialistSummary;
    error?: string;
  }>;
  summaries: MarketSpecialistSummary[];
  busyScopes: string[];
  storageBackend: string;
}

export async function fetchMarketBrains(): Promise<MarketBrainsListResponse> {
  const res = await apiFetch("/api/sim-arena/market-brains", { method: "GET" });
  const data = (await res.json().catch(() => ({}))) as Partial<MarketBrainsListResponse> & { error?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.error || "Failed to load isolated market brains.");
  }
  return {
    ok: true,
    summaries: Array.isArray(data.summaries) ? data.summaries : [],
    busyScopes: Array.isArray(data.busyScopes) ? data.busyScopes : [],
    storageBackend: String(data.storageBackend || "local-fallback"),
  };
}

export async function trainIsolatedMarketBrain(params: {
  symbol: string;
  timeframe: Timeframe;
  epochs?: number;
  years?: number;
  forcePromote?: boolean;
}): Promise<TrainMarketBrainResult> {
  const res = await apiFetch("/api/sim-arena/market-brains/train", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  const data = (await res.json().catch(() => ({}))) as TrainMarketBrainResult;
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `Failed to train isolated market brain for ${params.symbol}.`);
  }
  markServerDirty();
  return data;
}

export async function trainAllMarketBrainsSeparately(params: {
  symbols: string[];
  timeframe: Timeframe;
  epochs?: number;
  years?: number;
}): Promise<TrainAllMarketBrainsResponse> {
  const res = await apiFetch("/api/sim-arena/market-brains/train-all", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  const data = (await res.json().catch(() => ({}))) as Partial<TrainAllMarketBrainsResponse> & { error?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.error || "Sequential multi-market training failed.");
  }
  markServerDirty();
  return {
    ok: true,
    results: Array.isArray(data.results) ? data.results : [],
    summaries: Array.isArray(data.summaries) ? data.summaries : [],
    busyScopes: Array.isArray(data.busyScopes) ? data.busyScopes : [],
    storageBackend: String(data.storageBackend || "local-fallback"),
  };
}

