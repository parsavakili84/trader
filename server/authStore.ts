/**
 * Server-Side Storage Repository for Users, Login Requests (Admin Approval & OTP),
 * Brute-Force Lockouts, Master Admin Bootstrap, and Unified User/AI Sync Data.
 *
 * Primary backend: Firestore via `firebase-admin` (Application Default Credentials ONLY).
 * Fallback backend: Hashed-only local JSON store (`.market-radar-store.json`, gitignored).
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import firebaseConfig from "../firebase-applet-config.json";
import {
  hashPassword,
  hashOtp,
  normalizeUsername,
  type LockoutRecord,
} from "./authSecurity";
import { logger } from "./logger";

export type StorageBackendMode = "turso" | "firestore" | "local-fallback";
export type UserRole = "admin" | "member";

export interface StoredUserRecord {
  userId: string;
  username: string;
  email: string;
  displayName: string;
  salt: string;
  hash: string;
  role: UserRole;
  active: boolean;
  createdAt: string;
  lastLoginAt: string | null;
  createdBy: string;
}

export interface PublicUserRecord {
  userId: string;
  username: string;
  email: string;
  displayName: string;
  role: UserRole;
  active: boolean;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface StoredLoginRequest {
  requestId: string;
  userId: string;
  username: string;
  email: string;
  role: UserRole;
  ip: string;
  userAgent: string;
  approved: boolean;
  rejected: boolean;
  otpHash: string | null;
  otpExpiresAtMs: number | null;
  otpAttempts: number;
  createdAtMs: number;
  approvedAtMs: number | null;
  completed: boolean;
}

export interface PublicLoginRequest {
  requestId: string;
  userId: string;
  username: string;
  email: string;
  role: UserRole;
  ip: string;
  userAgent: string;
  approved: boolean;
  rejected: boolean;
  createdAtMs: number;
  approvedAtMs: number | null;
}

export interface MasterBootstrapAdmin {
  username: string;
  salt: string;
  hash: string;
  claimedAt: string;
}

export interface StoredSessionRecord {
  sid: string;
  user: {
    userId: string;
    username: string;
    email: string;
    displayName: string;
    role: UserRole;
  };
  createdAtMs: number;
  expiresAtMs: number;
}

export interface StoredApprovalTokenRecord {
  tokenHash: string;
  requestId: string;
  expiresAtMs: number;
}

interface LocalStoreSchema {
  masterAdmin: MasterBootstrapAdmin | null;
  users: Record<string, StoredUserRecord>;
  loginRequests: Record<string, StoredLoginRequest>;
  lockouts: Record<string, LockoutRecord>;
  sessions: Record<string, StoredSessionRecord>;
  approvalTokens: Record<string, StoredApprovalTokenRecord>;
  userSyncData: Record<string, Record<string, unknown>>;
  /** ML model checkpoints: `${owner}__${SYM__tf}` → sanitized checkpoint doc. */
  mlModels: Record<string, Record<string, unknown>>;
  /** Daily sample batches: `${owner}__${SYM__tf}__YYYY-MM-DD` → { day, rows, count }. */
  mlSampleBatches: Record<string, Record<string, unknown>>;
  /** Training runs: `${owner}__${SYM__tf}__${ts}` → run doc. */
  mlRuns: Record<string, Record<string, unknown>>;
}

interface FirestoreLike {
  collection(name: string): {
    doc(id: string): {
      get(): Promise<{ exists: boolean; data(): Record<string, unknown> | undefined }>;
      set(data: Record<string, unknown>, opts?: { merge?: boolean }): Promise<unknown>;
      update(data: Record<string, unknown>): Promise<unknown>;
      delete(): Promise<unknown>;
      collection(sub: string): {
        doc(id: string): {
          get(): Promise<{ exists: boolean; data(): Record<string, unknown> | undefined }>;
          set(data: Record<string, unknown>, opts?: { merge?: boolean }): Promise<unknown>;
          delete(): Promise<unknown>;
        };
        get(): Promise<{ docs: Array<{ id: string; data(): Record<string, unknown> }> }>;
      };
    };
    get(): Promise<{ docs: Array<{ id: string; data(): Record<string, unknown> }> }>;
  };
}

const VALID_ID = /^[a-zA-Z0-9_.-]{1,128}$/;

function isSafeDocId(id: string): boolean {
  return VALID_ID.test(id);
}

function toPublicUser(rec: StoredUserRecord): PublicUserRecord {
  return {
    userId: rec.userId,
    username: rec.username,
    email: rec.email,
    displayName: rec.displayName,
    role: rec.role,
    active: rec.active,
    createdAt: rec.createdAt,
    lastLoginAt: rec.lastLoginAt,
  };
}

function toPublicLoginRequest(rec: StoredLoginRequest): PublicLoginRequest {
  return {
    requestId: rec.requestId,
    userId: rec.userId,
    username: rec.username,
    email: rec.email,
    role: rec.role,
    ip: rec.ip,
    userAgent: rec.userAgent,
    approved: rec.approved,
    rejected: rec.rejected,
    createdAtMs: rec.createdAtMs,
    approvedAtMs: rec.approvedAtMs,
  };
}

export function resolveProjectConfigFromEnv(
  env: Record<string, string | undefined>,
  fallbackConfig: { projectId?: string; firestoreDatabaseId?: string } | null | undefined
): { projectId: string; databaseId?: string } {
  const envProject =
    env.FIREBASE_PROJECT_ID?.trim() ||
    env.GOOGLE_CLOUD_PROJECT?.trim();
  const envDb = env.FIRESTORE_DATABASE_ID?.trim();
  if (envProject) {
    return {
      projectId: envProject,
      databaseId:
        envDb ||
        (envProject === fallbackConfig?.projectId
          ? fallbackConfig?.firestoreDatabaseId
          : undefined),
    };
  }
  return {
    projectId: fallbackConfig?.projectId ?? "",
    databaseId: envDb || fallbackConfig?.firestoreDatabaseId,
  };
}

export function parseServiceAccountJson(rawJson: string): Record<string, unknown> {
  const parsed = JSON.parse(rawJson) as Record<string, unknown>;
  if (typeof parsed.private_key === "string") {
    parsed.private_key = parsed.private_key.replace(/\\n/g, "\n");
  }
  return parsed;
}

export type WritePriority = "critical_auth" | "checkpoint";

export interface FirestoreWriteGuardStats {
  dayUtc: string;
  dailyWrites: number;
  dailyCheckpointWrites: number;
  dailyHardLimit: number;
  dailyCheckpointLimit: number;
  minuteWrites: number;
  minuteBurstLimit: number;
  throttledCount: number;
  cooldownUntilMs: number | null;
  lastWriteAtUtc: string | null;
}

/**
 * In-process Firestore write rate-limiter & daily quota guard.
 * Prevents background loops or bursts from exhausting Firestore's 20,000 writes/day free-tier quota
 * while never blocking critical authentication writes unless the absolute daily ceiling is hit.
 */
