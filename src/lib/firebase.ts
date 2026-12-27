/**
 * Firebase Authentication (Google Sign-In) & Cloud Firestore Persistence Layer
 * for Market Radar Learned ML/RL Model Memory and Multi-Year Historical Training Runs.
 *
 * Adheres strictly to firebase-blueprint.json and firestore.rules:
 * - Uses named database from firebase-applet-config.json (`firestoreDatabaseId`).
 * - Runs startup connectivity probe via `getDocFromServer(doc(db, 'test', 'connection'))`.
 * - Wraps every Firestore operation with structured `handleFirestoreError`.
 * - Enforces programmatic payload clamping synchronized with blueprint constraints.
 */

import { initializeApp, getApps, getApp } from "firebase/app";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
  type User,
} from "firebase/auth";
import {
  getFirestore,
  initializeFirestore,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  collection,
  query,
  where,
  orderBy,
  limit,
  serverTimestamp,
  type Timestamp,
} from "firebase/firestore";
import firebaseConfig from "../../firebase-applet-config.json";
import {
  normalizeMemorySymbol,
  normalizePersistedRlMemory,
  type PersistedRlMemory,
} from "../quant/deepRlModel";
import type { ChartDrawing } from "../quant/chartDrawings";
import { sanitizeAudioAlertConfig, type AudioAlertConfig } from "./audioAlerts";
import type { PaperTrade, PaperTradeStatus } from "../quant/paperAndRisk";
import type {
  HistoricalTrainingRunRecord,
  JournalEntry,
  MarketRegime,
  NotificationSettings,
  Timeframe,
  UserConfig,
  WorkspaceTab,
} from "../quant/types";

export const isFirebaseConfigured = Boolean(
  firebaseConfig?.projectId &&
    firebaseConfig.projectId !== "remixed-project-id" &&
    firebaseConfig?.apiKey &&
    firebaseConfig?.firestoreDatabaseId
);

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);

// Use HTTP long-polling in browser environments to avoid WebChannel 10s stalls
// behind proxies, VPNs, antivirus buffers, or sandboxed preview iframes.
function createFirestoreInstance() {
  if (typeof window === "undefined") {
    return getFirestore(app, firebaseConfig.firestoreDatabaseId);
  }
  try {
    return initializeFirestore(
      app,
      {
        experimentalForceLongPolling: true,
        experimentalLongPollingOptions: { timeoutSeconds: 20 },
      },
      firebaseConfig.firestoreDatabaseId
    );
  } catch {
    return getFirestore(app, firebaseConfig.firestoreDatabaseId);
  }
}

export const db = createFirestoreInstance();
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();

export enum OperationType {
  CREATE = "create",
  UPDATE = "update",
  DELETE = "delete",
  LIST = "list",
  GET = "get",
  WRITE = "write",
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error("Firestore Error: ", JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection(): Promise<void> {
  if (!isFirebaseConfigured || typeof window === "undefined") return;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await getDocFromServer(doc(db, "test", "connection"));
      return;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (msg.includes("the client is offline")) {
        if (attempt === 0) {
          await new Promise((resolve) => setTimeout(resolve, 1500));
          continue;
        }
        if (typeof navigator !== "undefined" && navigator.onLine === false) {
          return;
        }
        console.error("Please check your Firebase configuration.");
      }
      // Permission denied confirms the Firestore backend is reachable and enforcing rules.
      return;
    }
  }
}

void testConnection();

const ensuredUserUids = new Set<string>();
const inFlightEnsureProfile = new Map<string, Promise<void>>();
const docWriteQueues = new Map<string, Promise<void>>();

function enqueueDocWrite<T>(path: string, task: () => Promise<T>): Promise<T> {
  const prev = docWriteQueues.get(path) ?? Promise.resolve();
  const next = prev.then(task, task);
  const cleanup = next.then(
    () => {
      if (docWriteQueues.get(path) === cleanup) {
        docWriteQueues.delete(path);
      }
    },
    () => {
      if (docWriteQueues.get(path) === cleanup) {
        docWriteQueues.delete(path);
      }
    }
  );
  docWriteQueues.set(path, cleanup);
  return next;
}

export function subscribeToAuth(callback: (user: User | null) => void): () => void {
  return onAuthStateChanged(auth, (user) => {
    if (!user) {
      ensuredUserUids.clear();
      inFlightEnsureProfile.clear();
    }
    callback(user);
  });
}

export async function signInWithGoogle(): Promise<User> {
  const result = await signInWithPopup(auth, googleProvider);
  await ensureUserProfile(result.user);
  return result.user;
}

export async function signOutUser(): Promise<void> {
  ensuredUserUids.clear();
  inFlightEnsureProfile.clear();
  await signOut(auth);
}

const VALID_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

function assertValidId(id: string, label: string): string {
  const clean = id.trim();
  if (!VALID_ID_REGEX.test(clean)) {
    throw new Error(`Invalid ${label} format.`);
  }
  return clean;
}

function sanitizeDisplayName(name: string | null | undefined): string {
  return (name ?? "Researcher").trim().slice(0, 120);
}

