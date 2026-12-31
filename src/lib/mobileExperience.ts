import { useCallback, useEffect, useRef, useState } from "react";
import type { AnalysisSnapshot, Timeframe } from "../quant/types";

export type HapticStyle = "tap" | "success" | "warning" | "error";

const HAPTICS_STORAGE_KEY = "radar_market_haptics_enabled_v1";
const WAKE_LOCK_STORAGE_KEY = "radar_market_wake_lock_pref_v1";
const OFFLINE_SNAPSHOT_PREFIX = "radar_market_offline_snap_v1";

const HAPTIC_PATTERNS: Record<HapticStyle, number | number[]> = {
  tap: 10,
  success: [14, 32, 18],
  warning: [22, 40, 22],
  error: [28, 45, 28, 45, 28],
};

function safeLocalStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // ignore private browsing restrictions
  }
  return null;
}

export function isHapticsEnabled(): boolean {
  const store = safeLocalStorage();
  if (!store) return true;
  const raw = store.getItem(HAPTICS_STORAGE_KEY);
  if (raw === null) return true;
  return raw !== "0";
}

export function setHapticsEnabled(enabled: boolean): void {
  const store = safeLocalStorage();
  if (!store) return;
  try {
    store.setItem(HAPTICS_STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    // ignore quota errors
  }
}

export function isHapticsSupported(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.vibrate === "function"
  );
}

export function triggerHaptic(style: HapticStyle = "tap"): boolean {
  if (!isHapticsEnabled() || !isHapticsSupported()) return false;
  try {
    return Boolean(navigator.vibrate(HAPTIC_PATTERNS[style]));
  } catch {
    return false;
  }
}

export interface ShareTextPayload {
  title: string;
  text: string;
  url?: string;
}

export type ShareOutcome = "shared" | "copied" | "cancelled" | "failed";

export function supportsNativeMobileShare(): boolean {
  if (typeof navigator === "undefined" || typeof navigator.share !== "function") {
    return false;
  }
  if (typeof window !== "undefined") {
    const coarse = window.matchMedia?.("(pointer: coarse)")?.matches ?? false;
    const narrow = window.innerWidth < 1024;
    return coarse || narrow;
  }
  return true;
}

export async function shareOrCopyText(
  payload: ShareTextPayload
): Promise<ShareOutcome> {
  if (supportsNativeMobileShare()) {
    try {
      await navigator.share({
        title: payload.title,
        text: payload.text,
        ...(payload.url ? { url: payload.url } : {}),
      });
      triggerHaptic("success");
      return "shared";
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        return "cancelled";
      }
      // Fall through to clipboard fallback if native share fails
    }
  }

  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(payload.text);
      triggerHaptic("success");
      return "copied";
    }
  } catch {
    // fall through
  }

  return "failed";
}

interface BadgingCapable {
  setAppBadge?: (contents?: number) => Promise<void>;
  clearAppBadge?: () => Promise<void>;
}

export async function syncAppBadge(count: number): Promise<void> {
  if (typeof navigator === "undefined") return;
  const nav = navigator as unknown as BadgingCapable;
  try {
    if (count > 0 && typeof nav.setAppBadge === "function") {
      await nav.setAppBadge(Math.min(99, Math.floor(count)));
    } else if (typeof nav.clearAppBadge === "function") {
      await nav.clearAppBadge();
    }
  } catch {
    // ignore unsupported or permission-restricted environments
  }
}

export interface OfflineCachedSnapshotEnvelope {
  savedAtUtc: string;
  symbol: string;
  timeframe: Timeframe;
  snapshot: AnalysisSnapshot;
}

function snapshotCacheKey(symbol: string, timeframe: Timeframe): string {
  return `${OFFLINE_SNAPSHOT_PREFIX}:${symbol.toUpperCase()}:${timeframe}`;
}