export class FirestoreWriteGuard {
  private dayUtc = new Date().toISOString().slice(0, 10);
  private dailyWrites = 0;
  private dailyCheckpointWrites = 0;
  private throttledCount = 0;
  private cooldownUntilMs = 0;
  private lastWriteAtUtc: string | null = null;
  private readonly minuteWindowTimestamps: number[] = [];

  constructor(
    private readonly opts: {
      dailyCheckpointLimit?: number;
      dailyHardLimit?: number;
      minuteBurstLimit?: number;
    } = {}
  ) {}

  private get dailyCheckpointLimit(): number {
    return this.opts.dailyCheckpointLimit ?? 12_000;
  }

  private get dailyHardLimit(): number {
    return this.opts.dailyHardLimit ?? 18_500;
  }

  private get minuteBurstLimit(): number {
    return this.opts.minuteBurstLimit ?? 120;
  }

  private rollDayIfNeeded(nowMs: number): void {
    const today = new Date(nowMs).toISOString().slice(0, 10);
    if (today !== this.dayUtc) {
      this.dayUtc = today;
      this.dailyWrites = 0;
      this.dailyCheckpointWrites = 0;
      this.throttledCount = 0;
      this.cooldownUntilMs = 0;
      this.minuteWindowTimestamps.length = 0;
    }
  }

  private pruneMinuteWindow(nowMs: number): void {
    const cutoff = nowMs - 60_000;
    while (this.minuteWindowTimestamps.length > 0 && this.minuteWindowTimestamps[0] <= cutoff) {
      this.minuteWindowTimestamps.shift();
    }
  }

  tryConsume(
    writeCount: number,
    priority: WritePriority,
    nowMs = Date.now()
  ): { allowed: boolean; reason?: string } {
    const count = Math.max(1, Math.floor(writeCount));
    this.rollDayIfNeeded(nowMs);
    this.pruneMinuteWindow(nowMs);

    if (priority !== "critical_auth" && this.cooldownUntilMs > nowMs) {
      this.throttledCount += count;
      return {
        allowed: false,
        reason: `Firestore cooldown active until ${new Date(this.cooldownUntilMs).toISOString()}`,
      };
    }

    if (this.dailyWrites + count > this.dailyHardLimit) {
      this.throttledCount += count;
      return {
        allowed: false,
        reason: `Daily Firestore hard write ceiling (${this.dailyHardLimit}) reached`,
      };
    }

    if (priority === "checkpoint") {
      if (this.dailyCheckpointWrites + count > this.dailyCheckpointLimit) {
        this.throttledCount += count;
        return {
          allowed: false,
          reason: `Daily checkpoint write budget (${this.dailyCheckpointLimit}) reached`,
        };
      }
      if (this.minuteWindowTimestamps.length + count > this.minuteBurstLimit) {
        this.throttledCount += count;
        return {
          allowed: false,
          reason: `Per-minute checkpoint write burst limit (${this.minuteBurstLimit}/min) exceeded`,
        };
      }
    }

    this.dailyWrites += count;
    if (priority === "checkpoint") {
      this.dailyCheckpointWrites += count;
    }
    for (let i = 0; i < count; i++) {
      this.minuteWindowTimestamps.push(nowMs);
    }
    this.lastWriteAtUtc = new Date(nowMs).toISOString();
    return { allowed: true };
  }

  tripCooldown(durationMs: number, nowMs = Date.now()): void {
    this.cooldownUntilMs = Math.max(this.cooldownUntilMs, nowMs + Math.max(1000, durationMs));
  }

  getStats(nowMs = Date.now()): FirestoreWriteGuardStats {
    this.rollDayIfNeeded(nowMs);
    this.pruneMinuteWindow(nowMs);
    return {
      dayUtc: this.dayUtc,
      dailyWrites: this.dailyWrites,
      dailyCheckpointWrites: this.dailyCheckpointWrites,
      dailyHardLimit: this.dailyHardLimit,
      dailyCheckpointLimit: this.dailyCheckpointLimit,
      minuteWrites: this.minuteWindowTimestamps.length,
      minuteBurstLimit: this.minuteBurstLimit,
      throttledCount: this.throttledCount,
      cooldownUntilMs: this.cooldownUntilMs > nowMs ? this.cooldownUntilMs : null,
      lastWriteAtUtc: this.lastWriteAtUtc,
    };
  }
}

export function stripUndefined<T>(value: T): T {
  if (value === undefined) return null as unknown as T;
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    return value.map((v) => stripUndefined(v)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (v !== undefined) {
      out[k] = stripUndefined(v);
    }
  }
  return out as T;
}

export class TursoKvFirestoreAdapter implements FirestoreLike {
  constructor(public readonly client: import("@libsql/client").Client) {}

  async getDoc(
    collection: string,
    docId: string
  ): Promise<{ exists: boolean; data: () => Record<string, unknown> | undefined }> {
    const res = await this.client.execute({
      sql: "SELECT data FROM kv_store WHERE collection = ? AND doc_id = ?",
      args: [collection, docId],
    });
    if (res.rows.length === 0) {
      return { exists: false, data: () => undefined };
    }
    const raw = res.rows[0].data;
    if (typeof raw !== "string") {
      return { exists: false, data: () => undefined };
    }
    try {
      const parsed = JSON.parse(raw);
      return { exists: true, data: () => parsed };
    } catch {
      return { exists: false, data: () => undefined };
    }
  }

  async setDoc(
    collection: string,
    docId: string,
    data: Record<string, unknown>,
    opts?: { merge?: boolean }
  ): Promise<void> {
    const cleanData = stripUndefined(data);
    let finalData = cleanData;
    if (opts?.merge) {
      const prev = await this.getDoc(collection, docId);
      if (prev.exists) {
        finalData = { ...(prev.data() ?? {}), ...cleanData };
      }
    }
    const nowIso = new Date().toISOString();
    await this.client.execute({
      sql: "INSERT OR REPLACE INTO kv_store (collection, doc_id, data, updated_at) VALUES (?, ?, ?, ?)",
      args: [collection, docId, JSON.stringify(finalData), nowIso],
    });
  }

  async updateDoc(
    collection: string,
    docId: string,
    data: Record<string, unknown>
  ): Promise<void> {
    const prev = await this.getDoc(collection, docId);
    if (!prev.exists) {
      throw new Error("5 NOT_FOUND: No document to update");
    }
    const cleanData = stripUndefined(data);
    const finalData = { ...(prev.data() ?? {}), ...cleanData };
    const nowIso = new Date().toISOString();
    await this.client.execute({
      sql: "INSERT OR REPLACE INTO kv_store (collection, doc_id, data, updated_at) VALUES (?, ?, ?, ?)",
      args: [collection, docId, JSON.stringify(finalData), nowIso],
    });
  }

  async deleteDoc(collection: string, docId: string): Promise<void> {
    await this.client.execute({
      sql: "DELETE FROM kv_store WHERE collection = ? AND doc_id = ?",
      args: [collection, docId],
    });
  }

