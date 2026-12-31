/**
 * Market Radar — Strictly Read-Only Full-Stack Server (Express + Vite Dev Middleware).
 *
 * Modular entry point responsible solely for:
 * - Environment loading, security & CORS middleware
 * - Registering domain route modules (Auth/Sync, ML, AAT, Arena, Market Brain, FVG, Admin, Market Data)
 * - Health/liveness/readiness probes, static asset serving, and graceful shutdown
 */

import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import express, { type NextFunction, type Request, type Response } from "express";
import { registerAuthAndSyncRoutes } from "./server/authRoutes";
import { registerMlRoutes } from "./server/ml/mlRoutes";
import { registerArenaRoutes } from "./server/arena/arenaRoutes";
import { registerMarketBrainRoutes } from "./server/arena/marketBrainService";
import { registerAatRoutes } from "./server/aat/aatRoutes";
import { registerFvgRoutes } from "./server/fvg/fvgService";
import { ServerCheckpointCoordinator, registerCheckpointRoutes } from "./server/checkpointCoordinator";
import { registerAdminControlRoutes } from "./server/adminControlService";
import { registerMarketRoutes } from "./server/marketRoutes";
import { isForexWeekendUtc } from "./server/marketDataFetchers";
import { isAllowedRequestOrigin } from "./server/authSecurity";
import { logger } from "./server/logger";

declare const __dirname: string | undefined;

const currentDir =
  typeof __dirname === "string" && __dirname.length > 0
    ? __dirname
    : process.argv[1]
      ? path.dirname(path.resolve(process.argv[1]))
      : process.cwd();

const envCandidates = [
  process.env.MARKET_RADAR_ENV_PATH,
  path.join(currentDir, ".env"),
  path.join(currentDir, "..", ".env"),
].filter((p): p is string => Boolean(p && p.trim()));

for (const envFile of envCandidates) {
  if (fs.existsSync(envFile)) {
    dotenv.config({ path: envFile, override: false });
  }
}

const rawPort = process.env.PORT;
const parsedPort = rawPort !== undefined && rawPort !== "" ? Number(rawPort) : 3000;
const PORT = Number.isFinite(parsedPort) && parsedPort >= 0 ? parsedPort : 3000;
const HOST = process.env.HOST?.trim() || "0.0.0.0";

