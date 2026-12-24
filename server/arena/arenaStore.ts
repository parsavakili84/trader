/**
 * Compact 4-document Firestore persistence adapter for the Autonomous Trading Arena.
 * Reuses the single `firebase-admin` instance + local JSON fallback in `AuthAndSyncStore`.
 *
 * Layout (strictly server-side only; `firestore.rules` denies all direct client access):
 *   users/global_sim_arena_v1/sim_arena/arena_config_state  -> config, generation, agents, active/skipped markets
 *   users/global_sim_arena_v1/sim_arena/arena_weights       -> int16-quantized checksummed brain checkpoints
 *   users/global_sim_arena_v1/sim_arena/arena_ledger        -> equity curve, loss history, recent closed trades
 *   users/global_sim_arena_v1/sim_arena/arena_replay_meta   -> compact top-priority PER buffer + generation history
 */

import type { MlPersistenceAdapter } from "../ml/mlStore";
import type { ArenaPersistenceSnapshot } from "../../src/quant/arenaEngine";
import type { ArenaSerializedWeightsDoc } from "../../src/quant/arenaTypes";
import type { CompactPerTransition } from "../../src/quant/arenaNeuralNet";

const ARENA_OWNER_ID = "global_sim_arena_v1";
const ARENA_SUB = "sim_arena";

const DOC_STATE = "arena_config_state";
const DOC_WEIGHTS = "arena_weights";
const DOC_LEDGER = "arena_ledger";
const DOC_REPLAY = "arena_replay_meta";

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

  async load(): Promise<Partial<ArenaPersistenceSnapshot> | null> {
    const [stateDoc, weightsDoc, ledgerDoc, replayDoc] = await Promise.all([
      this.store.getUserSubDoc(ARENA_OWNER_ID, ARENA_SUB, DOC_STATE),
      this.store.getUserSubDoc(ARENA_OWNER_ID, ARENA_SUB, DOC_WEIGHTS),
      this.store.getUserSubDoc(ARENA_OWNER_ID, ARENA_SUB, DOC_LEDGER),
      this.store.getUserSubDoc(ARENA_OWNER_ID, ARENA_SUB, DOC_REPLAY),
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

  async save(snap: ArenaPersistenceSnapshot, includeWeights = true): Promise<void> {
    const docs: Array<{ docId: string; data: Record<string, unknown> }> = [
      {
        docId: DOC_STATE,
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
        docId: DOC_LEDGER,
        data: {
          equityCurve: snap.equityCurve,
          lossHistory: snap.lossHistory,
          recentClosedTrades: snap.recentClosedTrades,
          recentEvents: snap.recentEvents ?? [],
        },
      },
      {
        docId: DOC_REPLAY,
        data: {
          compactReplay: snap.compactReplay.slice(0, 120),
          generationHistory: snap.generationHistory.slice(0, 30),
        },
      },
    ];

    if (includeWeights) {
      docs.push({
        docId: DOC_WEIGHTS,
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