  async listCollection(
    collection: string
  ): Promise<{ docs: Array<{ id: string; data: () => Record<string, unknown> }> }> {
    const res = await this.client.execute({
      sql: "SELECT doc_id, data FROM kv_store WHERE collection = ? ORDER BY doc_id ASC",
      args: [collection],
    });
    return {
      docs: res.rows.map((r) => {
        let parsed: Record<string, unknown> = {};
        try {
          parsed = typeof r.data === "string" ? JSON.parse(r.data) : {};
        } catch {}
        return {
          id: String(r.doc_id),
          data: () => parsed,
        };
      }),
    };
  }

  collection(name: string) {
    const self = this;
    return {
      doc(docId: string) {
        const docRef = {
          _collection: name,
          _docId: docId,
          get: () => self.getDoc(name, docId),
          set: (data: Record<string, unknown>, opts?: { merge?: boolean }) => self.setDoc(name, docId, data, opts),
          update: (data: Record<string, unknown>) => self.updateDoc(name, docId, data),
          delete: () => self.deleteDoc(name, docId),
          collection(subName: string) {
            const subCol = `${name}::${docId}::${subName}`;
            return {
              _collection: subCol,
              doc(subDocId: string) {
                return {
                  _collection: subCol,
                  _docId: subDocId,
                  get: () => self.getDoc(subCol, subDocId),
                  set: (data: Record<string, unknown>, opts?: { merge?: boolean }) => self.setDoc(subCol, subDocId, data, opts),
                  delete: () => self.deleteDoc(subCol, subDocId),
                };
              },
              get: () => self.listCollection(subCol),
            };
          },
        };
        return docRef;
      },
      get: () => self.listCollection(name),
    };
  }

  batch(): FirestoreBatchLike {
    const self = this;
    const ops: Array<{ docRef: { _collection?: string; _docId?: string }; data: Record<string, unknown>; opts?: { merge?: boolean } }> = [];
    return {
      set(docRef: unknown, data: Record<string, unknown>, opts?: { merge?: boolean }) {
        ops.push({ docRef: docRef as { _collection?: string; _docId?: string }, data, opts });
      },
      async commit() {
        if (ops.length === 0) return;
        const nowIso = new Date().toISOString();
        const stmts: import("@libsql/client").InStatement[] = [];
        for (const op of ops) {
          const col = op.docRef._collection;
          const id = op.docRef._docId;
          if (!col || !id) continue;
          const safeData = stripUndefined(op.data);
          stmts.push({
            sql: "INSERT OR REPLACE INTO kv_store (collection, doc_id, data, updated_at) VALUES (?, ?, ?, ?)",
            args: [col, id, JSON.stringify(safeData), nowIso],
          });
        }
        if (stmts.length > 0) {
          await self.client.batch(stmts, "write");
        }
      },
    };
  }
}

interface FirestoreBatchLike {
  set(ref: unknown, data: Record<string, unknown>, opts?: { merge?: boolean }): unknown;
  commit(): Promise<unknown>;
}

export class AuthAndSyncStore {
  private db: (FirestoreLike & { batch?: () => FirestoreBatchLike }) | null = null;
  private tursoClient: import("@libsql/client").Client | null = null;
  private initPromise: Promise<void> | null = null;
  private backendMode: StorageBackendMode = "firestore";
  private storageNotice: string | null = null;
  private localFilePath: string;
  private localState: LocalStoreSchema;
  private readonly writeGuard = new FirestoreWriteGuard();
  private readonly touchedRootUserDocs = new Set<string>();

  constructor(localFilePath?: string) {
    this.localFilePath =
      localFilePath || path.resolve(process.cwd(), ".market-radar-store.json");
    this.localState = this.loadLocalFile();
  }

  private loadLocalFile(): LocalStoreSchema {
    try {
      if (fs.existsSync(this.localFilePath)) {
        const raw = fs.readFileSync(this.localFilePath, "utf8");
        const parsed = JSON.parse(raw) as Partial<LocalStoreSchema>;
        return {
          masterAdmin: parsed.masterAdmin ?? null,
          users: parsed.users && typeof parsed.users === "object" ? parsed.users : {},
          loginRequests: parsed.loginRequests && typeof parsed.loginRequests === "object" ? parsed.loginRequests : {},
          lockouts: parsed.lockouts && typeof parsed.lockouts === "object" ? parsed.lockouts : {},
          sessions: parsed.sessions && typeof parsed.sessions === "object" ? parsed.sessions : {},
          approvalTokens: parsed.approvalTokens && typeof parsed.approvalTokens === "object" ? parsed.approvalTokens : {},
          userSyncData: parsed.userSyncData && typeof parsed.userSyncData === "object" ? parsed.userSyncData : {},
          mlModels: parsed.mlModels && typeof parsed.mlModels === "object" ? parsed.mlModels : {},
          mlSampleBatches: parsed.mlSampleBatches && typeof parsed.mlSampleBatches === "object" ? parsed.mlSampleBatches : {},
          mlRuns: parsed.mlRuns && typeof parsed.mlRuns === "object" ? parsed.mlRuns : {},
        };
      }
    } catch {
      // Ignore corrupt file
    }
    return {
      masterAdmin: null,
      users: {},
      loginRequests: {},
      lockouts: {},
      sessions: {},
      approvalTokens: {},
      userSyncData: {},
      mlModels: {},
      mlSampleBatches: {},
      mlRuns: {},
    };
  }