export function compactSnapshotForOfflineCache(
  snapshot: AnalysisSnapshot,
  maxAlerts = 12
): AnalysisSnapshot {
  return {
    ...snapshot,
    alerts: snapshot.alerts.slice(0, maxAlerts),
    feedHealth: snapshot.feedHealth.slice(0, 8),
  };
}

export function saveOfflineSnapshotCache(snapshot: AnalysisSnapshot): boolean {
  const store = safeLocalStorage();
  if (!store) return false;
  try {
    const envelope: OfflineCachedSnapshotEnvelope = {
      savedAtUtc: new Date().toISOString(),
      symbol: snapshot.symbol,
      timeframe: snapshot.timeframe,
      snapshot: compactSnapshotForOfflineCache(snapshot),
    };
    store.setItem(
      snapshotCacheKey(snapshot.symbol, snapshot.timeframe),
      JSON.stringify(envelope)
    );
    return true;
  } catch {
    // Evict older cached snapshots if storage quota is tight
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < store.length; i++) {
        const k = store.key(i);
        if (k && k.startsWith(OFFLINE_SNAPSHOT_PREFIX)) {
          keysToRemove.push(k);
        }
      }
      keysToRemove.slice(0, Math.max(1, keysToRemove.length - 1)).forEach((k) => {
        store.removeItem(k);
      });
      const envelope: OfflineCachedSnapshotEnvelope = {
        savedAtUtc: new Date().toISOString(),
        symbol: snapshot.symbol,
        timeframe: snapshot.timeframe,
        snapshot: compactSnapshotForOfflineCache(snapshot, 6),
      };
      store.setItem(
        snapshotCacheKey(snapshot.symbol, snapshot.timeframe),
        JSON.stringify(envelope)
      );
      return true;
    } catch {
      return false;
    }
  }
}

export function loadOfflineSnapshotCache(
  symbol: string,
  timeframe: Timeframe
): OfflineCachedSnapshotEnvelope | null {
  const store = safeLocalStorage();
  if (!store) return null;
  try {
    const raw = store.getItem(snapshotCacheKey(symbol, timeframe));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<OfflineCachedSnapshotEnvelope>;
    if (
      !parsed ||
      typeof parsed.savedAtUtc !== "string" ||
      !parsed.snapshot ||
      !Array.isArray(parsed.snapshot.bars) ||
      parsed.snapshot.bars.length === 0
    ) {
      return null;
    }
    return parsed as OfflineCachedSnapshotEnvelope;
  } catch {
    return null;
  }
}

export function formatCachedAgeLabel(
  savedAtUtc: string,
  lang: "fa" | "en",
  nowMs = Date.now()
): string {
  const savedMs = Date.parse(savedAtUtc);
  if (!Number.isFinite(savedMs)) {
    return lang === "fa" ? "ذخیره محلی" : "Cached";
  }
  const diffMin = Math.max(0, Math.floor((nowMs - savedMs) / 60_000));
  if (diffMin < 1) {
    return lang === "fa" ? "لحظاتی پیش" : "just now";
  }
  if (diffMin < 60) {
    return lang === "fa" ? `${diffMin} دقیقه پیش` : `${diffMin}m ago`;
  }
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) {
    return lang === "fa" ? `${diffHours} ساعت پیش` : `${diffHours}h ago`;
  }
  const diffDays = Math.floor(diffHours / 24);
  return lang === "fa" ? `${diffDays} روز پیش` : `${diffDays}d ago`;
}

interface WakeLockSentinelLike {
  released: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: string, listener: () => void) => void;
}

interface WakeLockCapable {
  wakeLock?: {
    request: (type: "screen") => Promise<WakeLockSentinelLike>;
  };
}

export interface ScreenWakeLockState {
  supported: boolean;
  enabled: boolean;
  active: boolean;
  toggle: () => void;
  setEnabled: (next: boolean) => void;
}