function timestampToIso(ts: unknown): string {
  if (ts && typeof ts === "object" && "toDate" in ts && typeof (ts as Timestamp).toDate === "function") {
    return (ts as Timestamp).toDate().toISOString();
  }
  if (typeof ts === "string" && ts.length > 0) return ts;
  return new Date().toISOString();
}

export async function ensureUserProfile(user: User): Promise<void> {
  const uid = assertValidId(user.uid, "uid");
  if (ensuredUserUids.has(uid)) return;

  const existingPromise = inFlightEnsureProfile.get(uid);
  if (existingPromise) return existingPromise;

  const path = `users/${uid}`;
  const run = enqueueDocWrite(path, async () => {
    if (ensuredUserUids.has(uid)) return;
    if (auth.currentUser?.uid !== uid) return;

    const ref = doc(db, "users", uid);
    let snap;
    try {
      snap = await getDoc(ref);
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, path);
    }

    if (!snap.exists()) {
      try {
        await setDoc(ref, {
          uid,
          displayName: sanitizeDisplayName(user.displayName),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, path);
      }
    } else {
      const existingData = snap.data() as Record<string, unknown> | undefined;
      const nextName = sanitizeDisplayName(user.displayName);
      const allowedKeys = new Set(["uid", "displayName", "createdAt", "updatedAt"]);
      const hasCleanShape =
        Boolean(existingData) &&
        existingData?.uid === uid &&
        existingData?.createdAt != null &&
        Object.keys(existingData!).every((k) => allowedKeys.has(k));
      if (hasCleanShape && existingData?.displayName !== nextName) {
        try {
          await updateDoc(ref, {
            displayName: nextName,
            updatedAt: serverTimestamp(),
          });
        } catch (error) {
          handleFirestoreError(error, OperationType.UPDATE, path);
        }
      }
    }

    ensuredUserUids.add(uid);
  }).finally(() => {
    inFlightEnsureProfile.delete(uid);
  });

  inFlightEnsureProfile.set(uid, run);
  return run;
}

