import { useCallback, useEffect, useRef, useState } from "react";
import { registerSW } from "virtual:pwa-register";

export interface PwaUpdateState {
  updateAvailable: boolean;
  bannerDismissed: boolean;
  checkingUpdate: boolean;
  updating: boolean;
  isStandalonePwa: boolean;
  currentBuildId: string;
  latestBuildId: string | null;
  lastCheckStatus: "idle" | "up-to-date" | "update-available" | "error";
  lastCheckedUtc: string | null;
  checkForUpdate: () => Promise<"update-available" | "up-to-date" | "error">;
  applyUpdate: (options?: { forceClearCache?: boolean }) => Promise<void>;
  dismissBanner: () => void;
}

const CURRENT_BUILD_ID =
  typeof __APP_BUILD_ID__ === "string" && __APP_BUILD_ID__.trim()
    ? __APP_BUILD_ID__.trim()
    : "local";

const POLL_INTERVAL_MS = 60_000;
const MIN_CHECK_GAP_MS = 12_000;

function detectStandalonePwa(): boolean {
  if (typeof window === "undefined") return false;
  const mqStandalone =
    typeof window.matchMedia === "function" &&
    (window.matchMedia("(display-mode: standalone)").matches ||
      window.matchMedia("(display-mode: fullscreen)").matches ||
      window.matchMedia("(display-mode: minimal-ui)").matches);
  const iosStandalone =
    (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
  const twa = typeof document !== "undefined" && document.referrer.startsWith("android-app://");
  return mqStandalone || iosStandalone || twa;
}

function stripCacheBustParamFromUrl(): void {
  if (typeof window === "undefined") return;
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.has("_rmv")) {
      url.searchParams.delete("_rmv");
      const clean = `${url.pathname}${url.search}${url.hash}`;
      window.history.replaceState(null, "", clean || "/");
    }
  } catch {
    // ignore URL parse failures in restricted environments
  }
}

async function fetchServerBuildId(): Promise<string | null> {
  if (typeof window === "undefined") return null;
  if (window.location.protocol !== "http:" && window.location.protocol !== "https:") {
    return null;
  }
  const resp = await fetch(`/api/app-version?t=${Date.now()}`, {
    method: "GET",
    cache: "no-store",
    headers: {
      "Cache-Control": "no-cache, no-store, must-revalidate",
      Pragma: "no-cache",
    },
  });
  if (!resp.ok) return null;
  const data = (await resp.json()) as { ok?: boolean; buildId?: unknown };
  if (typeof data.buildId === "string" && data.buildId.trim()) {
    return data.buildId.trim();
  }
  return null;
}