async function createServer() {
  const isElectronRuntime = process.env.MARKET_RADAR_ELECTRON === "1";
  const isProd = process.env.NODE_ENV === "production" || isElectronRuntime;
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);

  // Security headers (omitting X-Frame-Options: DENY so iframe embedding works cleanly)
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    if (isProd && req.secure) {
      res.setHeader(
        "Strict-Transport-Security",
        "max-age=63072000; includeSubDomains; preload"
      );
    }
    next();
  });

  app.use(express.json({ limit: "256kb" }));
  app.use(express.urlencoded({ extended: false, limit: "256kb" }));

  // Allow credentials only for exact APP_URL / matching host / packaged Electron loopback callers
  app.use((req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (
      typeof origin === "string" &&
      isAllowedRequestOrigin({
        originHeader: origin,
        appUrl: process.env.APP_URL,
        publicSiteUrl: process.env.PUBLIC_SITE_URL,
        renderExternalUrl: process.env.RENDER_EXTERNAL_URL,
        forwardedHost: String(req.headers["x-forwarded-host"] || ""),
        host: String(req.headers.host || ""),
        forwardedProto: String(req.headers["x-forwarded-proto"] || ""),
        isElectronLoopback: isElectronRuntime,
      })
    ) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    }
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  });

  // Register modular domain route services (sharing single backing store)
  const authGate = registerAuthAndSyncRoutes(app, { isElectronRuntime });
  const mlStore = registerMlRoutes(app, authGate, authGate.store);
  const aatService = registerAatRoutes(app, authGate, authGate.store);
  const arenaService = registerArenaRoutes(app, authGate, authGate.store, () =>
    aatService.getArenaAatEvaluator()
  );
  const marketBrainService = registerMarketBrainRoutes(app, authGate, authGate.store);
  const fvgService = registerFvgRoutes(app, authGate, authGate.store);

  const checkpointCoordinator = new ServerCheckpointCoordinator({
    authStore: authGate.store,
    mlStore,
    aatService,
    arenaService,
    fvgService,
  });
  checkpointCoordinator.startPeriodicLoop();
  registerCheckpointRoutes(app, authGate, checkpointCoordinator, authGate.store);

  const adminControlService = registerAdminControlRoutes(app, {
    store: authGate.store,
    authGate,
    arenaService,
    aatService,
    fvgService,
    marketBrainService,
    checkpointCoordinator,
  });

  registerMarketRoutes(app, authGate, adminControlService);
  await authGate.store.logDiagnostics();

  // Health, liveness, readiness, and cron wake probes
  const handleLivenessCheck = (_req: Request, res: Response) => {
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate, max-age=0");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.status(200).json({
      status: "ok",
      ok: true,
      probe: "liveness",
      service: "market-radar",
      uptimeSec: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
      readOnly: true,
      liveTrading: false,
      forexWeekend: isForexWeekendUtc(),
    });
  };

  const handleWakeAndLivenessCheck = (req: Request, res: Response) => {
    arenaService.wakeFromHealthPing(true);
    aatService.wakeFromHealthPing(true);
    fvgService.wakeFromHealthPing(true);
    void authGate.store
      .getStatus()
      .then((status) => {
        logger.health("ok", {
          uptimeSec: Math.floor(process.uptime()),
          backendMode: status.storageBackend,
        });
      })
      .catch(() => {
        logger.health("ok", { uptimeSec: Math.floor(process.uptime()) });
      });
    handleLivenessCheck(req, res);
  };

  const handleReadinessCheck = async (_req: Request, res: Response) => {
    const storeStatus = await authGate.store.getStatus();
    const isProduction = process.env.NODE_ENV === "production" && !isElectronRuntime;
    const allowEphemeral = process.env.AAT_ALLOW_EPHEMERAL_FALLBACK === "1";
    const ready =
      !isProduction ||
      storeStatus.storageBackend === "turso" ||
      storeStatus.storageBackend === "firestore" ||
      allowEphemeral;
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate, max-age=0");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.status(ready ? 200 : 503).json({
      status: ready ? "ready" : "degraded",
      ok: ready,
      probe: "readiness",
      service: "market-radar",
      storageBackend: storeStatus.storageBackend,
      uptimeSec: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
      readOnly: true,
      liveTrading: false,
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
      forexWeekend: isForexWeekendUtc(),
    });
  };

  app.all(["/api/health/live", "/api/health/live/"], handleLivenessCheck);
  app.all(
    [
      "/api/health",
      "/api/health/",
      "/health",
      "/health/",
      "/ping",
      "/ping/",
      "/api/ping",
      "/api/ping/",
    ],
    handleWakeAndLivenessCheck
  );
  app.all(["/api/health/ready", "/api/health/ready/"], handleReadinessCheck);

  const distCandidates = [
    process.env.MARKET_RADAR_DIST_DIR,
    path.join(currentDir, "dist"),
    path.join(currentDir, "..", "dist"),
  ].filter((p): p is string => Boolean(p && p.trim()));
  const distDir =
    distCandidates.find((d) => fs.existsSync(path.join(d, "index.html"))) ??
    path.join(currentDir, "dist");

  const serverBootAtUtc = new Date().toISOString();
  const devBuildId =
    process.env.MARKET_RADAR_DEV_BUILD_ID || `dev-${Date.now().toString(36)}`;
  if (!isProd && !process.env.MARKET_RADAR_DEV_BUILD_ID) {
    process.env.MARKET_RADAR_DEV_BUILD_ID = devBuildId;
  }

  const readCurrentAppVersion = (): {
    buildId: string;
    builtAtUtc: string;
    mode: "prod" | "dev";
  } => {
    if (isProd) {
      const versionFile = path.join(distDir, "app-version.json");
      try {
        if (fs.existsSync(versionFile)) {
          const parsed = JSON.parse(fs.readFileSync(versionFile, "utf-8")) as {
            buildId?: unknown;
            builtAtUtc?: unknown;
          };
          if (typeof parsed.buildId === "string" && parsed.buildId.trim()) {
            return {
              buildId: parsed.buildId.trim(),
              builtAtUtc:
                typeof parsed.builtAtUtc === "string" ? parsed.builtAtUtc : serverBootAtUtc,
              mode: "prod",
            };
          }
        }
        const indexPath = path.join(distDir, "index.html");
        if (fs.existsSync(indexPath)) {
          const stat = fs.statSync(indexPath);
          return {
            buildId: `prod-${Math.floor(stat.mtimeMs).toString(36)}`,
            builtAtUtc: stat.mtime.toISOString(),
            mode: "prod",
          };
        }
      } catch {
        // fall through to boot build id
      }
      return {
        buildId: `prod-${serverBootAtUtc.replace(/[-:.TZ]/g, "").slice(0, 14)}`,
        builtAtUtc: serverBootAtUtc,
        mode: "prod",
      };
    }
    return {
      buildId: devBuildId,
      builtAtUtc: serverBootAtUtc,
      mode: "dev",
    };
  };

  app.get("/api/app-version", (_req: Request, res: Response) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    const ver = readCurrentAppVersion();
    res.json({
      ok: true,
      buildId: ver.buildId,
      builtAtUtc: ver.builtAtUtc,
      mode: ver.mode,
      serverTimeUtc: new Date().toISOString(),
    });
  });

  if (!isProd) {
    app.get("/@vite/client", (_req: Request, res: Response) => {
      res.type("application/javascript").send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement("style");
    style.setAttribute("type", "text/css");
    style.setAttribute("data-vite-dev-id", id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    decline() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url, queryToInject) {
  if (!url || !queryToInject) return url;
  const sep = url.includes("?") ? "&" : "?";
  return url + sep + queryToInject;
}
export class ErrorOverlay {}
`);
    });

    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distDir)) {
    const noCacheNames = new Set([
      "index.html",
      "sw.js",
      "registerSW.js",
      "manifest.webmanifest",
      "app-version.json",
    ]);
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          const baseName = path.basename(filePath);
          if (noCacheNames.has(baseName) || baseName.startsWith("workbox-")) {
            res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
            res.setHeader("Pragma", "no-cache");
            res.setHeader("Expires", "0");
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
          }
        },
      })
    );
    app.get("*", (req: Request, res: Response) => {
      const p = req.path;
      if (p.startsWith("/api/")) {
        res.status(404).json({ error: "Not found" });
        return;
      }
      if (p.startsWith("/auth/")) {
        res.status(404).end();
        return;
      }
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
      res.setHeader("Pragma", "no-cache");
      res.setHeader("Expires", "0");
      res.sendFile(path.join(distDir, "index.html"));
    });
  }

  // Central API error handler — logs full detail, masks raw 5xx messages in production
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    const status =
      typeof (err as { status?: unknown })?.status === "number"
        ? (err as { status: number }).status
        : 500;
    if (status >= 500) {
      logger.apiError(`${req.method} ${req.path} failed with status ${status}`, err, {
        method: req.method,
        path: req.path,
        status,
      });
    }
    if (res.headersSent) {
      return next(err);
    }
    const clientMessage =
      status >= 500 && isProd
        ? "Internal server error"
        : err instanceof Error
          ? err.message
          : String(err);
    res.status(status).json({
      ok: false,
      error: clientMessage,
    });
  });

  const httpServer = app.listen(PORT, HOST, () => {
    const addr = httpServer.address();
    const actualPort = typeof addr === "object" && addr ? addr.port : PORT;
    console.log(`Market Radar (Read-Only) listening on http://${HOST}:${actualPort}`);
    logger.boot("Market Radar server listening", {
      host: HOST,
      port: actualPort,
      nodeEnv: process.env.NODE_ENV || "development",
      platform: process.platform,
      pid: process.pid,
    });
    if (isElectronRuntime) {
      console.log(`MARKET_RADAR_SERVER_READY ${JSON.stringify({ host: HOST, port: actualPort })}`);
    }
  });

  let isShuttingDown = false;
  const gracefulShutdown = async (signal: string) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    const reason = signal === "SIGTERM" ? "sigterm-shutdown" : "sigint-shutdown";
    console.log(`[server] Received ${signal} — flushing dirty state to storage before exit...`);
    logger.syncFlush(`Received ${signal} — initiating graceful shutdown flush`, { signal, reason });
    try {
      const shutdownTimer = setTimeout(() => {
        logger.fatal("Shutdown flush timed out after 8s — forcing exit");
        console.warn("[server] Shutdown flush timed out after 8s — forcing exit.");
        process.exit(0);
      }, 8000);
      if (typeof shutdownTimer.unref === "function") shutdownTimer.unref();

      await adminControlService.flushAdminDocs();
      await checkpointCoordinator.flushAll({ force: true, reason });
      checkpointCoordinator.stopPeriodicLoop();
      arenaService.stopBackgroundBackupLoop();
      aatService.stopBackgroundSchedulerLoop();
      fvgService.stopBackgroundLoop();
    } catch (err) {
      logger.syncError("Shutdown flush error", err, { signal });
      console.error("[server] Shutdown flush error:", err);
    }
    httpServer.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1000).unref();
  };
  process.on("SIGTERM", () => void gracefulShutdown("SIGTERM"));
  process.on("SIGINT", () => void gracefulShutdown("SIGINT"));
}

process.on("unhandledRejection", (reason: unknown) => {
  logger.fatal("Unhandled promise rejection in Node process", reason);
});

process.on("uncaughtException", (err: Error) => {
  logger.fatal("Uncaught exception in Node process", err);
});

createServer().catch((err) => {
  logger.fatal("Failed to start Market Radar server", err);
  console.error("Failed to start Market Radar server:", err);
  process.exit(1);
});