export async function loadCloudModelMemory(
  uid: string,
  symbol: string
): Promise<PersistedRlMemory | null> {
  const safeUid = assertValidId(uid, "uid");
  const safeSym = normalizeMemorySymbol(symbol);
  const path = `users/${safeUid}/modelMemories/${safeSym}`;
  try {
    const snap = await getDoc(doc(db, "users", safeUid, "modelMemories", safeSym));
    if (!snap.exists()) return null;
    return normalizePersistedRlMemory(snap.data(), safeSym);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function saveCloudModelMemory(
  uid: string,
  symbol: string,
  memory: PersistedRlMemory
): Promise<void> {
  const safeUid = assertValidId(uid, "uid");
  const safeSym = normalizeMemorySymbol(symbol);
  const clean = normalizePersistedRlMemory({ ...memory, symbol: safeSym }, safeSym);

  // Enforce blueprint volumetric caps verbatim before write
  const qKeys = Object.keys(clean.qTable);
  if (qKeys.length > 120) {
    for (const k of qKeys.slice(0, qKeys.length - 120)) {
      delete clean.qTable[k];
      delete clean.visits[k];
    }
  }

  const mutableFields = {
    episodesLearned: clean.episodesLearned,
    scansCount: clean.scansCount,
    logBrierEma: clean.logBrierEma,
    dlBrierEma: clean.dlBrierEma,
    totalBarsTrained: clean.totalBarsTrained,
    deepTrainingCompleted: clean.deepTrainingCompleted,
    earliestBarUtc: clean.earliestBarUtc.slice(0, 40),
    latestBarUtc: clean.latestBarUtc.slice(0, 40),
    trainedTimeframes: clean.trainedTimeframes.slice(0, 5),
    qTable: clean.qTable,
    visits: clean.visits,
    summaryMetrics: clean.summaryMetrics,
    multiYearMl: clean.multiYearMl,
    updatedAt: serverTimestamp(),
  };

  const path = `users/${safeUid}/modelMemories/${safeSym}`;
  const ref = doc(db, "users", safeUid, "modelMemories", safeSym);

  await enqueueDocWrite(path, async () => {
    try {
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        await setDoc(ref, {
          ownerId: safeUid,
          symbol: safeSym,
          version: 2,
          ...mutableFields,
          createdAt: serverTimestamp(),
        });
      } else {
        await updateDoc(ref, mutableFields);
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  });
}

export async function deleteCloudModelMemory(uid: string, symbol: string): Promise<void> {
  const safeUid = assertValidId(uid, "uid");
  const safeSym = normalizeMemorySymbol(symbol);
  const path = `users/${safeUid}/modelMemories/${safeSym}`;
  try {
    const ref = doc(db, "users", safeUid, "modelMemories", safeSym);
    const snap = await getDoc(ref);
    if (snap.exists()) {
      await deleteDoc(ref);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function saveCloudTrainingRun(
  uid: string,
  run: Omit<HistoricalTrainingRunRecord, "id" | "createdAtUtc" | "persistedToCloud">
): Promise<HistoricalTrainingRunRecord> {
  const safeUid = assertValidId(uid, "uid");
  const safeSym = normalizeMemorySymbol(run.symbol);
  const runId = `run_${safeSym}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const path = `users/${safeUid}/trainingRuns/${runId}`;

  const clamp = (v: number, min: number, max: number) =>
    Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : min;

  const safeTimeframes = run.timeframes
    .filter((t) => typeof t === "string" && t.length > 0 && t.length <= 8)
    .slice(0, 5);
  const finalTimeframes = safeTimeframes.length > 0 ? safeTimeframes : ["1d"];

  const payload = {
    ownerId: safeUid,
    symbol: safeSym,
    status: "COMPLETED" as const,
    timeframes: finalTimeframes,
    earliestBarUtc: String(run.earliestBarUtc || "").slice(0, 40),
    latestBarUtc: String(run.latestBarUtc || "").slice(0, 40),
    totalBarsTrained: Math.round(clamp(run.totalBarsTrained, 0, 5_000_000)),
    episodesAdded: Math.round(clamp(run.episodesAdded, 0, 5_000_000)),
    totalEpisodes: Math.round(clamp(run.totalEpisodes, 0, 5_000_000)),
    rlCumulativeNetR: Math.round(clamp(run.rlCumulativeNetR, -10000, 10000) * 100) / 100,
    baselineCumulativeNetR:
      Math.round(clamp(run.baselineCumulativeNetR, -10000, 10000) * 100) / 100,
    rlMaxDrawdownR: Math.round(clamp(run.rlMaxDrawdownR, 0, 10000) * 100) / 100,
    oosAccuracyPct: Math.round(clamp(run.oosAccuracyPct, 0, 100) * 10) / 10,
    oosBrierScore: Math.round(clamp(run.oosBrierScore, 0, 1) * 1000) / 1000,
    avgMaeR: Math.round(clamp(run.avgMaeR, 0, 20) * 100) / 100,
    dataSource: String(run.dataSource || "Historical Feed").slice(0, 80),
    createdAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, "users", safeUid, "trainingRuns", runId), payload);
    return {
      id: runId,
      symbol: payload.symbol,
      status: "COMPLETED",
      timeframes: payload.timeframes,
      earliestBarUtc: payload.earliestBarUtc,
      latestBarUtc: payload.latestBarUtc,
      totalBarsTrained: payload.totalBarsTrained,
      episodesAdded: payload.episodesAdded,
      totalEpisodes: payload.totalEpisodes,
      rlCumulativeNetR: payload.rlCumulativeNetR,
      baselineCumulativeNetR: payload.baselineCumulativeNetR,
      rlMaxDrawdownR: payload.rlMaxDrawdownR,
      oosAccuracyPct: payload.oosAccuracyPct,
      oosBrierScore: payload.oosBrierScore,
      avgMaeR: payload.avgMaeR,
      dataSource: payload.dataSource,
      createdAtUtc: new Date().toISOString(),
      persistedToCloud: true,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function loadCloudTrainingRuns(
  uid: string,
  symbol?: string
): Promise<HistoricalTrainingRunRecord[]> {
  const safeUid = assertValidId(uid, "uid");
  const path = `users/${safeUid}/trainingRuns`;
  try {
    const q = query(
      collection(db, "users", safeUid, "trainingRuns"),
      where("ownerId", "==", safeUid),
      orderBy("createdAt", "desc"),
      limit(25)
    );
    const snap = await getDocs(q);
    const targetSym = symbol ? normalizeMemorySymbol(symbol) : null;
    const rows: HistoricalTrainingRunRecord[] = [];
    for (const d of snap.docs) {
      const data = d.data();
      const rowSym = normalizeMemorySymbol(String(data.symbol ?? "XAUUSD"));
      if (targetSym && rowSym !== targetSym) continue;
      rows.push({
        id: d.id,
        symbol: rowSym,
        status: "COMPLETED",
        timeframes: Array.isArray(data.timeframes) ? data.timeframes.map(String).slice(0, 5) : ["1d"],
        earliestBarUtc: String(data.earliestBarUtc ?? ""),
        latestBarUtc: String(data.latestBarUtc ?? ""),
        totalBarsTrained: Number(data.totalBarsTrained ?? 0),
        episodesAdded: Number(data.episodesAdded ?? 0),
        totalEpisodes: Number(data.totalEpisodes ?? 0),
        rlCumulativeNetR: Number(data.rlCumulativeNetR ?? 0),
        baselineCumulativeNetR: Number(data.baselineCumulativeNetR ?? 0),
        rlMaxDrawdownR: Number(data.rlMaxDrawdownR ?? 0),
        oosAccuracyPct: Number(data.oosAccuracyPct ?? 50),
        oosBrierScore: Number(data.oosBrierScore ?? 0.25),
        avgMaeR: Number(data.avgMaeR ?? 0.25),
        dataSource: String(data.dataSource ?? "Historical Feed"),
        createdAtUtc: timestampToIso(data.createdAt),
        persistedToCloud: true,
      });
    }
    return rows;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function clearCloudTrainingRuns(uid: string, symbol: string): Promise<void> {
  const safeUid = assertValidId(uid, "uid");
  const safeSym = normalizeMemorySymbol(symbol);
  const path = `users/${safeUid}/trainingRuns`;
  try {
    const q = query(
      collection(db, "users", safeUid, "trainingRuns"),
      where("ownerId", "==", safeUid),
      limit(50)
    );
    const snap = await getDocs(q);
    for (const d of snap.docs) {
      const rowSym = normalizeMemorySymbol(String(d.data().symbol ?? ""));
      if (rowSym === safeSym) {
        await deleteDoc(doc(db, "users", safeUid, "trainingRuns", d.id));
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

/* -------------------------------------------------------------------------- */
/*  User Preferences Sync (/users/{uid}/settings/preferences)                 */
/* -------------------------------------------------------------------------- */

export interface CloudUserPreferences {
  lang: "en" | "fa";
  watchlistPreset: UserConfig["watchlistPreset"];
  symbols: string[];
  primaryVenue: UserConfig["primaryVenue"];
  timeframeProfile: UserConfig["timeframeProfile"];
  scanIntervalSec: number;
  preferredMode: UserConfig["preferredMode"];
  wizardCompleted: boolean;
  auditorSpreadUsd: number;
  blackoutWindowMin: number;
  activeWorkspaceTab: WorkspaceTab;
  notifSettings: NotificationSettings;
}

const VALID_TABS: WorkspaceTab[] = ["overview", "aat", "fvg", "mirza", "arena", "ai_history", "smc_macro", "research"];
const VALID_PRESETS: UserConfig["watchlistPreset"][] = ["gold_focus", "crypto_majors", "custom"];
const VALID_PROFILES: UserConfig["timeframeProfile"][] = ["swing", "intraday", "position"];
const VALID_REGIMES: MarketRegime[] = [
  "TRENDING_BULL",
  "TRENDING_BEAR",
  "RANGING",
  "SQUEEZE",
  "HIGH_VOL_SHOCK",
];

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function sanitizePreferences(raw: Partial<CloudUserPreferences>): CloudUserPreferences {
  const cleanSymbols = Array.isArray(raw.symbols)
    ? raw.symbols
        .map((s) => normalizeMemorySymbol(String(s)))
        .filter((s, idx, arr) => s.length >= 3 && s.length <= 16 && arr.indexOf(s) === idx)
        .slice(0, 12)
    : [];
  const symbols = cleanSymbols.length > 0 ? cleanSymbols : ["XAUUSD", "PAXGUSDT", "BTCUSDT"];

  const notif = raw.notifSettings;
  const minTier: NotificationSettings["minTier"] =
    notif?.minTier === "TIER_1_ONLY" ? "TIER_1_ONLY" : "TIER_1_AND_2";
  const sessionFilter: NotificationSettings["sessionFilter"] =
    notif?.sessionFilter === "LONDON_NY_ONLY" ? "LONDON_NY_ONLY" : "ALL_HOURS";

  return {
    lang: raw.lang === "fa" ? "fa" : "en",
    watchlistPreset: VALID_PRESETS.includes(raw.watchlistPreset as UserConfig["watchlistPreset"])
      ? (raw.watchlistPreset as UserConfig["watchlistPreset"])
      : "gold_focus",
    symbols,
    primaryVenue: raw.primaryVenue === "bybit" ? "bybit" : "binance",
    timeframeProfile: VALID_PROFILES.includes(raw.timeframeProfile as UserConfig["timeframeProfile"])
      ? (raw.timeframeProfile as UserConfig["timeframeProfile"])
      : "swing",
    scanIntervalSec: Math.round(clampNum(raw.scanIntervalSec, 60, 86400, 300)),
    preferredMode: raw.preferredMode === "demo" ? "demo" : "live",
    wizardCompleted: Boolean(raw.wizardCompleted),
    auditorSpreadUsd: Math.round(clampNum(raw.auditorSpreadUsd, 0, 20, 0.35) * 100) / 100,
    blackoutWindowMin: Math.round(clampNum(raw.blackoutWindowMin, 5, 180, 45)),
    activeWorkspaceTab: VALID_TABS.includes(raw.activeWorkspaceTab as WorkspaceTab)
      ? (raw.activeWorkspaceTab as WorkspaceTab)
      : "overview",
    notifSettings: {
      minTier,
      bearishReversalOverride:
        typeof notif?.bearishReversalOverride === "boolean" ? notif.bearishReversalOverride : true,
      sessionFilter,
      cooldownMinutes: Math.round(clampNum(notif?.cooldownMinutes, 1, 1440, 30)),
    },
  };
}

export async function loadCloudUserPreferences(uid: string): Promise<CloudUserPreferences | null> {
  const safeUid = assertValidId(uid, "uid");
  const path = `users/${safeUid}/settings/preferences`;
  try {
    const snap = await getDoc(doc(db, "users", safeUid, "settings", "preferences"));
    if (!snap.exists()) return null;
    return sanitizePreferences(snap.data() as Partial<CloudUserPreferences>);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function saveCloudUserPreferences(
  uid: string,
  prefs: CloudUserPreferences
): Promise<void> {
  const safeUid = assertValidId(uid, "uid");
  const clean = sanitizePreferences(prefs);
  const path = `users/${safeUid}/settings/preferences`;
  const ref = doc(db, "users", safeUid, "settings", "preferences");

  const mutableFields = {
    lang: clean.lang,
    watchlistPreset: clean.watchlistPreset,
    symbols: clean.symbols,
    primaryVenue: clean.primaryVenue,
    timeframeProfile: clean.timeframeProfile,
    scanIntervalSec: clean.scanIntervalSec,
    preferredMode: clean.preferredMode,
    wizardCompleted: clean.wizardCompleted,
    auditorSpreadUsd: clean.auditorSpreadUsd,
    blackoutWindowMin: clean.blackoutWindowMin,
    activeWorkspaceTab: clean.activeWorkspaceTab,
    notifSettings: clean.notifSettings,
    updatedAt: serverTimestamp(),
  };

  await enqueueDocWrite(path, async () => {
    try {
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        await setDoc(ref, {
          ownerId: safeUid,
          ...mutableFields,
          createdAt: serverTimestamp(),
        });
      } else {
        await updateDoc(ref, mutableFields);
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  });
}

/* -------------------------------------------------------------------------- */
/*  Chart Drawings Sync (/users/{uid}/chartDrawings/{scopeKey})               */
/* -------------------------------------------------------------------------- */

const VALID_DRAWING_TYPES = new Set<ChartDrawing["type"]>([
  "trendline",
  "hline",
  "rect",
  "measure",
]);

function normalizeTimeframeScope(timeframe: string): string {
  const clean = timeframe.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8);
  return clean.length >= 2 ? clean : "1h";
}

function sanitizeChartDrawings(raw: unknown): ChartDrawing[] {
  if (!Array.isArray(raw)) return [];
  const out: ChartDrawing[] = [];
  for (const item of raw.slice(0, 60)) {
    if (!item || typeof item !== "object") continue;
    const d = item as Record<string, unknown>;
    const type = String(d.type ?? "") as ChartDrawing["type"];
    if (!VALID_DRAWING_TYPES.has(type)) continue;
    const p1 = d.p1 as Record<string, unknown> | undefined;
    const p2 = d.p2 as Record<string, unknown> | undefined;
    if (!p1 || !p2) continue;
    const t1 = Number(p1.time);
    const pr1 = Number(p1.price);
    const t2 = Number(p2.time);
    const pr2 = Number(p2.price);
    if (![t1, pr1, t2, pr2].every(Number.isFinite)) continue;
    const id = String(d.id ?? `draw_${Date.now()}_${out.length}`)
      .replace(/[^a-zA-Z0-9_-]/g, "_")
      .slice(0, 64);
    out.push({
      id: id || `draw_${out.length}`,
      type,
      p1: { time: Math.round(t1), price: Math.round(pr1 * 100000) / 100000 },
      p2: { time: Math.round(t2), price: Math.round(pr2 * 100000) / 100000 },
      createdAt: Math.round(clampNum(d.createdAt, 0, 9_999_999_999_999, Date.now())),
    });
  }
  return out;
}

export async function loadCloudChartDrawings(
  uid: string,
  symbol: string,
  timeframe: string
): Promise<ChartDrawing[] | null> {
  const safeUid = assertValidId(uid, "uid");
  const safeSym = normalizeMemorySymbol(symbol);
  const safeTf = normalizeTimeframeScope(timeframe);
  const scopeKey = `${safeSym}__${safeTf}`;
  const path = `users/${safeUid}/chartDrawings/${scopeKey}`;
  try {
    const snap = await getDoc(doc(db, "users", safeUid, "chartDrawings", scopeKey));
    if (!snap.exists()) return null;
    return sanitizeChartDrawings(snap.data()?.drawings);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function saveCloudChartDrawings(
  uid: string,
  symbol: string,
  timeframe: string,
  drawings: ChartDrawing[]
): Promise<void> {
  const safeUid = assertValidId(uid, "uid");
  const safeSym = normalizeMemorySymbol(symbol);
  const safeTf = normalizeTimeframeScope(timeframe);
  const scopeKey = `${safeSym}__${safeTf}`;
  const cleanDrawings = sanitizeChartDrawings(drawings);
  const path = `users/${safeUid}/chartDrawings/${scopeKey}`;
  const ref = doc(db, "users", safeUid, "chartDrawings", scopeKey);

  const mutableFields = {
    drawings: cleanDrawings,
    updatedAt: serverTimestamp(),
  };

  await enqueueDocWrite(path, async () => {
    try {
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        await setDoc(ref, {
          ownerId: safeUid,
          scopeKey,
          symbol: safeSym,
          timeframe: safeTf,
          ...mutableFields,
          createdAt: serverTimestamp(),
        });
      } else {
        await updateDoc(ref, mutableFields);
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  });
}

/* -------------------------------------------------------------------------- */
/*  Alert Journal Sync (/users/{uid}/journalEntries/{entryId})                */
/* -------------------------------------------------------------------------- */

const VALID_JOURNAL_STATUS = new Set<JournalEntry["outcomeStatus"]>([
  "PENDING",
  "WIN_2R",
  "WIN_1R",
  "LOSS_INVALIDATED",
  "EXPIRED_FLAT",
  "INCOMPLETE_GAP",
]);

function sanitizeJournalEntryId(rawId: string): string {
  const clean = rawId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 128);
  return clean.length > 0 ? clean : `entry_${Date.now()}`;
}

export async function loadCloudJournalEntries(uid: string): Promise<JournalEntry[]> {
  const safeUid = assertValidId(uid, "uid");
  const path = `users/${safeUid}/journalEntries`;
  try {
    const q = query(
      collection(db, "users", safeUid, "journalEntries"),
      where("ownerId", "==", safeUid),
      orderBy("signalTimeSec", "desc"),
      limit(60)
    );
    const snap = await getDocs(q);
    const entries: JournalEntry[] = [];
    for (const d of snap.docs) {
      const data = d.data();
      const outcomeRaw = String(data.outcomeStatus ?? "PENDING") as JournalEntry["outcomeStatus"];
      entries.push({
        id: String(data.entryId ?? d.id),
        symbol: normalizeMemorySymbol(String(data.symbol ?? "XAUUSD")),
        timeframe: normalizeTimeframeScope(String(data.timeframe ?? "1h")) as JournalEntry["timeframe"],
        signalTimeSec: Math.round(Number(data.signalTimeSec ?? 0)),
        sourceEngine: String(data.sourceEngine ?? "UNIFIED_CONFLUENCE") as JournalEntry["sourceEngine"],
        tier: String(data.tier ?? "TIER_2_MODERATE") as JournalEntry["tier"],
        direction: data.direction === "BEARISH" ? "BEARISH" : "BULLISH",
        score: Math.round(clampNum(data.score, 0, 100, 50)),
        regime: VALID_REGIMES.includes(String(data.regime) as MarketRegime)
          ? (String(data.regime) as MarketRegime)
          : "RANGING",
        entryPrice: Number(data.entryPrice ?? 0),
        invalidationLevel: Number(data.invalidationLevel ?? 0),
        target1_5R: Number(data.target1_5R ?? 0),
        target2R: Number(data.target2R ?? 0),
        supportingSummary: String(data.supportingSummary ?? "").slice(0, 240),
        conflictSummary: String(data.conflictSummary ?? "").slice(0, 240),
        outcomeStatus: VALID_JOURNAL_STATUS.has(outcomeRaw) ? outcomeRaw : "PENDING",
        netR: typeof data.netR === "number" && Number.isFinite(data.netR) ? data.netR : null,
        mfeR: typeof data.mfeR === "number" && Number.isFinite(data.mfeR) ? data.mfeR : null,
        maeR: typeof data.maeR === "number" && Number.isFinite(data.maeR) ? data.maeR : null,
        recordedAtUtc: String(data.recordedAtUtc ?? timestampToIso(data.createdAt)),
      });
    }
    return entries;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveCloudJournalEntries(
  uid: string,
  entries: JournalEntry[],
  alreadySyncedSigs?: Map<string, string>
): Promise<number> {
  const safeUid = assertValidId(uid, "uid");
  const batch = entries.slice(0, 20);
  let written = 0;

  for (const entry of batch) {
    const entryId = sanitizeJournalEntryId(entry.id);
    const sig = `${entry.outcomeStatus}:${entry.netR ?? "n"}:${entry.mfeR ?? "n"}:${entry.maeR ?? "n"}`;
    if (alreadySyncedSigs?.get(entryId) === sig) continue;

    const path = `users/${safeUid}/journalEntries/${entryId}`;
    const ref = doc(db, "users", safeUid, "journalEntries", entryId);
    const outcomeStatus: JournalEntry["outcomeStatus"] = VALID_JOURNAL_STATUS.has(entry.outcomeStatus)
      ? entry.outcomeStatus
      : "PENDING";

    const mutableFields = {
      outcomeStatus,
      netR: entry.netR === null ? null : Math.round(clampNum(entry.netR, -100, 100, 0) * 100) / 100,
      mfeR: entry.mfeR === null ? null : Math.round(clampNum(entry.mfeR, 0, 100, 0) * 100) / 100,
      maeR: entry.maeR === null ? null : Math.round(clampNum(entry.maeR, 0, 100, 0) * 100) / 100,
      updatedAt: serverTimestamp(),
    };

    await enqueueDocWrite(path, async () => {
      try {
        const snap = await getDoc(ref);
        if (!snap.exists()) {
          await setDoc(ref, {
            ownerId: safeUid,
            entryId,
            symbol: normalizeMemorySymbol(entry.symbol),
            timeframe: normalizeTimeframeScope(entry.timeframe),
            signalTimeSec: Math.round(clampNum(entry.signalTimeSec, 0, 9_999_999_999, 0)),
            sourceEngine: String(entry.sourceEngine).slice(0, 32),
            tier: String(entry.tier).slice(0, 24),
            direction: entry.direction === "BEARISH" ? "BEARISH" : "BULLISH",
            score: Math.round(clampNum(entry.score, 0, 100, 50)),
            regime: String(entry.regime || "RANGING").slice(0, 32),
            entryPrice: Math.round(clampNum(entry.entryPrice, 0, 10_000_000, 0) * 100000) / 100000,
            invalidationLevel:
              Math.round(clampNum(entry.invalidationLevel, 0, 10_000_000, 0) * 100000) / 100000,
            target1_5R: Math.round(clampNum(entry.target1_5R, 0, 10_000_000, 0) * 100000) / 100000,
            target2R: Math.round(clampNum(entry.target2R, 0, 10_000_000, 0) * 100000) / 100000,
            supportingSummary: String(entry.supportingSummary || "").slice(0, 240),
            conflictSummary: String(entry.conflictSummary || "").slice(0, 240),
            recordedAtUtc: String(entry.recordedAtUtc || new Date().toISOString()).slice(0, 40),
            ...mutableFields,
            createdAt: serverTimestamp(),
          });
        } else {
          const existingData = snap.data();
          if (
            existingData?.outcomeStatus !== mutableFields.outcomeStatus ||
            existingData?.netR !== mutableFields.netR ||
            existingData?.mfeR !== mutableFields.mfeR ||
            existingData?.maeR !== mutableFields.maeR
          ) {
            await updateDoc(ref, mutableFields);
          }
        }
        alreadySyncedSigs?.set(entryId, sig);
        written++;
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, path);
      }
    });
  }

  return written;
}

/* -------------------------------------------------------------------------- */
/*  Custom Audio Alert Preferences (/users/{uid}/settings/audioPreferences)   */
/* -------------------------------------------------------------------------- */

export async function loadCloudAudioPreferences(uid: string): Promise<AudioAlertConfig | null> {
  const safeUid = assertValidId(uid, "uid");
  const path = `users/${safeUid}/settings/audioPreferences`;
  try {
    const snap = await getDoc(doc(db, "users", safeUid, "settings", "audioPreferences"));
    if (!snap.exists()) return null;
    return sanitizeAudioAlertConfig(snap.data());
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function saveCloudAudioPreferences(
  uid: string,
  config: AudioAlertConfig
): Promise<void> {
  const safeUid = assertValidId(uid, "uid");
  const path = `users/${safeUid}/settings/audioPreferences`;
  const ref = doc(db, "users", safeUid, "settings", "audioPreferences");
  const clean = sanitizeAudioAlertConfig(config);

  const mutableFields = {
    volumePct: clean.volumePct,
    durationMs: clean.durationMs,
    profiles: {
      BULLISH_WATCH: { ...clean.profiles.BULLISH_WATCH },
      BEARISH_WARNING: { ...clean.profiles.BEARISH_WARNING },
      MACRO_ALERT: { ...clean.profiles.MACRO_ALERT },
    },
    updatedAt: serverTimestamp(),
  };

  await enqueueDocWrite(path, async () => {
    try {
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        await setDoc(ref, {
          ownerId: safeUid,
          ...mutableFields,
          createdAt: serverTimestamp(),
        });
      } else {
        await updateDoc(ref, mutableFields);
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  });
}

/* -------------------------------------------------------------------------- */
/*  Auto-Tracked Paper Trades Sync (/users/{uid}/paperTrades/{tradeId})       */
/* -------------------------------------------------------------------------- */

const VALID_PAPER_STATUS = new Set<PaperTradeStatus>([
  "OPEN",
  "HIT_2R",
  "HIT_1_5R",
  "HIT_SL",
  "CLOSED_MANUAL",
]);

function sanitizePaperTradeId(rawId: string): string {
  const clean = rawId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 128);
  return clean.length > 0 ? clean : `pt_${Date.now()}`;
}

export async function loadCloudPaperTrades(uid: string): Promise<PaperTrade[]> {
  const safeUid = assertValidId(uid, "uid");
  const path = `users/${safeUid}/paperTrades`;
  try {
    const q = query(
      collection(db, "users", safeUid, "paperTrades"),
      where("ownerId", "==", safeUid),
      orderBy("openedBarTime", "desc"),
      limit(60)
    );
    const snap = await getDocs(q);
    const out: PaperTrade[] = [];
    for (const d of snap.docs) {
      const data = d.data();
      const statusRaw = String(data.status ?? "OPEN") as PaperTradeStatus;
      out.push({
        id: String(data.tradeId ?? d.id),
        dedupKey: String(data.dedupKey ?? d.id).slice(0, 128),
        symbol: normalizeMemorySymbol(String(data.symbol ?? "XAUUSD")),
        timeframe: normalizeTimeframeScope(String(data.timeframe ?? "1h")) as Timeframe,
        direction: data.direction === "SELL" ? "SELL" : "BUY",
        strength: String(data.strength ?? "MODERATE_BUY").slice(0, 32),
        openedAtUtc: String(data.openedAtUtc ?? timestampToIso(data.createdAt)).slice(0, 40),
        openedBarTime: Math.round(clampNum(data.openedBarTime, 0, 9_999_999_999, 0)),
        entryPrice: Number(data.entryPrice ?? 0),
        stopLossPrice: Number(data.stopLossPrice ?? 0),
        target1_5R: Number(data.target1_5R ?? 0),
        target2R: Number(data.target2R ?? 0),
        riskUsd: Number(data.riskUsd ?? 0),
        lotSize: Number(data.lotSize ?? 0),
        units: Number(data.units ?? 0),
        unitLabel: String(data.unitLabel ?? "lot").slice(0, 16),
        currentPrice: Number(data.currentPrice ?? 0),
        unrealizedR: Number(data.unrealizedR ?? 0),
        status: VALID_PAPER_STATUS.has(statusRaw) ? statusRaw : "OPEN",
        closedAtUtc: data.closedAtUtc ? String(data.closedAtUtc).slice(0, 40) : null,
        realizedR:
          typeof data.realizedR === "number" && Number.isFinite(data.realizedR)
            ? data.realizedR
            : null,
        realizedUsd:
          typeof data.realizedUsd === "number" && Number.isFinite(data.realizedUsd)
            ? data.realizedUsd
            : null,
      });
    }
    return out;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveCloudPaperTrades(
  uid: string,
  trades: PaperTrade[],
  alreadySyncedSigs?: Map<string, string>
): Promise<number> {
  const safeUid = assertValidId(uid, "uid");
  const batch = trades.slice(0, 30);
  let written = 0;

  for (const t of batch) {
    const tradeId = sanitizePaperTradeId(t.id);
    const status: PaperTradeStatus = VALID_PAPER_STATUS.has(t.status) ? t.status : "OPEN";
    const curPx = Math.round(clampNum(t.currentPrice, 0, 10_000_000, 0) * 100000) / 100000;
    const unR = Math.round(clampNum(t.unrealizedR, -100, 100, 0) * 100) / 100;
    const rlR = t.realizedR === null ? null : Math.round(clampNum(t.realizedR, -100, 100, 0) * 100) / 100;
    const rlUsd =
      t.realizedUsd === null
        ? null
        : Math.round(clampNum(t.realizedUsd, -10_000_000, 10_000_000, 0) * 100) / 100;
    const closedAt = t.closedAtUtc ? String(t.closedAtUtc).slice(0, 40) : null;

    // For OPEN trades, skip tiny MTM price jitter so we conserve Firestore write quota
    const sig =
      status === "OPEN"
        ? `OPEN:${Math.round(unR * 4) / 4}`
        : `${status}:${rlR ?? "n"}:${rlUsd ?? "n"}:${closedAt ?? "n"}`;
    if (alreadySyncedSigs?.get(tradeId) === sig) continue;

    const path = `users/${safeUid}/paperTrades/${tradeId}`;
    const ref = doc(db, "users", safeUid, "paperTrades", tradeId);
    const mutableFields = {
      currentPrice: curPx,
      unrealizedR: unR,
      status,
      closedAtUtc: closedAt,
      realizedR: rlR,
      realizedUsd: rlUsd,
      updatedAt: serverTimestamp(),
    };

    await enqueueDocWrite(path, async () => {
      try {
        const snap = await getDoc(ref);
        if (!snap.exists()) {
          await setDoc(ref, {
            ownerId: safeUid,
            tradeId,
            dedupKey: String(t.dedupKey || tradeId).slice(0, 128),
            symbol: normalizeMemorySymbol(t.symbol),
            timeframe: normalizeTimeframeScope(t.timeframe),
            direction: t.direction === "SELL" ? "SELL" : "BUY",
            strength: String(t.strength || "MODERATE_BUY").slice(0, 32),
            openedAtUtc: String(t.openedAtUtc || new Date().toISOString()).slice(0, 40),
            openedBarTime: Math.round(clampNum(t.openedBarTime, 0, 9_999_999_999, 0)),
            entryPrice: Math.round(clampNum(t.entryPrice, 0, 10_000_000, 0) * 100000) / 100000,
            stopLossPrice: Math.round(clampNum(t.stopLossPrice, 0, 10_000_000, 0) * 100000) / 100000,
            target1_5R: Math.round(clampNum(t.target1_5R, 0, 10_000_000, 0) * 100000) / 100000,
            target2R: Math.round(clampNum(t.target2R, 0, 10_000_000, 0) * 100000) / 100000,
            riskUsd: Math.round(clampNum(t.riskUsd, 0, 10_000_000, 0) * 100) / 100,
            lotSize: Math.round(clampNum(t.lotSize, 0, 1_000_000, 0) * 1000) / 1000,
            units: Math.round(clampNum(t.units, 0, 100_000_000, 0) * 10000) / 10000,
            unitLabel: String(t.unitLabel || "lot").slice(0, 16),
            ...mutableFields,
            createdAt: serverTimestamp(),
          });
        } else {
          const existingData = snap.data();
          if (
            existingData?.status !== mutableFields.status ||
            existingData?.realizedR !== mutableFields.realizedR ||
            existingData?.closedAtUtc !== mutableFields.closedAtUtc ||
            (status === "OPEN" && Math.abs(Number(existingData?.unrealizedR ?? 0) - unR) >= 0.25)
          ) {
            await updateDoc(ref, mutableFields);
          }
        }
        alreadySyncedSigs?.set(tradeId, sig);
        written++;
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, path);
      }
    });
  }

  return written;
}

export async function deleteCloudPaperTradesByIds(
  uid: string,
  tradeIds: string[]
): Promise<void> {
  const safeUid = assertValidId(uid, "uid");
  for (const rawId of tradeIds.slice(0, 60)) {
    const tradeId = sanitizePaperTradeId(rawId);
    const path = `users/${safeUid}/paperTrades/${tradeId}`;
    try {
      await deleteDoc(doc(db, "users", safeUid, "paperTrades", tradeId));
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, path);
    }
  }
}