export function useScreenWakeLock(): ScreenWakeLockState {
  const supported =
    typeof navigator !== "undefined" &&
    Boolean((navigator as unknown as WakeLockCapable).wakeLock?.request);

  const [enabled, setEnabledState] = useState<boolean>(() => {
    const store = safeLocalStorage();
    return store?.getItem(WAKE_LOCK_STORAGE_KEY) === "1";
  });
  const [active, setActive] = useState<boolean>(false);
  const sentinelRef = useRef<WakeLockSentinelLike | null>(null);

  const setEnabled = useCallback((next: boolean) => {
    setEnabledState(next);
    const store = safeLocalStorage();
    try {
      store?.setItem(WAKE_LOCK_STORAGE_KEY, next ? "1" : "0");
    } catch {
      // ignore
    }
    triggerHaptic(next ? "success" : "tap");
  }, []);

  const toggle = useCallback(() => {
    setEnabled(!enabled);
  }, [enabled, setEnabled]);

  useEffect(() => {
    if (!supported) {
      setActive(false);
      return;
    }

    let cancelled = false;

    const releaseLock = async () => {
      const current = sentinelRef.current;
      sentinelRef.current = null;
      if (current && !current.released) {
        try {
          await current.release();
        } catch {
          // ignore
        }
      }
      if (!cancelled) setActive(false);
    };

    const acquireLock = async () => {
      if (!enabled || document.visibilityState !== "visible") return;
      try {
        const nav = navigator as unknown as WakeLockCapable;
        const sentinel = await nav.wakeLock?.request("screen");
        if (!sentinel) return;
        if (cancelled) {
          await sentinel.release();
          return;
        }
        sentinelRef.current = sentinel;
        setActive(true);
        sentinel.addEventListener?.("release", () => {
          if (!cancelled) setActive(false);
        });
      } catch {
        if (!cancelled) setActive(false);
      }
    };

    if (enabled) {
      void acquireLock();
    } else {
      void releaseLock();
    }

    const handleVisibility = () => {
      if (enabled && document.visibilityState === "visible") {
        void acquireLock();
      }
    };

    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", handleVisibility);
      void releaseLock();
    };
  }, [enabled, supported]);

  return {
    supported,
    enabled,
    active,
    toggle,
    setEnabled,
  };
}

export interface PullToRefreshState {
  pullDistance: number;
  ready: boolean;
  refreshing: boolean;
}

const PULL_THRESHOLD_PX = 68;
const PULL_MAX_PX = 104;

export function shouldIgnorePullStartTarget(target: EventTarget | null): boolean {
  if (!target || typeof HTMLElement === "undefined") return false;
  if (!(target instanceof HTMLElement)) return false;
  // Never hijack chart canvas panning, modals, or scrollable sub-containers
  if (
    target.closest(
      'canvas, [data-no-pull-refresh="true"], [role="dialog"], input, textarea, select'
    )
  ) {
    return true;
  }
  return false;
}