export function usePwaUpdate(): PwaUpdateState {
  const [swNeedRefresh, setSwNeedRefresh] = useState(false);
  const [versionMismatch, setVersionMismatch] = useState(false);
  const [latestBuildId, setLatestBuildId] = useState<string | null>(null);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [isStandalonePwa, setIsStandalonePwa] = useState<boolean>(() => detectStandalonePwa());
  const [lastCheckStatus, setLastCheckStatus] = useState<
    "idle" | "up-to-date" | "update-available" | "error"
  >("idle");
  const [lastCheckedUtc, setLastCheckedUtc] = useState<string | null>(null);

  const swRegRef = useRef<ServiceWorkerRegistration | null>(null);
  const updateSwFnRef = useRef<((reloadPage?: boolean) => Promise<void>) | null>(null);
  const lastAutoCheckAtRef = useRef<number>(0);
  const reloadingRef = useRef<boolean>(false);

  const updateAvailable = swNeedRefresh || versionMismatch;

  // Clean up any temporary cache-busting query param from a prior update reload
  useEffect(() => {
    stripCacheBustParamFromUrl();
  }, []);

  // Track display-mode transitions (e.g. after install)
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(display-mode: standalone)");
    const onChange = () => setIsStandalonePwa(detectStandalonePwa());
    onChange();
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", onChange);
      return () => mq.removeEventListener("change", onChange);
    }
    return undefined;
  }, []);

  // Register Service Worker cleanly on HTTP(S) origins
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (window.location.protocol !== "http:" && window.location.protocol !== "https:") return;
    if (!("serviceWorker" in navigator)) return;

    try {
      const updateSW = registerSW({
        immediate: true,
        onNeedRefresh() {
          setSwNeedRefresh(true);
          setBannerDismissed(false);
          setLastCheckStatus("update-available");
        },
        onRegisteredSW(_swUrl, registration) {
          if (registration) {
            swRegRef.current = registration;
            if (registration.waiting) {
              setSwNeedRefresh(true);
              setLastCheckStatus("update-available");
            }
          }
        },
        onRegisterError() {
          // Ignore SW registration failures in restricted iframes/private browsing;
          // /api/app-version polling still provides full update detection.
        },
      });
      updateSwFnRef.current = updateSW;
    } catch {
      // ignore if virtual:pwa-register cannot register in current context
    }
  }, []);

  const runVersionCheck = useCallback(
    async (manual: boolean): Promise<"update-available" | "up-to-date" | "error"> => {
      const now = Date.now();
      if (!manual && now - lastAutoCheckAtRef.current < MIN_CHECK_GAP_MS) {
        return swNeedRefresh || versionMismatch ? "update-available" : "up-to-date";
      }
      lastAutoCheckAtRef.current = now;

      if (manual) setCheckingUpdate(true);
      try {
        // Trigger SW update check in parallel with build-version endpoint check
        const swCheckPromise = (async () => {
          try {
            if (swRegRef.current) {
              await swRegRef.current.update();
              if (swRegRef.current.waiting) {
                setSwNeedRefresh(true);
                return true;
              }
            } else if ("serviceWorker" in navigator) {
              const existing = await navigator.serviceWorker.getRegistration();
              if (existing) {
                swRegRef.current = existing;
                await existing.update();
                if (existing.waiting) {
                  setSwNeedRefresh(true);
                  return true;
                }
              }
            }
          } catch {
            // ignore SW update check error
          }
          return false;
        })();

        const [swHasUpdate, serverBuildId] = await Promise.all([
          swCheckPromise,
          fetchServerBuildId(),
        ]);

        setLastCheckedUtc(new Date().toISOString());

        const hasBuildMismatch = Boolean(
          serverBuildId && CURRENT_BUILD_ID !== "local" && serverBuildId !== CURRENT_BUILD_ID
        );

        if (serverBuildId) {
          setLatestBuildId(serverBuildId);
        }

        if (hasBuildMismatch) {
          setVersionMismatch(true);
          setBannerDismissed(false);
          setLastCheckStatus("update-available");
          return "update-available";
        }

        if (swHasUpdate || swNeedRefresh) {
          setBannerDismissed(false);
          setLastCheckStatus("update-available");
          return "update-available";
        }

        setLastCheckStatus("up-to-date");
        return "up-to-date";
      } catch {
        setLastCheckStatus("error");
        return "error";
      } finally {
        if (manual) setCheckingUpdate(false);
      }
    },
    [swNeedRefresh, versionMismatch]
  );

  // Automatic background polling + instant check when returning to PWA from background
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (window.location.protocol !== "http:" && window.location.protocol !== "https:") return;

    const initialTimer = window.setTimeout(() => {
      void runVersionCheck(false);
    }, 1500);

    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void runVersionCheck(false);
      }
    }, POLL_INTERVAL_MS);

    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        void runVersionCheck(false);
      }
    };
    const handleFocus = () => {
      void runVersionCheck(false);
    };
    const handleOnline = () => {
      void runVersionCheck(false);
    };

    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("focus", handleFocus);
    window.addEventListener("online", handleOnline);

    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("focus", handleFocus);
      window.removeEventListener("online", handleOnline);
    };
  }, [runVersionCheck]);

  const performCacheBustedReload = useCallback((targetBuild?: string | null) => {
    if (reloadingRef.current || typeof window === "undefined") return;
    reloadingRef.current = true;
    try {
      const url = new URL(window.location.href);
      url.searchParams.set("_rmv", targetBuild || Date.now().toString(36));
      window.location.replace(url.toString());
    } catch {
      window.location.reload();
    }
  }, []);

  const applyUpdate = useCallback(
    async (options?: { forceClearCache?: boolean }) => {
      if (updating) return;
      setUpdating(true);

      try {
        // 1. Purge all Cache Storage buckets so stale HTML/JS/CSS can never linger
        if (typeof window !== "undefined" && "caches" in window) {
          const cacheKeys = await window.caches.keys();
          await Promise.all(cacheKeys.map((key) => window.caches.delete(key)));
        }

        // 2. Activate any waiting Service Worker (or reset stale SW registrations)
        if ("serviceWorker" in navigator) {
          const reg = swRegRef.current ?? (await navigator.serviceWorker.getRegistration());
          if (reg?.waiting) {
            // Listen for controllerchange so reload happens right after new SW activates
            const controllerChanged = new Promise<void>((resolve) => {
              const onCtrl = () => {
                navigator.serviceWorker.removeEventListener("controllerchange", onCtrl);
                resolve();
              };
              navigator.serviceWorker.addEventListener("controllerchange", onCtrl);
              window.setTimeout(() => {
                navigator.serviceWorker.removeEventListener("controllerchange", onCtrl);
                resolve();
              }, 1400);
            });

            if (updateSwFnRef.current) {
              // Pass reloadPage=false so we control the cache-busted reload ourselves
              await updateSwFnRef.current(false).catch(() => {
                reg.waiting?.postMessage({ type: "SKIP_WAITING" });
              });
            } else {
              reg.waiting.postMessage({ type: "SKIP_WAITING" });
            }
            await controllerChanged;
          } else if (options?.forceClearCache || versionMismatch) {
            // Unregister any stale SW so the fresh navigation installs the latest worker cleanly
            const regs = await navigator.serviceWorker.getRegistrations();
            await Promise.all(regs.map((r) => r.unregister().catch(() => false)));
          }
        }
      } catch {
        // Proceed with cache-busted reload even if SW APIs threw in private mode
      } finally {
        performCacheBustedReload(latestBuildId);
      }
    },
    [updating, versionMismatch, latestBuildId, performCacheBustedReload]
  );

  const checkForUpdate = useCallback(() => runVersionCheck(true), [runVersionCheck]);

  const dismissBanner = useCallback(() => {
    setBannerDismissed(true);
  }, []);

  return {
    updateAvailable,
    bannerDismissed,
    checkingUpdate,
    updating,
    isStandalonePwa,
    currentBuildId: CURRENT_BUILD_ID,
    latestBuildId,
    lastCheckStatus,
    lastCheckedUtc,
    checkForUpdate,
    applyUpdate,
    dismissBanner,
  };
}
