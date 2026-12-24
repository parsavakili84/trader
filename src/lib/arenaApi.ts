/**
 * Client wrapper for the authenticated Autonomous Real-Market Trading Arena API (`/api/sim-arena/*`).
 * Uses existing `apiFetch` session cookie + CSRF origin handling.
 */

import { apiFetch } from "./authApi";
import type {
  ArenaAlertsRuntimeStatus,
  ArenaConfig,
  ArenaStatePayload,
} from "../quant/arenaTypes";
import { markServerDirty } from "./localSyncBuffer";

export interface ArenaTickResponse {
  ok: boolean;
  busy?: boolean;
  skippedCooldown?: boolean;
  tradesOpened?: number;
  tradesClosed?: number;
  evolved?: boolean;
  durationMs?: number;
  state?: ArenaStatePayload;
  error?: string;
}

export async function fetchArenaState(): Promise<ArenaStatePayload> {
  const res = await apiFetch("/api/sim-arena/state", { method: "GET" });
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

export async function triggerArenaTick(): Promise<ArenaTickResponse> {
  const res = await apiFetch("/api/sim-arena/tick", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  const data = (await res.json().catch(() => ({}))) as ArenaTickResponse;
  if (!res.ok && !data.busy) {
    throw new Error(data.error || "Live arena tick failed.");
  }
  if (data.ok) markServerDirty();
  return data;
}

export async function triggerArenaWarmStart(): Promise<{
  ok: boolean;
  barsProcessed: number;
  transitionsLearned: number;
  state: ArenaStatePayload;
}> {
  const res = await apiFetch("/api/sim-arena/warm-start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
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

export async function triggerArenaEvolve(): Promise<ArenaStatePayload> {
  const res = await apiFetch("/api/sim-arena/evolve", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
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

export async function updateArenaConfig(partial: Partial<ArenaConfig>): Promise<ArenaStatePayload> {
  const res = await apiFetch("/api/sim-arena/config", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(partial),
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

export async function resetArena(keepBrains: boolean): Promise<ArenaStatePayload> {
  const res = await apiFetch("/api/sim-arena/reset", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ keepBrains }),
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

export async function sendArenaAlertsTest(): Promise<{
  email: { attempted: boolean; ok: boolean; error?: string };
  telegram: { attempted: boolean; ok: boolean; error?: string };
}> {
  const res = await apiFetch("/api/sim-arena/alerts/test", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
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