export function usePullToRefresh(
  onRefresh: () => Promise<void> | void,
  disabled = false
): PullToRefreshState {
  const [pullDistance, setPullDistance] = useState(0);
  const [refreshing, setRefreshing] = useState(false);

  const startYRef = useRef<number | null>(null);
  const startXRef = useRef<number | null>(null);
  const snappedRef = useRef<boolean>(false);
  const pullDistanceRef = useRef<number>(0);
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;

  useEffect(() => {
    if (disabled || typeof window === "undefined") return;

    const handleTouchStart = (e: TouchEvent) => {
      if (refreshing || e.touches.length !== 1) return;
      if (window.innerWidth >= 1024) return;
      if (window.scrollY > 2) return;
      if (shouldIgnorePullStartTarget(e.target)) return;

      startYRef.current = e.touches[0].clientY;
      startXRef.current = e.touches[0].clientX;
      snappedRef.current = false;
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (startYRef.current === null || startXRef.current === null || refreshing) {
        return;
      }
      if (window.scrollY > 2) {
        startYRef.current = null;
        startXRef.current = null;
        pullDistanceRef.current = 0;
        setPullDistance(0);
        return;
      }
      const dy = e.touches[0].clientY - startYRef.current;
      const dx = Math.abs(e.touches[0].clientX - startXRef.current);
      if (dy <= 6 || dx > dy * 0.8) {
        if (pullDistanceRef.current !== 0) {
          pullDistanceRef.current = 0;
          setPullDistance(0);
        }
        return;
      }
      // Dampened elastic resistance
      const damped = Math.min(PULL_MAX_PX, Math.round(dy * 0.48));
      pullDistanceRef.current = damped;
      setPullDistance(damped);
      if (damped >= PULL_THRESHOLD_PX && !snappedRef.current) {
        snappedRef.current = true;
        triggerHaptic("tap");
      } else if (damped < PULL_THRESHOLD_PX && snappedRef.current) {
        snappedRef.current = false;
      }
    };

    const handleTouchEnd = async () => {
      if (startYRef.current === null) return;
      const reached = pullDistanceRef.current >= PULL_THRESHOLD_PX;
      startYRef.current = null;
      startXRef.current = null;
      snappedRef.current = false;

      if (!reached) {
        pullDistanceRef.current = 0;
        setPullDistance(0);
        return;
      }

      setRefreshing(true);
      setPullDistance(52);
      pullDistanceRef.current = 52;
      triggerHaptic("success");
      try {
        await onRefreshRef.current();
      } finally {
        window.setTimeout(() => {
          setRefreshing(false);
          setPullDistance(0);
          pullDistanceRef.current = 0;
        }, 320);
      }
    };

    window.addEventListener("touchstart", handleTouchStart, { passive: true });
    window.addEventListener("touchmove", handleTouchMove, { passive: true });
    window.addEventListener("touchend", handleTouchEnd, { passive: true });
    window.addEventListener("touchcancel", handleTouchEnd, { passive: true });

    return () => {
      window.removeEventListener("touchstart", handleTouchStart);
      window.removeEventListener("touchmove", handleTouchMove);
      window.removeEventListener("touchend", handleTouchEnd);
      window.removeEventListener("touchcancel", handleTouchEnd);
    };
  }, [disabled, refreshing]);

  return {
    pullDistance,
    ready: pullDistance >= PULL_THRESHOLD_PX,
    refreshing,
  };
}

// ============================================================================
// Modern PWA APIs: View Transitions, VisualViewport, Data Saver, Favorites
// ============================================================================

interface DocumentWithViewTransition {
  startViewTransition?: (updateCallback: () => void) => {
    finished: Promise<void>;
  };
}

/**
 * Wraps UI tab transitions in the native View Transitions API when available,
 * respecting prefers-reduced-motion and falling back synchronously otherwise.
 */
export function startSmoothViewTransition(update: () => void): void {
  if (typeof document === "undefined" || typeof window === "undefined") {
    update();
    return;
  }
  const prefersReduced =
    window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
  const doc = document as unknown as DocumentWithViewTransition;
  if (prefersReduced || typeof doc.startViewTransition !== "function") {
    update();
    return;
  }
  try {
    doc.startViewTransition(() => {
      update();
    });
  } catch {
    update();
  }
}

/**
 * Tracks the live VisualViewport height (excluding iOS/Android software keyboard)
 * so draggable bottom sheets stay flush above the keyboard when typing.
 */
export function useVisualViewportHeight(): number | null {
  const [height, setHeight] = useState<number | null>(() => {
    if (typeof window === "undefined") return null;
    return window.visualViewport?.height ?? window.innerHeight;
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    const vv = window.visualViewport;
    const update = () => {
      setHeight(vv ? Math.round(vv.height) : window.innerHeight);
    };
    update();
    vv?.addEventListener("resize", update);
    window.addEventListener("resize", update);
    return () => {
      vv?.removeEventListener("resize", update);
      window.removeEventListener("resize", update);
    };
  }, []);

  return height;
}

