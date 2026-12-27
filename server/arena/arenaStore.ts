/**
 * Per-Profile Compact 4-Document Persistence Adapter for the Multi-Profile Trading Arena.
 * Reuses the single `AuthAndSyncStore` (Turso / Firestore / local JSON fallback).
 *
 * Strictly isolated per market profile (`gold`, `crypto`, `forex`):
 *   users/global_sim_arena_v1/sim_arena/{profileId}__arena_config_state
 *   users/global_sim_arena_v1/sim_arena/{profileId}__arena_weights
 *   users/global_sim_arena_v1/sim_arena/{profileId}__arena_ledger
 *   users/global_sim_arena_v1/sim_arena/{profileId}__arena_replay_meta
 */

import type { MlPersistenceAdapter } from "../ml/mlStore";
import type { ArenaPersistenceSnapshot } from "../../src/quant/arenaEngine";
import type { ArenaProfileId, ArenaSerializedWeightsDoc } from "../../src/quant/arenaTypes";
import type { CompactPerTransition } from "../../src/quant/arenaNeuralNet";

const ARENA_OWNER_ID = "global_sim_arena_v1";
const ARENA_SUB = "sim_arena";

function docKey(profileId: ArenaProfileId, suffix: string): string {
  return `${profileId}__${suffix}`;
}

type BatchCapableMlAdapter = MlPersistenceAdapter & {
  setUserSubDocsBatch?: (
    userId: string,
    subCollection: string,
    docs: Array<{ docId: string; data: Record<string, unknown> }>
  ) => Promise<void>;
};

export class ArenaStore {
  constructor(private readonly store: BatchCapableMlAdapter) {}

  async getStatus() {
    return this.store.getStatus();
  }

  async load(profileId: ArenaProfileId = "gold"): Promise<Partial<ArenaPersistenceSnapshot> | null> {
    const [stateDoc, weightsDoc, ledgerDoc, replayDoc] = await Promise.all([
      this.store.getUserSubDoc(ARENA_OWNER_ID, ARENA_SUB, docKey(profileId, "arena_config_state")),
      this.store.getUserSubDoc(ARENA_OWNER_ID, ARENA_SUB, docKey(profileId, "arena_weights")),
      this.store.getUserSubDoc(ARENA_OWNER_ID, ARENA_SUB, docKey(profileId, "arena_ledger")),
      this.store.getUserSubDoc(ARENA_OWNER_ID, ARENA_SUB, docKey(profileId, "arena_replay_meta")),
    ]);
    if (!stateDoc && !weightsDoc && !ledgerDoc && !replayDoc) {
      return null;
    }

    return {
      ...(stateDoc ?? {}),
      ...(ledgerDoc ?? {}),
      weightsDoc: (weightsDoc?.weightsDoc as ArenaSerializedWeightsDoc | undefined) ?? undefined,
      compactReplay: Array.isArray(replayDoc?.compactReplay)
        ? (replayDoc.compactReplay as CompactPerTransition[])
        : [],
      generationHistory: Array.isArray(replayDoc?.generationHistory)
        ? (replayDoc.generationHistory as ArenaPersistenceSnapshot["generationHistory"])
        : [],
    } as Partial<ArenaPersistenceSnapshot>;
  }

  async save(
    snap: ArenaPersistenceSnapshot,
    includeWeights = true,
    profileId: ArenaProfileId = "gold"
  ): Promise<void> {
    const docs: Array<{ docId: string; data: Record<string, unknown> }> = [
      {
        docId: docKey(profileId, "arena_config_state"),
        data: {
          config: snap.config,
          generation: snap.generation,
          totalTicks: snap.totalTicks,
          lastTickAtUtc: snap.lastTickAtUtc,
          lastTickDurationMs: snap.lastTickDurationMs,
          lastHealthWakeAtUtc: snap.lastHealthWakeAtUtc,
          lastTickError: snap.lastTickError,
          warmStartCompleted: snap.warmStartCompleted,
          warmStartBarsCount: snap.warmStartBarsCount,
          championId: snap.championId,
          agents: snap.agents,
          activeMarkets: snap.activeMarkets,
          skippedMarkets: snap.skippedMarkets,
        },
      },
      {
        docId: docKey(profileId, "arena_ledger"),
        data: {
          equityCurve: snap.equityCurve,
          lossHistory: snap.lossHistory,
          recentClosedTrades: snap.recentClosedTrades,
          recentEvents: snap.recentEvents ?? [],
        },
      },
      {
        docId: docKey(profileId, "arena_replay_meta"),
        data: {
          compactReplay: snap.compactReplay.slice(0, 120),
          generationHistory: snap.generationHistory.slice(0, 30),
        },
      },
    ];

    if (includeWeights) {
      docs.push({
        docId: docKey(profileId, "arena_weights"),
        data: {
          weightsDoc: snap.weightsDoc,
        },
      });
    }

    if (typeof this.store.setUserSubDocsBatch === "function") {
      await this.store.setUserSubDocsBatch(ARENA_OWNER_ID, ARENA_SUB, docs);
      return;
    }

    await Promise.all(
      docs.map((item) => this.store.setUserSubDoc(ARENA_OWNER_ID, ARENA_SUB, item.docId, item.data))
    );
  }
}