  private persistLocalFile(): void {
    try {
      const dir = path.dirname(this.localFilePath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const tmp = `${this.localFilePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.localState, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, this.localFilePath);
    } catch {
      // Ignore read-only fs
    }
  }

  private markFallback(reason: unknown): void {
    const msg = reason instanceof Error ? reason.message : String(reason);
    const isPerm =
      msg.includes("PERMISSION_DENIED") ||
      msg.includes("7 ") ||
      msg.includes("403") ||
      msg.includes("Insufficient Permission");
    console.error("[authStore] Firestore fallback reason:", msg);
    logger.storageError("Storage backend falling back to local file store", reason, {
      isPermissionError: isPerm,
      localFilePath: this.localFilePath,
    });
    this.backendMode = "local-fallback";
    this.db = null;
    this.storageNotice = isPerm
      ? "Firestore Admin SDK access is awaiting IAM role (roles/datastore.user) or project upgrade; using hashed server-side fallback store until granted."
      : "Firestore Admin SDK unavailable; using hashed server-side fallback store.";
    // The local file lives on ephemeral disk (e.g. Render); surface it in prod.
    if (
      process.env.NODE_ENV === "production" &&
      process.env.MARKET_RADAR_ELECTRON !== "1"
    ) {
      console.warn(
        `[authStore] falling back to local file store at ${this.localFilePath} — data is NOT durable across deploys/restarts; configure GOOGLE_APPLICATION_CREDENTIALS for Firestore.`
      );
    }
  }

  private resolveProjectConfig(): { projectId: string; databaseId?: string } {
    // Prefer explicit env so Render can point at its own project/DB without
    // baking credentials into the tracked firebase-applet-config.json.
    return resolveProjectConfigFromEnv(process.env, firebaseConfig);
  }

  setTursoClientForTesting(client: import("@libsql/client").Client | null): void {
    if (client) {
      this.tursoClient = client;
      this.db = new TursoKvFirestoreAdapter(client);
      this.backendMode = "turso";
      this.storageNotice = null;
    } else {
      this.tursoClient = null;
      this.db = null;
      this.backendMode = "local-fallback";
    }
  }

  async ensureInitialized(): Promise<void> {
    if (this.db || this.backendMode === "local-fallback") return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      // 1. Primary Backend: Turso (libSQL) cloud database
      const tursoUrl = process.env.TURSO_DATABASE_URL?.trim();
      const tursoAuthToken = process.env.TURSO_AUTH_TOKEN?.trim();

      if (tursoUrl && tursoAuthToken) {
        try {
          const { createClient } = await import("@libsql/client");
          const client = createClient({
            url: tursoUrl,
            authToken: tursoAuthToken,
          });
          await client.execute(`CREATE TABLE IF NOT EXISTS kv_store (
            collection TEXT NOT NULL,
            doc_id TEXT NOT NULL,
            data TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (collection, doc_id)
          )`);
          this.tursoClient = client;
          this.db = new TursoKvFirestoreAdapter(client);
          this.backendMode = "turso";
          this.storageNotice = null;
          console.log("[authStore] Connected to Turso (libSQL) database as primary cloud persistence");
          logger.storage("Connected to Turso (libSQL) database as primary cloud persistence", {
            backend: "turso",
            table: "kv_store",
          });
          return;
        } catch (tursoErr) {
          const msg = tursoErr instanceof Error ? tursoErr.message : String(tursoErr);
          console.error("[authStore] Turso initialization failed, attempting Firestore fallback:", msg);
          logger.storageError("Turso initialization failed, attempting Firestore fallback", tursoErr);
        }
      }

      // 2. Secondary Fallback: Firestore via firebase-admin
      const { projectId, databaseId } = this.resolveProjectConfig();
      if (!projectId || projectId === "remixed-project-id") {
        logger.storageError("Neither Turso nor Firebase configured; falling back to local file store", undefined, {
          projectId: projectId || "missing",
        });
        this.markFallback("Neither Turso nor Firebase configured");
        return;
      }

      try {
        const appMod = await import("firebase-admin/app");
        const fsMod = await import("firebase-admin/firestore");
        const gacJson =
          process.env.GOOGLE_APPLICATION_CREDENTIALS_JSON?.trim() ||
          process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
        const gacPath = process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim();
        let cred: import("firebase-admin/app").Credential | undefined;
        if (gacJson) {
          // Inline service-account JSON secret: parse first, then restore an
          // escaped private key (stored as literal "\n") to real newlines.
          const parsed = parseServiceAccountJson(gacJson);
          cred = appMod.cert(parsed as import("firebase-admin/app").ServiceAccount);
        } else if (gacPath) {
          // Standard ADC service-account file path (e.g. /etc/secrets/firebase-key.json) or inline JSON.
          cred = gacPath.startsWith("{")
            ? appMod.cert(parseServiceAccountJson(gacPath) as import("firebase-admin/app").ServiceAccount)
            : appMod.cert(gacPath);
        }
        const app = appMod.getApps().length
          ? appMod.getApp()
          : cred
            ? appMod.initializeApp({ projectId, credential: cred })
            : appMod.initializeApp({ projectId });
        const dbInstance =
          databaseId && databaseId !== "(default)"
            ? fsMod.getFirestore(app, databaseId)
            : fsMod.getFirestore(app);
        try {
          dbInstance.settings({ ignoreUndefinedProperties: true });
        } catch {
          // Settings already applied by an earlier store instance.
        }
        await dbInstance.collection("authConfig").doc("masterAdmin").get();
        this.db = dbInstance as unknown as FirestoreLike;
        this.backendMode = "firestore";
        this.storageNotice = null;
        logger.storage("Connected to Firestore database as secondary cloud persistence", {
          backend: "firestore",
          projectId,
          databaseId: databaseId || "(default)",
        });
      } catch (err) {
        logger.storageError("Firestore initialization failed, attempting fallback store", err, {
          projectId,
          databaseId: databaseId || "(default)",
        });
        this.markFallback(err);
      }
    })();

    return this.initPromise;
  }

  async getStatus(): Promise<{ storageBackend: StorageBackendMode; storageNotice: string | null }> {
    await this.ensureInitialized();
    return {
      storageBackend: this.backendMode,
      storageNotice: this.storageNotice,
    };
  }

  public async logDiagnostics(): Promise<void> {
    await this.ensureInitialized();
    logger.boot("Storage & Runtime Diagnostics", {
      backendMode: this.backendMode,
      storageNotice: this.storageNotice,
      envConfigured: {
        TURSO_DATABASE_URL: Boolean(process.env.TURSO_DATABASE_URL?.trim()),
        TURSO_AUTH_TOKEN: Boolean(process.env.TURSO_AUTH_TOKEN?.trim()),
        FIRESTORE_DATABASE_ID: Boolean(process.env.FIRESTORE_DATABASE_ID?.trim()),
        FIREBASE_PROJECT_ID: Boolean(process.env.FIREBASE_PROJECT_ID?.trim()),
        GOOGLE_APPLICATION_CREDENTIALS: Boolean(process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim()),
        GOOGLE_APPLICATION_CREDENTIALS_JSON: Boolean(
          process.env.GOOGLE_APPLICATION_CREDENTIALS_JSON?.trim() ||
            process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim()
        ),
        EMAIL_WEBHOOK_URL: Boolean(process.env.EMAIL_WEBHOOK_URL?.trim()),
        SMTP_HOST: Boolean(process.env.SMTP_HOST?.trim()),
      },
    });
  }

  getWriteGuardStats(): FirestoreWriteGuardStats {
    return this.writeGuard.getStats();
  }

  private async runWithFallback<T>(
    firestoreOp: (db: FirestoreLike & { batch?: () => FirestoreBatchLike }) => Promise<T>,
    localOp: () => T | Promise<T>,
    writeBudget?: { count: number; priority: WritePriority }
  ): Promise<T> {
    await this.ensureInitialized();
    // 1. Primary Turso Backend: Direct execution without Firestore quota limits
    if (this.db && this.backendMode === "turso") {
      try {
        return await firestoreOp(this.db);
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        if (errMsg.includes("No document to update")) {
          return await localOp();
        }
        console.error("[authStore] Turso database operation error:", errMsg);
        logger.storageError("Turso database operation error", err);
        return await localOp();
      }
    }

    // 2. Secondary Firestore Backend: Enforces rate guard & 15m cooldown
    if (this.db && this.backendMode === "firestore") {
      if (writeBudget && writeBudget.count > 0) {
        const guardRes = this.writeGuard.tryConsume(writeBudget.count, writeBudget.priority);
        if (!guardRes.allowed) {
          console.warn("[authStore] Firestore write guard throttled write:", guardRes.reason);
          return await localOp();
        }
      }
      try {
        return await firestoreOp(this.db);
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        if (errMsg.includes("No document to update")) {
          return await localOp();
        }
        if (errMsg.includes("RESOURCE_EXHAUSTED") || errMsg.includes("Quota exceeded")) {
          console.error("[authStore] Firestore quota limit hit — activating 15m write cooldown:", errMsg);
          logger.storageError("Firestore quota limit hit — activating 15m write cooldown", err);
          this.writeGuard.tripCooldown(15 * 60_000);
          return await localOp();
        }
        logger.storageError("Firestore database operation error", err);
        this.markFallback(err);
      }
    }

    // 3. Fallback Local File Backend
    return await localOp();
  }

  /* ---------------------- Master Admin Bootstrap ----------------------- */

  async getClaimedMasterAdmin(): Promise<MasterBootstrapAdmin | null> {
    return this.runWithFallback(
      async (db) => {
        const snap = await db.collection("authConfig").doc("masterAdmin").get();
        if (!snap.exists) return null;
        const d = snap.data();
        if (d && typeof d.username === "string" && typeof d.salt === "string" && typeof d.hash === "string") {
          return { username: d.username, salt: d.salt, hash: d.hash, claimedAt: String(d.claimedAt || "") };
        }
        return null;
      },
      () => this.localState.masterAdmin
    );
  }

  async claimMasterAdminOnce(
    username: string,
    plainPass: string
  ): Promise<{ ok: boolean; error?: string }> {
    const existing = await this.getClaimedMasterAdmin();
    if (existing) {
      return { ok: false, error: "Master Admin has already been registered." };
    }
    const cleanUser = normalizeUsername(username);
    const { salt, hash } = hashPassword(plainPass);
    const rec: MasterBootstrapAdmin = {
      username: cleanUser,
      salt,
      hash,
      claimedAt: new Date().toISOString(),
    };
    return this.runWithFallback(
      async (db) => {
        const snap = await db.collection("authConfig").doc("masterAdmin").get();
        if (snap.exists) return { ok: false, error: "Master Admin has already been registered." };
        await db.collection("authConfig").doc("masterAdmin").set({ ...rec });
        return { ok: true };
      },
      () => {
        if (this.localState.masterAdmin) return { ok: false, error: "Master Admin already registered." };
        this.localState.masterAdmin = rec;
        this.persistLocalFile();
        return { ok: true };
      }
    );
  }

  /* ---------------------------- User CRUD ---------------------------- */

  private async getAllUsers(): Promise<StoredUserRecord[]> {
    return this.runWithFallback(
      async (db) => {
        const snap = await db.collection("appUsers").get();
        const out: StoredUserRecord[] = [];
        for (const doc of snap.docs) {
          const d = doc.data();
          if (typeof d.salt !== "string" || typeof d.hash !== "string") continue;
          out.push({
            userId: doc.id,
            username: String(d.username || "").toLowerCase(),
            email: String(d.email || "").toLowerCase(),
            displayName: String(d.displayName || d.username || "User"),
            salt: d.salt,
            hash: d.hash,
            role: d.role === "admin" ? "admin" : "member",
            active: Boolean(d.active),
            createdAt: String(d.createdAt || new Date().toISOString()),
            lastLoginAt: typeof d.lastLoginAt === "string" ? d.lastLoginAt : null,
            createdBy: String(d.createdBy || "admin"),
          });
        }
        return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      },
      () => Object.values(this.localState.users).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    );
  }

  async listUsers(): Promise<PublicUserRecord[]> {
    const users = await this.getAllUsers();
    return users.map(toPublicUser);
  }

  async getUserById(userId: string): Promise<StoredUserRecord | null> {
    if (!isSafeDocId(userId)) return null;
    return this.runWithFallback(
      async (db) => {
        const snap = await db.collection("appUsers").doc(userId).get();
        if (!snap.exists) return null;
        const d = snap.data();
        if (!d || typeof d.salt !== "string" || typeof d.hash !== "string") return null;
        return {
          userId: snap.exists ? userId : "",
          username: String(d.username || "").toLowerCase(),
          email: String(d.email || "").toLowerCase(),
          displayName: String(d.displayName || d.username || "User"),
          salt: d.salt,
          hash: d.hash,
          role: d.role === "admin" ? "admin" : "member",
          active: Boolean(d.active),
          createdAt: String(d.createdAt || ""),
          lastLoginAt: typeof d.lastLoginAt === "string" ? d.lastLoginAt : null,
          createdBy: String(d.createdBy || "admin"),
        };
      },
      () => this.localState.users[userId] ?? null
    );
  }

  async getUserByUsername(username: string): Promise<StoredUserRecord | null> {
    const clean = normalizeUsername(username);
    if (!clean) return null;
    const users = await this.getAllUsers();
    return users.find((u) => u.username === clean) ?? null;
  }

  async createUser(params: {
    username: string;
    email: string;
    displayName: string;
    plainPassword: string;
    role: UserRole;
    createdBy: string;
  }): Promise<PublicUserRecord> {
    const cleanUser = normalizeUsername(params.username);
    const existing = await this.getUserByUsername(cleanUser);
    if (existing) {
      throw new Error(`Username "${cleanUser}" is already taken.`);
    }

    const userId = `usr_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
    const { salt, hash } = hashPassword(params.plainPassword);
    const rec: StoredUserRecord = {
      userId,
      username: cleanUser,
      email: params.email.trim().toLowerCase(),
      displayName: params.displayName.trim().slice(0, 80) || cleanUser,
      salt,
      hash,
      role: params.role,
      active: true,
      createdAt: new Date().toISOString(),
      lastLoginAt: null,
      createdBy: params.createdBy.slice(0, 80),
    };

    await this.runWithFallback(
      async (db) => {
        await db.collection("appUsers").doc(userId).set({ ...rec });
      },
      () => {
        this.localState.users[userId] = rec;
        this.persistLocalFile();
      }
    );

    return toPublicUser(rec);
  }

  async updateUser(
    userId: string,
    patch: { active?: boolean; displayName?: string; email?: string; role?: UserRole; newPlainPassword?: string }
  ): Promise<PublicUserRecord | null> {
    if (!isSafeDocId(userId)) return null;
    const existing = await this.getUserById(userId);
    if (!existing) return null;

    const updates: Partial<StoredUserRecord> = {};
    if (typeof patch.active === "boolean") updates.active = patch.active;
    if (patch.role === "admin" || patch.role === "member") updates.role = patch.role;
    if (typeof patch.displayName === "string" && patch.displayName.trim()) {
      updates.displayName = patch.displayName.trim().slice(0, 80);
    }
    if (typeof patch.email === "string" && patch.email.includes("@")) {
      updates.email = patch.email.trim().toLowerCase();
    }
    if (typeof patch.newPlainPassword === "string" && patch.newPlainPassword.length >= 8) {
      const h = hashPassword(patch.newPlainPassword);
      updates.salt = h.salt;
      updates.hash = h.hash;
    }

    await this.runWithFallback(
      async (db) => {
        await db.collection("appUsers").doc(userId).update(updates as Record<string, unknown>);
      },
      () => {
        if (this.localState.users[userId]) {
          Object.assign(this.localState.users[userId], updates);
          this.persistLocalFile();
        }
      }
    );

    const merged = { ...existing, ...updates };
    return toPublicUser(merged);
  }

  async deleteUser(userId: string): Promise<boolean> {
    if (!isSafeDocId(userId)) return false;
    return this.runWithFallback(
      async (db) => {
        const ref = db.collection("appUsers").doc(userId);
        const snap = await ref.get();
        if (!snap.exists) return false;
        await ref.delete();
        return true;
      },
      () => {
        if (!this.localState.users[userId]) return false;
        delete this.localState.users[userId];
        this.persistLocalFile();
        return true;
      }
    );
  }

  async recordUserLogin(userId: string): Promise<void> {
    if (!isSafeDocId(userId)) return;
    const now = new Date().toISOString();
    await this.runWithFallback(
      async (db) => {
        const ref = db.collection("appUsers").doc(userId);
        const snap = await ref.get();
        if (snap.exists) {
          await ref.update({ lastLoginAt: now });
        }
      },
      () => {
        if (this.localState.users[userId]) {
          this.localState.users[userId].lastLoginAt = now;
          this.persistLocalFile();
        }
      }
    );
  }

  /* ------------------------- Login Requests (2FA) ------------------------- */

  async createLoginRequest(params: {
    userId: string;
    username: string;
    email: string;
    role: UserRole;
    ip: string;
    userAgent: string;
  }): Promise<StoredLoginRequest> {
    const requestId = `req_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
    const rec: StoredLoginRequest = {
      requestId,
      userId: params.userId,
      username: params.username,
      email: params.email,
      role: params.role,
      ip: params.ip,
      userAgent: params.userAgent,
      approved: false,
      rejected: false,
      otpHash: null,
      otpExpiresAtMs: null,
      otpAttempts: 0,
      createdAtMs: Date.now(),
      approvedAtMs: null,
      completed: false,
    };

    await this.runWithFallback(
      async (db) => {
        await db.collection("loginRequests").doc(requestId).set({ ...rec });
      },
      () => {
        this.localState.loginRequests[requestId] = rec;
        this.persistLocalFile();
      }
    );

    return rec;
  }

  async getLoginRequest(requestId: string): Promise<StoredLoginRequest | null> {
    if (!isSafeDocId(requestId)) return null;
    return this.runWithFallback(
      async (db) => {
        const snap = await db.collection("loginRequests").doc(requestId).get();
        return snap.exists ? (snap.data() as unknown as StoredLoginRequest) : null;
      },
      () => this.localState.loginRequests[requestId] ?? null
    );
  }

  async approveLoginRequest(
    requestId: string,
    otpCode: string,
    otpTtlMs: number
  ): Promise<StoredLoginRequest | null> {
    if (!isSafeDocId(requestId)) return null;
    const req = await this.getLoginRequest(requestId);
    if (!req || req.completed || req.rejected) return null;

    const otpHash = hashOtp(otpCode);
    const now = Date.now();
    const patch = {
      approved: true,
      approvedAtMs: now,
      otpHash,
      otpExpiresAtMs: now + otpTtlMs,
      otpAttempts: 0,
    };

    await this.runWithFallback(
      async (db) => {
        await db.collection("loginRequests").doc(requestId).update(patch);
      },
      () => {
        if (this.localState.loginRequests[requestId]) {
          Object.assign(this.localState.loginRequests[requestId], patch);
          this.persistLocalFile();
        }
      }
    );

    return { ...req, ...patch };
  }

  async rejectLoginRequest(requestId: string): Promise<boolean> {
    if (!isSafeDocId(requestId)) return false;
    const req = await this.getLoginRequest(requestId);
    if (!req) return false;

    await this.runWithFallback(
      async (db) => {
        await db.collection("loginRequests").doc(requestId).update({ rejected: true, approved: false });
      },
      () => {
        if (this.localState.loginRequests[requestId]) {
          this.localState.loginRequests[requestId].rejected = true;
          this.localState.loginRequests[requestId].approved = false;
          this.persistLocalFile();
        }
      }
    );
    return true;
  }

  async completeLoginRequest(requestId: string): Promise<void> {
    if (!isSafeDocId(requestId)) return;
    await this.runWithFallback(
      async (db) => {
        await db.collection("loginRequests").doc(requestId).update({ completed: true });
      },
      () => {
        if (this.localState.loginRequests[requestId]) {
          this.localState.loginRequests[requestId].completed = true;
          this.persistLocalFile();
        }
      }
    );
  }

  /**
   * Atomically increments and persists OTP verification failure count for a login request.
   * Automatically rejects the login request once maxAttempts (default 5) is reached.
   */
  async incrementOtpAttempts(requestId: string, maxAttempts = 5): Promise<number> {
    if (!isSafeDocId(requestId)) return maxAttempts;
    const req = await this.getLoginRequest(requestId);
    if (!req) return maxAttempts;
    const nextAttempts = (Number(req.otpAttempts) || 0) + 1;
    const shouldReject = nextAttempts >= maxAttempts;
    const patch: Record<string, unknown> = shouldReject
      ? { otpAttempts: nextAttempts, rejected: true, approved: false }
      : { otpAttempts: nextAttempts };

    await this.runWithFallback(
      async (db) => {
        await db.collection("loginRequests").doc(requestId).update(patch);
      },
      () => {
        if (this.localState.loginRequests[requestId]) {
          this.localState.loginRequests[requestId].otpAttempts = nextAttempts;
          if (shouldReject) {
            this.localState.loginRequests[requestId].rejected = true;
            this.localState.loginRequests[requestId].approved = false;
          }
          this.persistLocalFile();
        }
      }
    );
    return nextAttempts;
  }

  /* ----------------------- Persistent Session Storage ---------------------- */

  async saveSession(session: StoredSessionRecord): Promise<void> {
    if (!isSafeDocId(session.sid)) return;
    await this.runWithFallback(
      async (db) => {
        await db.collection("authSessions").doc(session.sid).set({ ...session });
      },
      () => {
        this.localState.sessions[session.sid] = { ...session };
        // Prune expired local sessions to bound file size
        const now = Date.now();
        for (const [k, v] of Object.entries(this.localState.sessions)) {
          if (v.expiresAtMs <= now) delete this.localState.sessions[k];
        }
        this.persistLocalFile();
      }
    );
  }

  async getSession(sid: string): Promise<StoredSessionRecord | null> {
    if (!isSafeDocId(sid)) return null;
    return this.runWithFallback(
      async (db) => {
        const snap = await db.collection("authSessions").doc(sid).get();
        if (!snap.exists) return null;
        const d = snap.data() as unknown as StoredSessionRecord | undefined;
        if (!d || typeof d.sid !== "string" || !d.user || typeof d.expiresAtMs !== "number") return null;
        if (d.expiresAtMs <= Date.now()) {
          await db.collection("authSessions").doc(sid).delete().catch(() => {});
          return null;
        }
        return d;
      },
      () => {
        const rec = this.localState.sessions[sid];
        if (!rec) return null;
        if (rec.expiresAtMs <= Date.now()) {
          delete this.localState.sessions[sid];
          this.persistLocalFile();
          return null;
        }
        return rec;
      }
    );
  }

  async deleteSession(sid: string): Promise<void> {
    if (!isSafeDocId(sid)) return;
    await this.runWithFallback(
      async (db) => {
        await db.collection("authSessions").doc(sid).delete();
      },
      () => {
        if (this.localState.sessions[sid]) {
          delete this.localState.sessions[sid];
          this.persistLocalFile();
        }
      }
    );
  }

  async deleteUserSessions(userId: string): Promise<void> {
    if (!isSafeDocId(userId)) return;
    await this.runWithFallback(
      async (db) => {
        const snap = await db.collection("authSessions").get();
        for (const doc of snap.docs) {
          const d = doc.data() as unknown as StoredSessionRecord | undefined;
          if (d?.user?.userId === userId) {
            await db.collection("authSessions").doc(doc.id).delete().catch(() => {});
          }
        }
      },
      () => {
        let changed = false;
        for (const [sid, rec] of Object.entries(this.localState.sessions)) {
          if (rec.user.userId === userId) {
            delete this.localState.sessions[sid];
            changed = true;
          }
        }
        if (changed) this.persistLocalFile();
      }
    );
  }

  async listActiveSessions(): Promise<StoredSessionRecord[]> {
    const now = Date.now();
    return this.runWithFallback(
      async (db) => {
        const snap = await db.collection("authSessions").get();
        const out: StoredSessionRecord[] = [];
        for (const doc of snap.docs) {
          const d = doc.data() as unknown as StoredSessionRecord | undefined;
          if (d && typeof d.sid === "string" && d.user && typeof d.expiresAtMs === "number" && d.expiresAtMs > now) {
            out.push(d);
          }
        }
        return out.sort((a, b) => b.createdAtMs - a.createdAtMs);
      },
      () =>
        Object.values(this.localState.sessions)
          .filter((s) => s.expiresAtMs > now)
          .sort((a, b) => b.createdAtMs - a.createdAtMs)
    );
  }

  /* -------------------- Persistent Approval Token Storage ------------------ */

  async saveApprovalToken(tokenHash: string, requestId: string, expiresAtMs: number): Promise<void> {
    if (!isSafeDocId(tokenHash) || !isSafeDocId(requestId)) return;
    const rec: StoredApprovalTokenRecord = { tokenHash, requestId, expiresAtMs };
    await this.runWithFallback(
      async (db) => {
        await db.collection("authApprovalTokens").doc(tokenHash).set({ ...rec });
      },
      () => {
        this.localState.approvalTokens[tokenHash] = rec;
        const now = Date.now();
        for (const [k, v] of Object.entries(this.localState.approvalTokens)) {
          if (v.expiresAtMs <= now) delete this.localState.approvalTokens[k];
        }
        this.persistLocalFile();
      }
    );
  }

  async getApprovalToken(tokenHash: string): Promise<StoredApprovalTokenRecord | null> {
    if (!isSafeDocId(tokenHash)) return null;
    return this.runWithFallback(
      async (db) => {
        const snap = await db.collection("authApprovalTokens").doc(tokenHash).get();
        if (!snap.exists) return null;
        const d = snap.data() as unknown as StoredApprovalTokenRecord | undefined;
        if (!d || typeof d.requestId !== "string" || typeof d.expiresAtMs !== "number") return null;
        if (d.expiresAtMs <= Date.now()) {
          await db.collection("authApprovalTokens").doc(tokenHash).delete().catch(() => {});
          return null;
        }
        return d;
      },
      () => {
        const rec = this.localState.approvalTokens[tokenHash];
        if (!rec) return null;
        if (rec.expiresAtMs <= Date.now()) {
          delete this.localState.approvalTokens[tokenHash];
          this.persistLocalFile();
          return null;
        }
        return rec;
      }
    );
  }

  async deleteApprovalToken(tokenHash: string): Promise<void> {
    if (!isSafeDocId(tokenHash)) return;
    await this.runWithFallback(
      async (db) => {
        await db.collection("authApprovalTokens").doc(tokenHash).delete();
      },
      () => {
        if (this.localState.approvalTokens[tokenHash]) {
          delete this.localState.approvalTokens[tokenHash];
          this.persistLocalFile();
        }
      }
    );
  }

  async listPendingLoginRequests(): Promise<PublicLoginRequest[]> {
    const now = Date.now();
    const maxAge = 30 * 60 * 1000; // 30 minutes
    return this.runWithFallback(
      async (db) => {
        const snap = await db.collection("loginRequests").get();
        const out: PublicLoginRequest[] = [];
        for (const doc of snap.docs) {
          const d = doc.data() as unknown as StoredLoginRequest;
          if (!d.completed && !d.rejected && now - (d.createdAtMs || 0) <= maxAge) {
            out.push(toPublicLoginRequest(d));
          }
        }
        return out.sort((a, b) => b.createdAtMs - a.createdAtMs);
      },
      () =>
        Object.values(this.localState.loginRequests)
          .filter((r) => !r.completed && !r.rejected && now - r.createdAtMs <= maxAge)
          .map(toPublicLoginRequest)
          .sort((a, b) => b.createdAtMs - a.createdAtMs)
    );
  }

  /* ---------------------------- Lockout Storage ---------------------------- */

  async getLockout(keyHash: string): Promise<LockoutRecord | null> {
    if (!isSafeDocId(keyHash)) return null;
    return this.runWithFallback(
      async (db) => {
        const snap = await db.collection("authLockouts").doc(keyHash).get();
        if (!snap.exists) return null;
        const d = snap.data();
        if (!d) return null;
        return {
          failures: Number(d.failures ?? 0),
          lockoutLevel: Number(d.lockoutLevel ?? 0),
          lastFailureAtMs: Number(d.lastFailureAtMs ?? 0),
          lockedUntilMs: Number(d.lockedUntilMs ?? 0),
        };
      },
      () => this.localState.lockouts[keyHash] ?? null
    );
  }

  async saveLockout(keyHash: string, record: LockoutRecord): Promise<void> {
    if (!isSafeDocId(keyHash)) return;
    await this.runWithFallback(
      async (db) => {
        await db.collection("authLockouts").doc(keyHash).set({ ...record });
      },
      () => {
        this.localState.lockouts[keyHash] = { ...record };
        this.persistLocalFile();
      }
    );
  }

  async clearLockout(keyHash: string): Promise<void> {
    if (!isSafeDocId(keyHash)) return;
    await this.runWithFallback(
      async (db) => {
        await db.collection("authLockouts").doc(keyHash).delete();
      },
      () => {
        delete this.localState.lockouts[keyHash];
        this.persistLocalFile();
      }
    );
  }

  async listLockouts(): Promise<Array<{ keyHash: string; record: LockoutRecord }>> {
    return this.runWithFallback(
      async (db) => {
        const snap = await db.collection("authLockouts").get();
        const out: Array<{ keyHash: string; record: LockoutRecord }> = [];
        for (const doc of snap.docs) {
          const d = doc.data();
          if (!d) continue;
          out.push({
            keyHash: doc.id,
            record: {
              failures: Number(d.failures ?? 0),
              lockoutLevel: Number(d.lockoutLevel ?? 0),
              lastFailureAtMs: Number(d.lastFailureAtMs ?? 0),
              lockedUntilMs: Number(d.lockedUntilMs ?? 0),
            },
          });
        }
        return out.sort((a, b) => b.record.lastFailureAtMs - a.record.lastFailureAtMs);
      },
      () =>
        Object.entries(this.localState.lockouts)
          .map(([keyHash, record]) => ({ keyHash, record }))
          .sort((a, b) => b.record.lastFailureAtMs - a.record.lastFailureAtMs)
    );
  }

  async clearAllLockouts(): Promise<number> {
    const existing = await this.listLockouts();
    for (const item of existing) {
      await this.clearLockout(item.keyHash);
    }
    return existing.length;
  }

  /* ------------------ Unified User & AI Sync Persistence ------------------- */

  private getLocalUserSyncBucket(userId: string): Record<string, unknown> {
    if (!this.localState.userSyncData[userId]) {
      this.localState.userSyncData[userId] = {};
    }
    return this.localState.userSyncData[userId];
  }

  async getUserSubDoc(
    userId: string,
    subCollection: string,
    docId: string
  ): Promise<Record<string, unknown> | null> {
    if (!isSafeDocId(userId) || !isSafeDocId(subCollection) || !isSafeDocId(docId)) return null;
    return this.runWithFallback(
      async (db) => {
        const snap = await db
          .collection("users")
          .doc(userId)
          .collection(subCollection)
          .doc(docId)
          .get();
        return snap.exists ? snap.data() ?? null : null;
      },
      () => {
        const key = `${subCollection}/${docId}`;
        const val = this.getLocalUserSyncBucket(userId)[key];
        return val && typeof val === "object" ? (val as Record<string, unknown>) : null;
      }
    );
  }

  async setUserSubDoc(
    userId: string,
    subCollection: string,
    docId: string,
    data: Record<string, unknown>
  ): Promise<void> {
    if (!isSafeDocId(userId) || !isSafeDocId(subCollection) || !isSafeDocId(docId)) return;
    const needsRootTouch = !this.touchedRootUserDocs.has(userId);
    const writeCount = needsRootTouch ? 2 : 1;
    await this.runWithFallback(
      async (db) => {
        const nowIso = new Date().toISOString();
        const userRef = db.collection("users").doc(userId);
        if (needsRootTouch) {
          await userRef.set({ uid: userId, updatedAt: nowIso }, { merge: true });
          this.touchedRootUserDocs.add(userId);
        }
        await userRef
          .collection(subCollection)
          .doc(docId)
          .set({ ...data, ownerId: userId, updatedAt: nowIso }, { merge: true });
      },
      () => {
        const key = `${subCollection}/${docId}`;
        this.getLocalUserSyncBucket(userId)[key] = {
          ...data,
          ownerId: userId,
          updatedAt: new Date().toISOString(),
        };
        this.persistLocalFile();
      },
      { count: writeCount, priority: "checkpoint" }
    );
  }

  async deleteUserSubDoc(userId: string, subCollection: string, docId: string): Promise<void> {
    if (!isSafeDocId(userId) || !isSafeDocId(subCollection) || !isSafeDocId(docId)) return;
    await this.runWithFallback(
      async (db) => {
        await db.collection("users").doc(userId).collection(subCollection).doc(docId).delete();
      },
      () => {
        const key = `${subCollection}/${docId}`;
        delete this.getLocalUserSyncBucket(userId)[key];
        this.persistLocalFile();
      },
      { count: 1, priority: "checkpoint" }
    );
  }

  async setUserSubDocsBatch(
    userId: string,
    subCollection: string,
    docs: Array<{ docId: string; data: Record<string, unknown> }>
  ): Promise<void> {
    if (!isSafeDocId(userId) || !isSafeDocId(subCollection) || docs.length === 0) return;
    for (const item of docs) {
      if (!isSafeDocId(item.docId)) return;
    }
    const nowIso = new Date().toISOString();
    const needsRootTouch = !this.touchedRootUserDocs.has(userId);
    const totalWrites = docs.length + (needsRootTouch ? 1 : 0);

    await this.runWithFallback(
      async (db) => {
        const userRef = db.collection("users").doc(userId);
        if (typeof db.batch === "function") {
          // Firestore WriteBatch allows up to 500 ops per commit; chunk cleanly at 400.
          const CHUNK_SIZE = 400;
          for (let offset = 0; offset < docs.length; offset += CHUNK_SIZE) {
            const batch = db.batch();
            if (offset === 0 && needsRootTouch) {
              batch.set(userRef, { uid: userId, updatedAt: nowIso }, { merge: true });
            }
            const chunk = docs.slice(offset, offset + CHUNK_SIZE);
            for (const item of chunk) {
              const subRef = userRef.collection(subCollection).doc(item.docId);
              batch.set(subRef, { ...item.data, ownerId: userId, updatedAt: nowIso }, { merge: true });
            }
            await batch.commit();
          }
          if (needsRootTouch) this.touchedRootUserDocs.add(userId);
          return;
        }

        if (needsRootTouch) {
          await userRef.set({ uid: userId, updatedAt: nowIso }, { merge: true });
          this.touchedRootUserDocs.add(userId);
        }
        for (const item of docs) {
          await userRef
            .collection(subCollection)
            .doc(item.docId)
            .set({ ...item.data, ownerId: userId, updatedAt: nowIso }, { merge: true });
        }
      },
      () => {
        const bucket = this.getLocalUserSyncBucket(userId);
        for (const item of docs) {
          bucket[`${subCollection}/${item.docId}`] = {
            ...item.data,
            ownerId: userId,
            updatedAt: nowIso,
          };
        }
        this.persistLocalFile();
      },
      { count: totalWrites, priority: "checkpoint" }
    );
  }

  async listUserSubCollection(
    userId: string,
    subCollection: string
  ): Promise<Array<{ id: string; data: Record<string, unknown> }>> {
    if (!isSafeDocId(userId) || !isSafeDocId(subCollection)) return [];
    return this.runWithFallback(
      async (db) => {
        const snap = await db.collection("users").doc(userId).collection(subCollection).get();
        return snap.docs.map((d) => ({ id: d.id, data: d.data() }));
      },
      () => {
        const bucket = this.getLocalUserSyncBucket(userId);
        const prefix = `${subCollection}/`;
        const out: Array<{ id: string; data: Record<string, unknown> }> = [];
        for (const [k, v] of Object.entries(bucket)) {
          if (k.startsWith(prefix) && v && typeof v === "object") {
            out.push({ id: k.slice(prefix.length), data: v as Record<string, unknown> });
          }
        }
        return out;
      }
    );
  }
}