interface NetworkInformationLike {
  saveData?: boolean;
  effectiveType?: string;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

export interface MobileNetworkProfile {
  saveData: boolean;
  effectiveType: string;
  isConstrained: boolean;
}

export function useMobileNetworkProfile(): MobileNetworkProfile {
  const readProfile = (): MobileNetworkProfile => {
    if (typeof navigator === "undefined") {
      return { saveData: false, effectiveType: "4g", isConstrained: false };
    }
    const conn = (navigator as unknown as { connection?: NetworkInformationLike }).connection;
    const saveData = Boolean(conn?.saveData);
    const effectiveType = conn?.effectiveType || "4g";
    const isConstrained =
      saveData || effectiveType === "slow-2g" || effectiveType === "2g";
    return { saveData, effectiveType, isConstrained };
  };

  const [profile, setProfile] = useState<MobileNetworkProfile>(readProfile);

  useEffect(() => {
    if (typeof navigator === "undefined") return;
    const conn = (navigator as unknown as { connection?: NetworkInformationLike }).connection;
    if (!conn?.addEventListener) return;
    const onChange = () => setProfile(readProfile());
    conn.addEventListener("change", onChange);
    return () => {
      conn.removeEventListener?.("change", onChange);
    };
  }, []);

  return profile;
}

const PINNED_SYMBOLS_KEY = "radar_market_pinned_symbols_v1";

export function loadPinnedSymbols(): string[] {
  const store = safeLocalStorage();
  if (!store) return [];
  try {
    const raw = store.getItem(PINNED_SYMBOLS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((s): s is string => typeof s === "string")
      : [];
  } catch {
    return [];
  }
}

export function togglePinnedSymbol(current: string[], symbol: string): string[] {
  const upper = symbol.toUpperCase();
  const exists = current.some((s) => s.toUpperCase() === upper);
  const next = exists
    ? current.filter((s) => s.toUpperCase() !== upper)
    : [symbol, ...current.filter((s) => s.toUpperCase() !== upper)];
  const store = safeLocalStorage();
  try {
    store?.setItem(PINNED_SYMBOLS_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}

export function sortSymbolsWithPins(symbols: string[], pinned: string[]): string[] {
  if (pinned.length === 0) return symbols;
  const pinSet = new Set(pinned.map((s) => s.toUpperCase()));
  const pinnedList: string[] = [];
  const restList: string[] = [];
  for (const s of symbols) {
    if (pinSet.has(s.toUpperCase())) pinnedList.push(s);
    else restList.push(s);
  }
  return [...pinnedList, ...restList];
}

export function cycleWatchlistSymbol(
  symbols: string[],
  currentSymbol: string,
  direction: 1 | -1
): string {
  if (symbols.length <= 1) return currentSymbol;
  const idx = symbols.indexOf(currentSymbol);
  if (idx === -1) return symbols[0];
  const nextIdx = (idx + direction + symbols.length) % symbols.length;
  return symbols[nextIdx];
}

export function computeSheetDragOffset(deltaY: number): number {
  if (deltaY >= 0) return deltaY;
  // Subtle rubber-band resistance when pulling upward past resting position
  return -Math.round(Math.pow(Math.abs(deltaY), 0.65));
}

export function shouldDismissSheetDrag(
  offsetPx: number,
  velocityPxPerMs: number,
  thresholdPx = 95
): boolean {
  return offsetPx >= thresholdPx || (offsetPx > 32 && velocityPxPerMs >= 0.55);
}

export async function toggleLandscapeOrientation(
  lockLandscape: boolean
): Promise<boolean> {
  if (typeof window === "undefined" || typeof screen === "undefined") return false;
  const orientation = screen.orientation as unknown as {
    lock?: (mode: string) => Promise<void>;
    unlock?: () => void;
  };
  try {
    if (lockLandscape && typeof orientation?.lock === "function") {
      await orientation.lock("landscape");
      return true;
    }
    if (!lockLandscape && typeof orientation?.unlock === "function") {
      orientation.unlock();
      return true;
    }
  } catch {
    // Many mobile browsers restrict orientation.lock unless in fullscreen
  }
  return false;
}

