/**
 * Client for the protected ML/NN durable-persistence API (`/api/ml/*`).
 * All calls ride the authenticated server session cookie (`credentials: include`).
 * The app remains strictly read-only for markets — these endpoints only move
 * research/model state, never orders.
 */

import { apiFetch } from "./authApi";
import type { MlCheckpoint, MlSampleRow } from "../quant/mlPipeline";
import { markServerDirty } from "./localSyncBuffer";

export interface MlModelStatus {
  status: "warmup" | "calibrated" | "degraded";
  modelVersion: number;
  symbol: string;
  timeframe: string;
  sampleCount: number;
  oosAccuracyPct: number;
  oosBrier: number;
  trainedThroughTs: number;
  updatedAt: string;
  historyLen: number;
  rollbackTargets: number[];
}

export interface MlRunSummary {
  ts: string;
  durationMs: number;
  sampleCount: number;
  promoted: boolean;
  reason: string;
}

export interface MlStatusResponse {
  ok: boolean;
  storageBackend: "firestore" | "local-fallback";
  storageNotice: string | null;
  model: MlModelStatus | null;
  sampleCount: number;
  lastRuns: MlRunSummary[];
}

function scopeParams(symbol: string, tf: string): string {
  return `?symbol=${encodeURIComponent(symbol)}&timeframe=${encodeURIComponent(tf)}`;
}

export async function fetchMlStatus(symbol: string, tf: string): Promise<MlStatusResponse | null> {
  const res = await apiFetch(`/api/ml/status${scopeParams(symbol, tf)}`, { method: "GET" });
  if (!res.ok) return null;
  return (await res.json()) as MlStatusResponse;
}

/** Pushes closed-candle training samples (server-side deterministic dedup + daily batching). */
export async function pushMlSamples(
  symbol: string,
  tf: string,
  horizonBars: number,
  samples: MlSampleRow[]
): Promise<{ ok: boolean; inserted: number; totalDay: number } | null> {
  if (!samples.length) return null;
  const res = await apiFetch(`/api/ml/samples${scopeParams(symbol, tf)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ symbol, timeframe: tf, horizonBars, samples: samples.slice(0, 250) }),
  });
  if (!res.ok) return null;
  const result = (await res.json()) as { ok: boolean; inserted: number; totalDay: number };
  if (result.inserted > 0) markServerDirty();
  return result;
}

export interface MlTrainResult {
  ok: boolean;
  promoted: boolean;
  reason: string;
  modelVersion: number | null;
  modelStatus: string | null;
  oosAccuracyPct: number;
  oosBrier: number;
  sampleCount: number;
  error?: string;
}

export async function triggerMlTrain(
  symbol: string,
  tf: string,
  opts?: { horizonBars?: number; seed?: number }
): Promise<MlTrainResult> {
  const res = await apiFetch(`/api/ml/train${scopeParams(symbol, tf)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      symbol,
      timeframe: tf,
      horizonBars: opts?.horizonBars,
      seed: opts?.seed,
    }),
  });
  const data = (await res.json().catch(() => ({}))) as Partial<MlTrainResult>;
  if (!res.ok || !data.ok) {
    return {
      ok: false,
      promoted: false,
      reason: "rejected",
      modelVersion: null,
      modelStatus: null,
      oosAccuracyPct: 0,
      oosBrier: 0,
      sampleCount: 0,
      error: (data as { error?: string }).error || "Train request failed.",
    };
  }
  markServerDirty();
  return data as MlTrainResult;
}

export async function rollbackMl(
  symbol: string,
  tf: string,
  target?: "newest" | number
): Promise<{ ok: boolean; modelVersion: number | null; modelStatus: string | null; error?: string }> {
  const res = await apiFetch(`/api/ml/rollback${scopeParams(symbol, tf)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ symbol, timeframe: tf, target: target ?? "newest" }),
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; modelVersion?: number | null; modelStatus?: string | null; error?: string };
  if (!res.ok || !data?.ok) {
    return { ok: false, modelVersion: null, modelStatus: null, error: data?.error || "Rollback failed." };
  }
  markServerDirty();
  return { ok: true, modelVersion: data.modelVersion ?? null, modelStatus: data.modelStatus ?? null };
}

export async function exportMlCheckpoint(symbol: string, tf: string): Promise<MlCheckpoint | null> {
  const res = await apiFetch(`/api/ml/export${scopeParams(symbol, tf)}`, { method: "GET" });
  if (!res.ok) return null;
  const data = (await res.json().catch(() => null)) as { ok?: boolean; checkpoint?: MlCheckpoint } | null;
  return data?.ok ? (data.checkpoint ?? null) : null;
}
