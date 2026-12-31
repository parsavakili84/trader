import React, { Suspense, lazy, useState, useEffect, useCallback, useMemo, useRef } from "react";
import {
  RefreshCw,
  Pause,
  Play,
  Settings,
  Radio,
  Database,
  Info,
  Languages,
  ChevronDown,
  LogOut,
  SlidersHorizontal,
  X,
  Menu,
  LayoutDashboard,
  Bot,
  Trophy,
  Wrench,
  Crosshair,
  Layers,
  ShieldCheck,
  AlertTriangle,
  Megaphone,
  CheckCircle2,
  OctagonAlert,
} from "lucide-react";
import { RadarBrandMark } from "./components/RadarBrandMark";
import {
  DEFAULT_USER_CONFIG,
  PROFILE_TIMEFRAMES,
  SYMBOL_LABELS,
  fetchAndAnalyzeSymbol,
  fetchGoldMacroSnapshot,
  fetchSiblingTimeframeBars,
  isForexWeekendUtc,
} from "./quant/engine";
import { computeUnifiedConfluence } from "./quant/confluence";
import { computeMtfAlignment } from "./quant/mtfAlignment";
import { synthesizeExecutiveVerdict } from "./quant/executiveVerdict";
import { analyzeLiquidityGrabSetup } from "./quant/liquidityGrab";
import { classifyAssetClass, computeGoldKalmanFairValue } from "./quant/multiAssetQuant";
import {
  autoTrackPaperTrade,
  calculatePositionRisk,
  closePaperTradeManually,
  loadPaperTrades,
  loadRiskCalcSettings,
  markToMarketPaperTrades,
  savePaperTrades,
  saveRiskCalcSettings,
  summarizePaperTrades,
  type PaperTrade,
  type RiskCalcSettings,
} from "./quant/paperAndRisk";
import {
  hydrateRlMemory,
  loadRlMemory,
  resetRlMemory,
  type PersistedRlMemory,
} from "./quant/deepRlModel";
import {
  clearLocalTrainingRuns,
  createIdleTrainingProgress,
  loadLocalTrainingRuns,
  runMultiYearHistoricalCurriculum,
  saveLocalTrainingRuns,
} from "./quant/historicalTrainer";
import {
  loadDrawingsForScope,
  saveDrawingsForScope,
  type ChartDrawing,
} from "./quant/chartDrawings";
import {
  loadCloudBootstrap,
  loadCloudChartDrawings,
  loadCloudModelMemory,
  loadCloudTrainingRuns,
  flushAllToCloud,
  type CloudUserPreferences,
} from "./lib/syncClient";
import {
  loadLocalSyncBuffer,
  buildConsolidatedFlushPayloads,
  bufferPreferences,
  bufferAudioPreferences,
  bufferChartDrawings,
  bufferJournalEntries,
  bufferPaperTrades,
  bufferDeletedPaperTrades,
  bufferAiMemory,
  bufferDeletedAiMemory,
  bufferTrainingRun,
  bufferClearedTrainingRuns,
  markSyncCompleted,
  hasPendingSyncChanges,
  isServerDirty,
} from "./lib/localSyncBuffer";
import { SyncSaveButton } from "./components/SyncSaveButton";
import {
  fetchAuthSession,
  logoutSession,
  onApiUnauthorized,
  type AuthSessionState,
  type SessionUser,
} from "./lib/authApi";
import {
  fetchMlStatus,
  pushMlSamples,
  rollbackMl,
  triggerMlTrain,
  exportMlCheckpoint,
} from "./lib/mlApi";
import type { MlPipelinePanelInfo } from "./components/MlForecastPanel";
import { collectMlTrainingSamples } from "./quant/mlPipeline";
import { AuthGate } from "./components/AuthGate";
import { usePwaUpdate } from "./lib/usePwaUpdate";
import {
  OfflineIndicator,
  PwaHeaderUpdateButton,
  PwaMobileInstallBanner,
  PwaSidebarActions,
  PwaUpdateBanner,
} from "./components/PwaControls";
import { OverviewDecisionCockpit } from "./components/OverviewDecisionCockpit";
import { MobileBottomNav } from "./components/MobileBottomNav";
import { OverviewDeepDiveSection, type OverviewDeepTab } from "./components/OverviewDeepDiveSection";
import {
  cycleWatchlistSymbol,
  formatCachedAgeLabel,
  loadOfflineSnapshotCache,
  saveOfflineSnapshotCache,
  startSmoothViewTransition,
  syncAppBadge,
  triggerHaptic,
  useMobileNetworkProfile,
  usePullToRefresh,
  useScreenWakeLock,
} from "./lib/mobileExperience";
import {
  resolveArenaProfileForSymbol,
  synthesizeUnifiedBotConsensus,
} from "./quant/unifiedBotConsensus";
import {
  buildWatchlistRowFromSnapshot,
  scanWatchlistSymbols,
  type WatchlistRadarRow,
} from "./quant/watchlistRadar";
import {
  loadJournalEntries,
  runCausalSignalAudit,
  saveJournalEntries,
  upsertJournalEntriesFromSnapshot,
} from "./quant/signalAuditor";
import type {
  AlertCard,
  AnalysisSnapshot,
  AuditedSignalRow,
  DataMode,
  GoldMacroSnapshot,
  HistoricalTrainingProgress,
  HistoricalTrainingRunRecord,
  JournalEntry,
  NotificationSettings,
  OhlcBar,
  Timeframe,
  UserConfig,
  WorkspaceTab,
} from "./quant/types";
import { CandlestickChart } from "./components/CandlestickChart";
import {
  NotificationCenter,
  playAlertTone,
  type RadarNotificationItem,
} from "./components/NotificationCenter";
import { WeekendFooterBar } from "./components/WeekendFooterBar";
import {
  loadAudioAlertConfig,
  saveAudioAlertConfig,
  type AudioAlertConfig,
} from "./lib/audioAlerts";
import type { MirzaBotLiveSummary } from "./components/MirzaBotView";
import type { AdminSectionId } from "./components/AdminControlCenter";
import { fetchPublicSiteRuntimeConfig } from "./lib/adminApi";
import type { ManagedSiteModuleKey, PublicSiteRuntimeConfig } from "./lib/adminTypes";

// Lazy-loaded heavy workspace tabs & modals so Overview loads fast on mobile PWA
const SetupWizard = lazy(() =>
  import("./components/SetupWizard").then((m) => ({ default: m.SetupWizard }))
);
const BriefingPanel = lazy(() =>
  import("./components/BriefingPanel").then((m) => ({ default: m.BriefingPanel }))
);
const AdvancedResearchView = lazy(() =>
  import("./components/AdvancedResearchView").then((m) => ({ default: m.AdvancedResearchView }))
);
const MlForecastPanel = lazy(() =>
  import("./components/MlForecastPanel").then((m) => ({ default: m.MlForecastPanel }))
);
const GoldFundamentalPanel = lazy(() =>
  import("./components/GoldFundamentalPanel").then((m) => ({ default: m.GoldFundamentalPanel }))
);
const SmcPlaybookPanel = lazy(() =>
  import("./components/SmcPlaybookPanel").then((m) => ({ default: m.SmcPlaybookPanel }))
);
const LiquidityAndFeedPanel = lazy(() =>
  import("./components/LiquidityAndFeedPanel").then((m) => ({ default: m.LiquidityAndFeedPanel }))
);
const SignalAuditorPanel = lazy(() =>
  import("./components/SignalAuditorPanel").then((m) => ({ default: m.SignalAuditorPanel }))
);
const AlertSettingsModal = lazy(() =>
  import("./components/AlertSettingsModal").then((m) => ({ default: m.AlertSettingsModal }))
);
const AudioAlertModal = lazy(() =>
  import("./components/AudioAlertModal").then((m) => ({ default: m.AudioAlertModal }))
);
const HistoricalTrainingPanel = lazy(() =>
  import("./components/HistoricalTrainingPanel").then((m) => ({ default: m.HistoricalTrainingPanel }))
);
const TradingArenaView = lazy(() =>
  import("./components/TradingArenaView").then((m) => ({ default: m.TradingArenaView }))
);
const AatDashboardView = lazy(() =>
  import("./components/AatDashboardView").then((m) => ({ default: m.AatDashboardView }))
);
const FvgBotView = lazy(() =>
  import("./components/FvgBotView").then((m) => ({ default: m.FvgBotView }))
);
const MirzaBotView = lazy(() =>
  import("./components/MirzaBotView").then((m) => ({ default: m.MirzaBotView }))
);
const CrossBotAnalyticsPanel = lazy(() =>
  import("./components/CrossBotAnalyticsPanel").then((m) => ({ default: m.CrossBotAnalyticsPanel }))
);
const AdminControlCenter = lazy(() =>
  import("./components/AdminControlCenter").then((m) => ({ default: m.AdminControlCenter }))
);
const AdvancedTechDrawer = lazy(() =>
  import("./components/AdvancedTechDrawer").then((m) => ({ default: m.AdvancedTechDrawer }))
);
const MobileQuickMarketSheet = lazy(() =>
  import("./components/MobileQuickMarketSheet").then((m) => ({ default: m.MobileQuickMarketSheet }))
);
const MobileQuickTradeSheet = lazy(() =>
  import("./components/MobileQuickTradeSheet").then((m) => ({ default: m.MobileQuickTradeSheet }))
);
const MobileWorkspaceSheet = lazy(() =>
  import("./components/MobileWorkspaceSheet").then((m) => ({ default: m.MobileWorkspaceSheet }))
);
import { fetchAatStatus } from "./lib/aatApi";
import type { AatStatusPayload } from "./aat/types";
import {
  labelRegime,
  loadInitialUiMode,
  loadWelcomeDismissed,
  saveUiMode,
  saveWelcomeDismissed,
  type UiMode,
} from "./lib/uxLabels";
import { fetchArenaState } from "./lib/arenaApi";
import { fetchFvgServerState, saveFvgServerConfig, type FvgStateDto } from "./lib/fvgApi";
import type { ArenaChampionAdvisoryInfo } from "./components/ExecutiveDecisionBanner";
import type { ArenaPosition, ArenaStatePayload } from "./quant/arenaTypes";
import { ThemeSwitcherMenu } from "./components/ThemeSwitcherMenu";
import {
  applyThemeToDocument,
  loadStoredThemeState,
  resolveThemeTokens,
  saveStoredThemeState,
  type CustomThemePalette,
  type ThemeId,
} from "./lib/theme";

const STORAGE_KEY = "market_radar_config_v2";
const NOTIF_SETTINGS_KEY = "market_radar_notif_settings_v1";
const LANG_STORAGE_KEY = "market_radar_lang_v1";
const WORKSPACE_TAB_KEY = "market_radar_tab_v1";

const VALID_WORKSPACE_TABS: WorkspaceTab[] = ["overview", "aat", "fvg", "mirza", "arena", "ai_history", "smc_macro", "research", "admin"];

const DEFAULT_NOTIF_SETTINGS: NotificationSettings = {
  minTier: "TIER_1_AND_2",
  bearishReversalOverride: true,
  sessionFilter: "ALL_HOURS",
  cooldownMinutes: 30,
};

function loadInitialConfig(): UserConfig {
  const autostart =
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("autostart") === "1";

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<UserConfig>;
      const merged: UserConfig = {
        ...DEFAULT_USER_CONFIG,
        ...parsed,
        symbols:
          Array.isArray(parsed.symbols) && parsed.symbols.length > 0
            ? parsed.symbols
            : DEFAULT_USER_CONFIG.symbols,
      };
      if (autostart) merged.wizardCompleted = true;
      return merged;
    }
  } catch {
    // ignore corrupted localStorage
  }
  return {
    ...DEFAULT_USER_CONFIG,
    wizardCompleted: autostart,
  };
}

function loadNotifSettings(): NotificationSettings {
  try {
    const raw = window.localStorage.getItem(NOTIF_SETTINGS_KEY);
    if (raw) {
      return { ...DEFAULT_NOTIF_SETTINGS, ...(JSON.parse(raw) as Partial<NotificationSettings>) };
    }
  } catch {
    // ignore
  }
  return DEFAULT_NOTIF_SETTINGS;
}

function loadInitialLang(): "en" | "fa" {
  if (typeof window === "undefined") return "fa";
  try {
    const qsLang = new URLSearchParams(window.location.search).get("lang");
    if (qsLang === "fa" || qsLang === "en") return qsLang;
    const saved = window.localStorage.getItem(LANG_STORAGE_KEY);
    if (saved === "fa" || saved === "en") return saved;
  } catch {
    // ignore
  }
  return "fa";
}

function loadInitialWorkspaceTab(): WorkspaceTab {
  if (typeof window === "undefined") return "overview";
  try {
    const qsTab = new URLSearchParams(window.location.search).get("tab") as WorkspaceTab | null;
    if (qsTab && VALID_WORKSPACE_TABS.includes(qsTab)) return qsTab;
    const saved = window.localStorage.getItem(WORKSPACE_TAB_KEY) as WorkspaceTab | null;
    if (saved && VALID_WORKSPACE_TABS.includes(saved)) return saved;
  } catch {
    // ignore
  }
  return "overview";
}

function mergeJournalLists(localList: JournalEntry[], cloudList: JournalEntry[]): JournalEntry[] {
  const byId = new Map<string, JournalEntry>();
  for (const item of localList) {
    byId.set(item.id, item);
  }
  for (const item of cloudList) {
    const existing = byId.get(item.id);
    if (!existing || (existing.outcomeStatus === "PENDING" && item.outcomeStatus !== "PENDING")) {
      byId.set(item.id, item);
    }
  }
  return Array.from(byId.values())
    .sort((a, b) => b.signalTimeSec - a.signalTimeSec)
    .slice(0, 120);
}

function mergePaperTradeLists(localList: PaperTrade[], cloudList: PaperTrade[]): PaperTrade[] {
  const byId = new Map<string, PaperTrade>();
  for (const t of localList) {
    byId.set(t.id, t);
  }
  for (const t of cloudList) {
    const existing = byId.get(t.id);
    if (!existing || (existing.status === "OPEN" && t.status !== "OPEN")) {
      byId.set(t.id, t);
    }
  }
  return Array.from(byId.values())
    .sort((a, b) => b.openedBarTime - a.openedBarTime)
    .slice(0, 60);
}

export const App: React.FC = () => {
  const [config, setConfig] = useState<UserConfig>(() => loadInitialConfig());
  const [settingsInitialTab, setSettingsInitialTab] = useState<"settings" | "users">("settings");
  const [adminInitialSection, setAdminInitialSection] = useState<AdminSectionId>("overview");
  const [siteRuntime, setSiteRuntime] = useState<PublicSiteRuntimeConfig | null>(null);
  const [dismissedAnnouncementIds, setDismissedAnnouncementIds] = useState<string[]>(() => {
    try {
      const raw = window.localStorage.getItem("market_radar_dismissed_ann_v1");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed.filter((x): x is string => typeof x === "string");
      }
    } catch {
      // ignore
    }
    return [];
  });
  const seenAnnouncementIdsRef = useRef<Set<string>>(new Set());
  const [showSettings, setShowSettings] = useState<boolean>(() => {
    if (typeof window !== "undefined") {
      const qs = new URLSearchParams(window.location.search);
      if (qs.get("autostart") === "1") return false;
      if (qs.get("adminPanel") === "users") return false;
    }
    return !config.wizardCompleted;
  });
  const [showAlertSettings, setShowAlertSettings] = useState<boolean>(false);
  const [activeTab, setActiveTab] = useState<WorkspaceTab>(() => loadInitialWorkspaceTab());
  const [lang, setLang] = useState<"en" | "fa">(() => loadInitialLang());
  const [initialThemeState] = useState(() => loadStoredThemeState());
  const [themeId, setThemeId] = useState<ThemeId>(initialThemeState.themeId);
  const [customPalette, setCustomPalette] = useState<CustomThemePalette>(initialThemeState.customPalette);
  const [previewTheme, setPreviewTheme] = useState<{
    themeId: ThemeId;
    customPalette: CustomThemePalette;
  } | null>(null);

  const activeThemeId = previewTheme?.themeId ?? themeId;
  const activeCustomPalette = previewTheme?.customPalette ?? customPalette;

  useEffect(() => {
    applyThemeToDocument(resolveThemeTokens(activeThemeId, activeCustomPalette));
  }, [activeThemeId, activeCustomPalette]);

  const handleSelectTheme = useCallback(
    (nextId: ThemeId) => {
      setPreviewTheme(null);
      setThemeId(nextId);
      saveStoredThemeState(nextId, customPalette);
    },
    [customPalette]
  );

  const handlePreviewTheme = useCallback(
    (nextId: ThemeId, nextPalette: CustomThemePalette) => {
      setPreviewTheme({ themeId: nextId, customPalette: nextPalette });
    },
    []
  );

  const handleCommitTheme = useCallback(
    (nextId: ThemeId, nextPalette: CustomThemePalette) => {
      setPreviewTheme(null);
      setThemeId(nextId);
      setCustomPalette(nextPalette);
      saveStoredThemeState(nextId, nextPalette);
    },
    []
  );

  const handleRevertTheme = useCallback(() => {
    setPreviewTheme(null);
  }, []);

  const pwaUpdate = usePwaUpdate();
  const profileInfo = PROFILE_TIMEFRAMES[config.timeframeProfile] ?? PROFILE_TIMEFRAMES.swing;
  const [selectedSymbol, setSelectedSymbol] = useState<string>(config.symbols[0] ?? "XAUUSD");
  const [selectedTimeframe, setSelectedTimeframe] = useState<Timeframe>(profileInfo.defaultTf);
  const [dataMode, setDataMode] = useState<DataMode>(config.preferredMode);

  const [paused, setPaused] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [snapshot, setSnapshot] = useState<AnalysisSnapshot | null>(null);
  const [highlightedAlertId, setHighlightedAlertId] = useState<string | null>(null);
  const [highlightedAuditRow, setHighlightedAuditRow] = useState<AuditedSignalRow | null>(null);
  const [highlightedArenaTrade, setHighlightedArenaTrade] = useState<ArenaPosition | null>(null);
  const [arenaState, setArenaState] = useState<ArenaStatePayload | null>(null);
  const [fvgState, setFvgState] = useState<FvgStateDto | null>(null);
  const [mirzaSummary, setMirzaSummary] = useState<MirzaBotLiveSummary | null>(null);
  const seenArenaEventIdsRef = useRef<Set<string>>(new Set());
  const arenaEventsInitializedRef = useRef(false);
  const seenFvgEventIdsRef = useRef<Set<string>>(new Set());
  const fvgEventsInitializedRef = useRef(false);

  // Gold Macro & USD Blackout state
  const [macro, setMacro] = useState<GoldMacroSnapshot | null>(null);
  const [macroLoading, setMacroLoading] = useState(false);
  const [blackoutWindowMin, setBlackoutWindowMin] = useState(45);
  const [manualTestEventActive, setManualTestEventActive] = useState(false);

  // Signal Auditor Spread, Alert Journal & Cloud Chart Drawings Sync state
  const [auditorSpreadUsd, setAuditorSpreadUsd] = useState(0.35);
  const [journal, setJournal] = useState<JournalEntry[]>(() => loadJournalEntries());
  const [drawingsSyncNonce, setDrawingsSyncNonce] = useState(0);

  // Multi-Timeframe (4H / 1H / 15M) Sibling Bars Cache
  const [siblingBars, setSiblingBars] = useState<{
    symbol: string;
    bars4h: OhlcBar[] | null;
    bars1h: OhlcBar[] | null;
    bars15m: OhlcBar[] | null;
    source4h: DataMode | "missing";
    source1h: DataMode | "missing";
    source15m: DataMode | "missing";
  }>({
    symbol: selectedSymbol,
    bars4h: null,
    bars1h: null,
    bars15m: null,
    source4h: "missing",
    source1h: "missing",
    source15m: "missing",
  });
  const [mtfLoading, setMtfLoading] = useState(false);

  // Account-based Risk Calculator & Auto Paper Trade Tracker (localStorage + Firestore sync)
  const [riskSettings, setRiskSettings] = useState<RiskCalcSettings>(() => loadRiskCalcSettings());
  const [paperTrades, setPaperTrades] = useState<PaperTrade[]>(() => loadPaperTrades());

  // Multi-Symbol Watchlist Radar Scanner state
  const [watchlistRows, setWatchlistRows] = useState<Record<string, WatchlistRadarRow>>({});
  const [watchlistScanning, setWatchlistScanning] = useState(false);
  const [watchlistLastUtc, setWatchlistLastUtc] = useState<string | null>(null);
  const watchlistAbortRef = useRef<AbortController | null>(null);

  // Overview deep-dive tab state (10-second cockpit + chart above fold; details strictly on demand)
  const [overviewDeepTab, setOverviewDeepTab] = useState<OverviewDeepTab>("closed");
  const [showAltScenarios, setShowAltScenarios] = useState(false);

  // User-friendly UI mode (Simple by default + Advanced full tools + Slide-over Technical Drawer)
  const [uiMode, setUiMode] = useState<UiMode>(() => loadInitialUiMode());
  const [isTechDrawerOpen, setIsTechDrawerOpen] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [mobileMarketSheetOpen, setMobileMarketSheetOpen] = useState(false);
  const [mobileTradeSheetOpen, setMobileTradeSheetOpen] = useState(false);
  const [offlineCachedAtUtc, setOfflineCachedAtUtc] = useState<string | null>(null);
  const tickerSwipeRef = useRef<{ x: number; y: number } | null>(null);
  const wakeLock = useScreenWakeLock();
  const networkProfile = useMobileNetworkProfile();

  const selectTabSmoothly = useCallback((nextTab: WorkspaceTab) => {
    startSmoothViewTransition(() => {
      setActiveTab(nextTab);
    });
  }, []);
  const [welcomeDismissed, setWelcomeDismissed] = useState<boolean>(() => loadWelcomeDismissed());
  const [cachedAatStatus, setCachedAatStatus] = useState<AatStatusPayload | null>(null);
  const [aatDeskRequestNonce, setAatDeskRequestNonce] = useState(0);
  const [aatCalibrationRequestNonce, setAatCalibrationRequestNonce] = useState(0);

  useEffect(() => {
    if (!mobileNavOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMobileNavOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mobileNavOpen]);

  const handleChangeUiMode = useCallback((next: UiMode) => {
    setUiMode(next);
    saveUiMode(next);
  }, []);

  const handleDismissWelcome = useCallback(() => {
    setWelcomeDismissed(true);
    saveWelcomeDismissed();
  }, []);

  // Lazy load AAT status when user opens Technical Drawer so diagnostics stay live without polling noise
  useEffect(() => {
    if (!isTechDrawerOpen) return;
    let cancelled = false;
    void fetchAatStatus()
      .then((s) => {
        if (!cancelled) setCachedAatStatus(s);
      })
      .catch(() => {
        // leave previous cached value
      });
    return () => {
      cancelled = true;
    };
  }, [isTechDrawerOpen]);

  // Dual-Stage Auth (Passcode + Direct Google OAuth, Zero Firebase Auth), Model Memory & Training state
  const [authSession, setAuthSession] = useState<AuthSessionState | null>(null);
  const [authChecking, setAuthChecking] = useState(true);
  const [authBusy, setAuthBusy] = useState(false);
  const authReady = !authChecking;
  const authUser: SessionUser | null =
    authSession?.authenticated && authSession.user ? authSession.user : null;
  const isAuthenticated = Boolean(authSession?.authenticated && authUser);
  const isAdmin = Boolean(isAuthenticated && authSession?.role === "admin");

  // Load live site-wide runtime config (branding, maintenance mode, module visibility, announcements)
  const reloadSiteRuntimeConfig = useCallback(async () => {
    if (!isAuthenticated) return;
    const rt = await fetchPublicSiteRuntimeConfig();
    if (rt) setSiteRuntime(rt);
  }, [isAuthenticated]);

  useEffect(() => {
    if (!isAuthenticated) {
      setSiteRuntime(null);
      return;
    }
    void reloadSiteRuntimeConfig();
    const id = window.setInterval(() => void reloadSiteRuntimeConfig(), 60_000);
    return () => window.clearInterval(id);
  }, [isAuthenticated, reloadSiteRuntimeConfig]);

  const handleDismissAnnouncement = useCallback((id: string) => {
    setDismissedAnnouncementIds((prev) => {
      if (prev.includes(id)) return prev;
      const next = [...prev, id].slice(-60);
      try {
        window.localStorage.setItem("market_radar_dismissed_ann_v1", JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);
  const [cloudLoading, setCloudLoading] = useState(false);
  const [cloudError, setCloudError] = useState<string | null>(null);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState<boolean>(false);
  const [isSavingCloud, setIsSavingCloud] = useState<boolean>(false);
  const [saveCloudError, setSaveCloudError] = useState<string | null>(null);
  const [lastSyncedAtUtc, setLastSyncedAtUtc] = useState<string | null>(null);
  const [rlMemory, setRlMemory] = useState<PersistedRlMemory>(() =>
    loadRlMemory(selectedSymbol)
  );
  const [trainingRuns, setTrainingRuns] = useState<HistoricalTrainingRunRecord[]>(() =>
    loadLocalTrainingRuns(selectedSymbol)
  );

  // Durable ML/NN pipeline status & actions (authenticated server-backed Firestore/local store)
  const [mlPipeline, setMlPipeline] = useState<MlPipelinePanelInfo | null>(null);
  const mlLastPushedRef = useRef<string>("");

  const refreshMlPipelineStatus = async (
    sym: string,
    tf: string,
    messageOverride?: string | null
  ) => {
    const res = await fetchMlStatus(sym, tf);
    if (!res) {
      setMlPipeline((prev) =>
        prev
          ? { ...prev, busy: false, lastMessage: messageOverride ?? prev.lastMessage }
          : null
      );
      return;
    }
    setMlPipeline({
      status: res.model?.status ?? "none",
      modelVersion: res.model?.modelVersion ?? null,
      sampleCount: res.sampleCount ?? res.model?.sampleCount ?? 0,
      oosAccuracyPct: res.model?.oosAccuracyPct ?? 0,
      oosBrier: res.model?.oosBrier ?? 0.25,
      storageBackend: res.storageBackend ?? "unknown",
      busy: false,
      lastMessage: messageOverride ?? res.storageNotice ?? null,
    });
  };

  useEffect(() => {
    if (!isAuthenticated) {
      setMlPipeline(null);
      return;
    }
    let cancelled = false;
    void fetchMlStatus(selectedSymbol, selectedTimeframe).then((res) => {
      if (cancelled || !res) return;
      setMlPipeline({
        status: res.model?.status ?? "none",
        modelVersion: res.model?.modelVersion ?? null,
        sampleCount: res.sampleCount ?? res.model?.sampleCount ?? 0,
        oosAccuracyPct: res.model?.oosAccuracyPct ?? 0,
        oosBrier: res.model?.oosBrier ?? 0.25,
        storageBackend: res.storageBackend ?? "unknown",
        busy: false,
        lastMessage: res.storageNotice ?? null,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated, selectedSymbol, selectedTimeframe]);

  useEffect(() => {
    if (!isAuthenticated || !snapshot || snapshot.bars.length < 80) return;
    const lastBarTs = snapshot.bars[snapshot.bars.length - 1]?.closeTime ?? 0;
    const pushKey = `${snapshot.symbol}_${snapshot.timeframe}_${lastBarTs}`;
    if (mlLastPushedRef.current === pushKey) return;
    mlLastPushedRef.current = pushKey;

    const collected = collectMlTrainingSamples({
      bars: snapshot.bars,
      indicators: snapshot.indicators,
      structureEvents: snapshot.structureEvents,
      zones: snapshot.zones,
      symbol: snapshot.symbol,
      timeframe: snapshot.timeframe,
      horizonBars: 8,
      nowMs: Date.now(),
      maxRows: 200,
    });
    if (!collected.samples.length) return;
    void pushMlSamples(snapshot.symbol, snapshot.timeframe, 8, collected.samples).then((res) => {
      if (res?.ok && res.inserted > 0) {
        void refreshMlPipelineStatus(snapshot.symbol, snapshot.timeframe);
      }
    });
  }, [isAuthenticated, snapshot]);

  const handleMlRetrain = async () => {
    if (!isAuthenticated) return;
    setMlPipeline((prev) => ({
      status: prev?.status ?? "none",
      modelVersion: prev?.modelVersion ?? null,
      sampleCount: prev?.sampleCount ?? 0,
      oosAccuracyPct: prev?.oosAccuracyPct ?? 0,
      oosBrier: prev?.oosBrier ?? 0.25,
      storageBackend: prev?.storageBackend ?? "unknown",
      busy: true,
      lastMessage: lang === "fa" ? "در حال بازآموزی مدل..." : "Retraining ML model...",
    }));
    try {
      if (snapshot && snapshot.bars.length >= 80) {
        const collected = collectMlTrainingSamples({
          bars: snapshot.bars,
          indicators: snapshot.indicators,
          structureEvents: snapshot.structureEvents,
          zones: snapshot.zones,
          symbol: snapshot.symbol,
          timeframe: snapshot.timeframe,
          horizonBars: 8,
          nowMs: Date.now(),
          maxRows: 250,
        });
        if (collected.samples.length) {
          await pushMlSamples(snapshot.symbol, snapshot.timeframe, 8, collected.samples);
        }
      }
      const res = await triggerMlTrain(selectedSymbol, selectedTimeframe, { horizonBars: 8 });
      const msg = res.ok
        ? res.promoted
          ? `v${res.modelVersion ?? "?"} promoted (${res.oosAccuracyPct.toFixed(1)}% OOS)`
          : res.reason
        : res.error || "Retrain rejected.";
      await refreshMlPipelineStatus(selectedSymbol, selectedTimeframe, msg);
    } catch {
      await refreshMlPipelineStatus(selectedSymbol, selectedTimeframe, "Retrain request failed.");
    }
  };

  const handleMlRollback = async () => {
    if (!isAuthenticated) return;
    setMlPipeline((prev) => (prev ? { ...prev, busy: true } : prev));
    const res = await rollbackMl(selectedSymbol, selectedTimeframe, "newest");
    const msg = res.ok
      ? `Rolled back to v${res.modelVersion ?? "?"}`
      : res.error || "Rollback failed.";
    await refreshMlPipelineStatus(selectedSymbol, selectedTimeframe, msg);
  };

  const handleMlExport = async () => {
    if (!isAuthenticated) return;
    const cp = await exportMlCheckpoint(selectedSymbol, selectedTimeframe);
    if (!cp) {
      setMlPipeline((prev) =>
        prev ? { ...prev, lastMessage: "No persisted checkpoint to export." } : prev
      );
      return;
    }
    const blob = new Blob([JSON.stringify(cp, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `ml-checkpoint-${selectedSymbol}-${selectedTimeframe}-v${cp.modelVersion}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setMlPipeline((prev) =>
      prev ? { ...prev, lastMessage: `Exported v${cp.modelVersion} JSON.` } : prev
    );
  };
  const [trainingProgress, setTrainingProgress] = useState<HistoricalTrainingProgress>(() =>
    createIdleTrainingProgress()
  );
  const trainAbortRef = useRef<AbortController | null>(null);
  const autoTrainedSymbolsRef = useRef<Set<string>>(new Set());
  const lastCloudSavedSigRef = useRef<string>("");
  const lastPrefsSavedSigRef = useRef<string>("");
  const lastAudioSavedSigRef = useRef<string>("");
  const prefsHydratedRef = useRef<boolean>(false);
  const syncedJournalSigsRef = useRef<Map<string, string>>(new Map());
  const syncedPaperSigsRef = useRef<Map<string, string>>(new Map());

  // Notification & Smart Filter state
  const [notificationsEnabled, setNotificationsEnabled] = useState(true);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [audioConfig, setAudioConfig] = useState<AudioAlertConfig>(() => loadAudioAlertConfig());
  const [showAudioCustomizer, setShowAudioCustomizer] = useState(false);
  const [notifSettings, setNotifSettings] = useState<NotificationSettings>(() =>
    loadNotifSettings()
  );
  const [permissionState, setPermissionState] = useState<string>(() =>
    typeof window !== "undefined" && "Notification" in window
      ? Notification.permission
      : "in-app only"
  );
  const [notifications, setNotifications] = useState<RadarNotificationItem[]>([]);
  const zoneCooldownRef = useRef<Map<string, number>>(new Map());

  const dispatchNotification = useCallback(
    (item: Omit<RadarNotificationItem, "id" | "timestampUtc">, zoneCooldownKey?: string) => {
      if (zoneCooldownKey) {
        const now = Date.now();
        const prevTs = zoneCooldownRef.current.get(zoneCooldownKey) ?? 0;
        if (now - prevTs < notifSettings.cooldownMinutes * 60_000) {
          return;
        }
        zoneCooldownRef.current.set(zoneCooldownKey, now);
      }

      const full: RadarNotificationItem = {
        ...item,
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        timestampUtc: new Date().toISOString(),
      };
      setNotifications((prev) => [full, ...prev].slice(0, 12));

      if (soundEnabled) {
        playAlertTone(item.kind, audioConfig);
      }
      if (
        notificationsEnabled &&
        typeof window !== "undefined" &&
        "Notification" in window &&
        Notification.permission === "granted"
      ) {
        try {
          new Notification(item.title, { body: item.body });
        } catch {
          // ignore desktop notification errors in restricted iframes
        }
      }
    },
    [notificationsEnabled, soundEnabled, audioConfig, notifSettings.cooldownMinutes]
  );

  // Push unseen admin announcements into the in-app NotificationCenter
  useEffect(() => {
    if (!siteRuntime?.announcements?.length) return;
    const allowInApp = siteRuntime.notifications?.globalInAppEnabled ?? true;
    if (!allowInApp) return;
    for (const ann of siteRuntime.announcements) {
      if (seenAnnouncementIdsRef.current.has(ann.id)) continue;
      seenAnnouncementIdsRef.current.add(ann.id);
      if (!ann.pushToNotificationCenter) continue;
      const kind: RadarNotificationItem["kind"] =
        ann.severity === "critical"
          ? "BEARISH_WARNING"
          : ann.severity === "success"
          ? "BULLISH_WATCH"
          : "MACRO_ALERT";
      const title = lang === "fa" ? ann.titleFa || ann.titleEn : ann.titleEn || ann.titleFa;
      const body = lang === "fa" ? ann.bodyFa || ann.bodyEn : ann.bodyEn || ann.bodyFa;
      const item: RadarNotificationItem = {
        id: `ann-${ann.id}`,
        title,
        body,
        kind,
        timestampUtc: ann.createdAtUtc,
      };
      setNotifications((prev) => {
        if (prev.some((x) => x.id === item.id)) return prev;
        return [item, ...prev].slice(0, 12);
      });
      if (ann.playSound && soundEnabled) {
        playAlertTone(kind, audioConfig);
      }
    }
  }, [siteRuntime, lang, soundEnabled, audioConfig]);

  // Sync Arena events into the Notification Center (skips historical events on first load)
  const ingestArenaState = useCallback(
    (nextState: ArenaStatePayload) => {
      setArenaState(nextState);
      const events = nextState.recentEvents ?? [];
      if (!arenaEventsInitializedRef.current) {
        arenaEventsInitializedRef.current = true;
        for (const ev of events) seenArenaEventIdsRef.current.add(ev.id);
        return;
      }
      const unseen = events.filter((ev) => !seenArenaEventIdsRef.current.has(ev.id));
      for (const ev of unseen.slice(0, 4).reverse()) {
        seenArenaEventIdsRef.current.add(ev.id);
        const kind: RadarNotificationItem["kind"] =
          ev.severity === "BEARISH"
            ? "BEARISH_WARNING"
            : ev.severity === "BULLISH"
              ? "BULLISH_WATCH"
              : "MACRO_ALERT";
        dispatchNotification({
          kind,
          title: lang === "fa" ? ev.titleFa : ev.titleEn,
          body: lang === "fa" ? ev.bodyFa : ev.bodyEn,
        });
      }
    },
    [dispatchNotification, lang]
  );

  // Sync FVG 24/7 server trigger & TP/SL events into Notification Center + audio chime
  const ingestFvgState = useCallback(
    (nextState: FvgStateDto) => {
      setFvgState(nextState);
      const events = nextState.recentEvents ?? [];
      if (!fvgEventsInitializedRef.current) {
        fvgEventsInitializedRef.current = true;
        for (const ev of events) seenFvgEventIdsRef.current.add(ev.id);
        return;
      }
      const unseen = events.filter((ev) => !seenFvgEventIdsRef.current.has(ev.id));
      for (const ev of unseen.slice(0, 4).reverse()) {
        seenFvgEventIdsRef.current.add(ev.id);
        const kind: RadarNotificationItem["kind"] =
          ev.severity === "BEARISH"
            ? "BEARISH_WARNING"
            : ev.severity === "BULLISH"
              ? "BULLISH_WATCH"
              : "MACRO_ALERT";
        dispatchNotification({
          kind,
          title: lang === "fa" ? ev.titleFa : ev.titleEn,
          body: lang === "fa" ? ev.bodyFa : ev.bodyEn,
        });
      }
    },
    [dispatchNotification, lang]
  );

  const handlePauseFvgAutoFromGuard = useCallback(() => {
    void saveFvgServerConfig({ config: { autoPaperTrade: false }, flushNow: true })
      .then((st) => {
        ingestFvgState(st);
      })
      .catch(() => {
        // silent fallback if offline
      });
  }, [ingestFvgState]);

  // Gentle 60s background poll for matching Arena profile, FVG 24/7 bot & AAT desk so Overview consensus is always live
  const activeArenaProfile = useMemo(
    () => resolveArenaProfileForSymbol(selectedSymbol),
    [selectedSymbol]
  );

  useEffect(() => {
    if (!isAuthenticated) return;
    let active = true;
    const poll = () => {
      fetchArenaState(activeArenaProfile)
        .then((st) => {
          if (active) ingestArenaState(st);
        })
        .catch(() => {
          // ignore silent background poll failure
        });
      fetchFvgServerState()
        .then((st) => {
          if (active) ingestFvgState(st);
        })
        .catch(() => {
          // ignore silent background poll failure
        });
      fetchAatStatus()
        .then((st) => {
          if (active) setCachedAatStatus(st);
        })
        .catch(() => {
          // ignore silent background poll failure
        });
    };
    poll();
    const timer = window.setInterval(poll, 60_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [isAuthenticated, activeArenaProfile, ingestArenaState, ingestFvgState]);

  const handleInspectArenaTradeOnChart = useCallback((trade: ArenaPosition) => {
    setHighlightedAlertId(null);
    setHighlightedAuditRow(null);
    setHighlightedArenaTrade(trade);
    setSelectedSymbol(trade.symbol);
    setActiveTab("overview");
  }, []);

  const arenaChampionPosition = useMemo<ArenaPosition | null>(() => {
    if (!arenaState) return null;
    const champ =
      arenaState.agents.find((a) => a.id === arenaState.championId) ?? arenaState.agents[0];
    if (!champ) return null;
    return champ.openPositions.find((p) => p.symbol === selectedSymbol) ?? null;
  }, [arenaState, selectedSymbol]);

  // Persist config, language, active tab & notification settings locally
  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
    } catch {
      // ignore quota/private mode errors
    }
  }, [config]);

  useEffect(() => {
    try {
      window.localStorage.setItem(NOTIF_SETTINGS_KEY, JSON.stringify(notifSettings));
    } catch {
      // ignore
    }
  }, [notifSettings]);

  useEffect(() => {
    saveAudioAlertConfig(audioConfig);
  }, [audioConfig]);

  useEffect(() => {
    try {
      window.localStorage.setItem(LANG_STORAGE_KEY, lang);
    } catch {
      // ignore
    }
    if (typeof document !== "undefined") {
      document.documentElement.lang = lang;
      document.documentElement.dir = lang === "fa" ? "rtl" : "ltr";
    }
  }, [lang]);

  useEffect(() => {
    try {
      window.localStorage.setItem(WORKSPACE_TAB_KEY, activeTab);
    } catch {
      // ignore
    }
  }, [activeTab]);

  // Keep symbol/timeframe synced when user updates settings
  useEffect(() => {
    if (!config.symbols.includes(selectedSymbol)) {
      setSelectedSymbol(config.symbols[0] ?? "XAUUSD");
    }
    const allowedTfs = PROFILE_TIMEFRAMES[config.timeframeProfile].timeframes;
    if (!allowedTfs.includes(selectedTimeframe)) {
      setSelectedTimeframe(PROFILE_TIMEFRAMES[config.timeframeProfile].defaultTf);
    }
  }, [config.symbols, config.timeframeProfile, selectedSymbol, selectedTimeframe]);

  const loadMacro = useCallback(async () => {
    setMacroLoading(true);
    try {
      const nextMacro = await fetchGoldMacroSnapshot();
      setMacro(nextMacro);
    } finally {
      setMacroLoading(false);
    }
  }, []);

  const htfContextRef = useRef<ReturnType<typeof computeMtfAlignment>["htfMlContext"]>(null);
  const macroBiasRef = useRef<number | null>(null);

  useEffect(() => {
    macroBiasRef.current = macro?.biasScore ?? null;
  }, [macro]);

  const loadSiblingMtfBars = useCallback(async () => {
    setMtfLoading(true);
    try {
      const [res4h, res1h, res15m] = await Promise.all([
        fetchSiblingTimeframeBars({
          symbol: selectedSymbol,
          timeframe: "4h",
          primaryVenue: config.primaryVenue,
          mode: dataMode,
          limit: 140,
        }),
        fetchSiblingTimeframeBars({
          symbol: selectedSymbol,
          timeframe: "1h",
          primaryVenue: config.primaryVenue,
          mode: dataMode,
          limit: 140,
        }),
        fetchSiblingTimeframeBars({
          symbol: selectedSymbol,
          timeframe: "15m",
          primaryVenue: config.primaryVenue,
          mode: dataMode,
          limit: 140,
        }),
      ]);
      setSiblingBars({
        symbol: selectedSymbol,
        bars4h: res4h.bars,
        bars1h: res1h.bars,
        bars15m: res15m.bars,
        source4h: res4h.dataSource,
        source1h: res1h.dataSource,
        source15m: res15m.dataSource,
      });
    } finally {
      setMtfLoading(false);
    }
  }, [selectedSymbol, config.primaryVenue, dataMode]);

  const selectedSymbolRef = useRef<string>(selectedSymbol);
  const scanReqIdRef = useRef<number>(0);
  useEffect(() => {
    selectedSymbolRef.current = selectedSymbol;
  }, [selectedSymbol]);

  const runScan = useCallback(async () => {
    const reqId = ++scanReqIdRef.current;
    const targetSymbol = selectedSymbol;
    setScanning(true);
    try {
      const next = await fetchAndAnalyzeSymbol({
        symbol: targetSymbol,
        timeframe: selectedTimeframe,
        primaryVenue: config.primaryVenue,
        mode: dataMode,
        htfContext: htfContextRef.current,
        macroBiasScore: macroBiasRef.current,
        macro: macroRef.current,
      });
      if (reqId !== scanReqIdRef.current || selectedSymbolRef.current !== targetSymbol) {
        return;
      }
      setSnapshot(next);
      setOfflineCachedAtUtc(null);
      saveOfflineSnapshotCache(next);
      setRlMemory(loadRlMemory(targetSymbol));
      setHighlightedAlertId(null);
      setHighlightedAuditRow(null);
    } catch {
      // Offline or transient network error: surface last locally cached real snapshot if available
      if (reqId === scanReqIdRef.current && selectedSymbolRef.current === targetSymbol) {
        const cached = loadOfflineSnapshotCache(targetSymbol, selectedTimeframe);
        if (cached) {
          setSnapshot(cached.snapshot);
          setOfflineCachedAtUtc(cached.savedAtUtc);
        }
      }
    } finally {
      if (reqId === scanReqIdRef.current) {
        setScanning(false);
      }
    }
  }, [selectedSymbol, selectedTimeframe, config.primaryVenue, dataMode]);

  // Instant offline/weak-signal hydration on symbol or timeframe switch before live scan finishes
  useEffect(() => {
    const cached = loadOfflineSnapshotCache(selectedSymbol, selectedTimeframe);
    if (cached) {
      setSnapshot((prev) => {
        if (prev && prev.symbol === selectedSymbol && prev.timeframe === selectedTimeframe) {
          return prev;
        }
        setOfflineCachedAtUtc(cached.savedAtUtc);
        return cached.snapshot;
      });
    }
  }, [selectedSymbol, selectedTimeframe]);

  // Sync PWA App Badge with unread app updates and active open paper trades
  useEffect(() => {
    const openPaperCount = paperTrades.filter((t) => t.status === "OPEN").length;
    const badgeTotal = (pwaUpdate.updateAvailable ? 1 : 0) + openPaperCount;
    void syncAppBadge(badgeTotal);
  }, [pwaUpdate.updateAvailable, paperTrades]);

  // Refresh Dual-Stage Auth Session from HttpOnly cookie
  const refreshAuthSession = useCallback(async () => {
    try {
      const next = await fetchAuthSession();
      setAuthSession(next);
      if (!next.authenticated) {
        prefsHydratedRef.current = false;
        syncedJournalSigsRef.current.clear();
        syncedPaperSigsRef.current.clear();
        lastAudioSavedSigRef.current = "";
        lastCloudSavedSigRef.current = "";
      }
    } catch {
      setAuthSession(null);
      prefsHydratedRef.current = false;
    } finally {
      setAuthChecking(false);
    }
  }, []);

  useEffect(() => {
    void refreshAuthSession();
    const unsub = onApiUnauthorized(() => {
      void refreshAuthSession();
    });
    return unsub;
  }, [refreshAuthSession]);

  // Load local memory & runs immediately on symbol switch
  useEffect(() => {
    setRlMemory(loadRlMemory(selectedSymbol));
    setTrainingRuns(loadLocalTrainingRuns(selectedSymbol));
    setCloudError(null);
  }, [selectedSymbol]);

  // Build normalized CloudUserPreferences snapshot for comparison & saving
  const currentCloudPrefs: CloudUserPreferences = useMemo(
    () => ({
      lang,
      watchlistPreset: config.watchlistPreset,
      symbols: config.symbols,
      primaryVenue: config.primaryVenue,
      timeframeProfile: config.timeframeProfile,
      scanIntervalSec: config.scanIntervalSec,
      preferredMode: dataMode,
      wizardCompleted: config.wizardCompleted,
      auditorSpreadUsd,
      blackoutWindowMin,
      activeWorkspaceTab: activeTab,
      notifSettings,
    }),
    [
      lang,
      config.watchlistPreset,
      config.symbols,
      config.primaryVenue,
      config.timeframeProfile,
      config.scanIntervalSec,
      config.wizardCompleted,
      dataMode,
      auditorSpreadUsd,
      blackoutWindowMin,
      activeTab,
      notifSettings,
    ]
  );

  // Listen for sync state changes (both local buffer and server-side background learning)
  useEffect(() => {
    const handleStateChange = (e: Event) => {
      const custom = e as CustomEvent<{ hasUnsavedChanges: boolean; lastSyncedAtUtc: string | null }>;
      if (custom.detail) {
        setHasUnsavedChanges(custom.detail.hasUnsavedChanges);
        if (custom.detail.lastSyncedAtUtc) {
          setLastSyncedAtUtc(custom.detail.lastSyncedAtUtc);
        }
      }
    };
    window.addEventListener("mr:sync-state-change", handleStateChange);
    return () => window.removeEventListener("mr:sync-state-change", handleStateChange);
  }, []);

  // Hydrate local buffer state when authenticated user changes
  useEffect(() => {
    if (!authUser) {
      setHasUnsavedChanges(false);
      setLastSyncedAtUtc(null);
      return;
    }
    const buf = loadLocalSyncBuffer(authUser.userId);
    setHasUnsavedChanges(buf.hasUnsavedChanges || isServerDirty());
    setLastSyncedAtUtc(buf.lastSyncedAtUtc);
  }, [authUser]);

  // Consolidated Cloud Save handler for manual "Save Data" button & 30m auto-sync
  const handleSaveAllToCloud = useCallback(
    async (_opts?: { reason?: string }) => {
      if (!authUser || isSavingCloud) return;
      setIsSavingCloud(true);
      setSaveCloudError(null);
      try {
        const buf = loadLocalSyncBuffer(authUser.userId);
        const [payload] = buildConsolidatedFlushPayloads(buf, false);
        const res = await flushAllToCloud(payload);
        markSyncCompleted(authUser.userId, res.flushedAtUtc);
        setHasUnsavedChanges(false);
        setLastSyncedAtUtc(res.flushedAtUtc);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setSaveCloudError(msg);
      } finally {
        setIsSavingCloud(false);
      }
    },
    [authUser, isSavingCloud]
  );

  // Single 30-minute auto-sync timer (flushes only if there are pending unsaved changes)
  useEffect(() => {
    if (!authReady || !authUser) return;
    const AUTO_SYNC_MS = 30 * 60_000;
    const interval = window.setInterval(() => {
      if (hasPendingSyncChanges(authUser.userId)) {
        void handleSaveAllToCloud({ reason: "auto_30m" });
      }
    }, AUTO_SYNC_MS);
    return () => window.clearInterval(interval);
  }, [authReady, authUser, handleSaveAllToCloud]);

  // Exit Confirmation Warning + Save on Exit
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      const userAct = (
        typeof navigator !== "undefined"
          ? (navigator as Navigator & { userActivation?: { hasBeenActive?: boolean } }).userActivation
          : undefined
      );
      const hasGesture = !userAct || Boolean(userAct.hasBeenActive);
      if (authUser && hasGesture && hasPendingSyncChanges(authUser.userId)) {
        e.preventDefault();
        e.returnValue = "";
        return "";
      }
    };

    const onPageHide = () => {
      if (authUser && hasPendingSyncChanges(authUser.userId)) {
        const buf = loadLocalSyncBuffer(authUser.userId);
        const chunks = buildConsolidatedFlushPayloads(buf, true, 52_000);
        for (const chunk of chunks) {
          void flushAllToCloud(chunk, { useBeacon: true, keepalive: true }).catch(() => {});
        }
      }
    };

    window.addEventListener("beforeunload", onBeforeUnload);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [authUser]);

  // Hydrate Cloud UserPreferences, Audio Chimes, Paper Trades & Alert Journal once authenticated
  useEffect(() => {
    if (!authReady || !authUser) return;
    let cancelled = false;

    void (async () => {
      try {
        const boot = await loadCloudBootstrap();
        if (cancelled) return;

        if (boot.preferences) {
          lastPrefsSavedSigRef.current = JSON.stringify(boot.preferences);
          setLang(boot.preferences.lang);
          setActiveTab(boot.preferences.activeWorkspaceTab);
          setAuditorSpreadUsd(boot.preferences.auditorSpreadUsd);
          setBlackoutWindowMin(boot.preferences.blackoutWindowMin);
          setDataMode(boot.preferences.preferredMode);
          setNotifSettings(boot.preferences.notifSettings);
          setConfig((prev) => ({
            ...prev,
            watchlistPreset: boot.preferences!.watchlistPreset,
            symbols: boot.preferences!.symbols,
            primaryVenue: boot.preferences!.primaryVenue,
            timeframeProfile: boot.preferences!.timeframeProfile,
            scanIntervalSec: boot.preferences!.scanIntervalSec,
            preferredMode: boot.preferences!.preferredMode,
            wizardCompleted: prev.wizardCompleted || boot.preferences!.wizardCompleted,
          }));
          if (boot.preferences.wizardCompleted) {
            setShowSettings(false);
          }
        } else {
          lastPrefsSavedSigRef.current = JSON.stringify(currentCloudPrefs);
        }

        if (boot.audioPreferences) {
          lastAudioSavedSigRef.current = JSON.stringify(boot.audioPreferences);
          setAudioConfig(boot.audioPreferences);
          saveAudioAlertConfig(boot.audioPreferences);
        } else {
          lastAudioSavedSigRef.current = JSON.stringify(audioConfig);
        }

        prefsHydratedRef.current = true;

        if (boot.journalEntries.length > 0) {
          for (const e of boot.journalEntries) {
            const safeId = e.id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 128);
            syncedJournalSigsRef.current.set(
              safeId,
              `${e.outcomeStatus}:${e.netR ?? "n"}:${e.mfeR ?? "n"}:${e.maeR ?? "n"}`
            );
          }
          setJournal((prev) => {
            const merged = mergeJournalLists(prev, boot.journalEntries);
            saveJournalEntries(merged);
            return merged;
          });
        }

        if (boot.paperTrades.length > 0) {
          for (const p of boot.paperTrades) {
            const safeId = p.id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 128);
            syncedPaperSigsRef.current.set(
              safeId,
              p.status === "OPEN"
                ? `OPEN:${Math.round(p.unrealizedR * 4) / 4}`
                : `${p.status}:${p.realizedR ?? "n"}:${p.realizedUsd ?? "n"}:${p.closedAtUtc ?? "n"}`
            );
          }
          setPaperTrades((prev) => {
            const merged = mergePaperTradeLists(prev, boot.paperTrades);
            savePaperTrades(merged);
            return merged;
          });
        }
      } catch {
        prefsHydratedRef.current = true;
      }
    })();

    return () => {
      cancelled = true;
    };
    // Intentionally run once per authenticated Google session
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authReady, authUser?.userId]);

  // Buffer UserPreferences whenever settings/lang/tab change (zero eager Firestore network writes)
  useEffect(() => {
    if (!authReady || !authUser || !prefsHydratedRef.current) return;
    const sig = JSON.stringify(currentCloudPrefs);
    if (sig === lastPrefsSavedSigRef.current) return;
    bufferPreferences(authUser.userId, currentCloudPrefs);
    setHasUnsavedChanges(true);
  }, [authReady, authUser, currentCloudPrefs]);

  // Buffer Custom Audio Alert Chime Preferences (zero eager Firestore network writes)
  useEffect(() => {
    if (!authReady || !authUser || !prefsHydratedRef.current) return;
    const sig = JSON.stringify(audioConfig);
    if (sig === lastAudioSavedSigRef.current) return;
    bufferAudioPreferences(authUser.userId, audioConfig);
    setHasUnsavedChanges(true);
  }, [authReady, authUser, audioConfig]);

  // Hydrate Cloud Chart Drawings for active symbol + timeframe
  useEffect(() => {
    if (!authReady || !authUser) return;
    let cancelled = false;

    void (async () => {
      try {
        const cloudDrawings = await loadCloudChartDrawings(selectedSymbol, selectedTimeframe);
        if (cancelled) return;
        const localDrawings = loadDrawingsForScope(selectedSymbol, selectedTimeframe);
        if (cloudDrawings && (cloudDrawings.length > 0 || localDrawings.length === 0)) {
          saveDrawingsForScope(selectedSymbol, selectedTimeframe, cloudDrawings);
          setDrawingsSyncNonce((n) => n + 1);
        } else if (localDrawings.length > 0) {
          bufferChartDrawings(authUser.userId, selectedSymbol, selectedTimeframe, localDrawings);
          setHasUnsavedChanges(true);
        }
      } catch {
        // non-blocking background drawings hydrate
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [authReady, authUser, selectedSymbol, selectedTimeframe]);

  // Buffer committed manual chart drawings (never on drag, zero eager Firestore network writes)
  const handleDrawingsCommitted = useCallback(
    (sym: string, tf: string, drawings: ChartDrawing[]) => {
      if (!authUser) return;
      bufferChartDrawings(authUser.userId, sym, tf, drawings);
      setHasUnsavedChanges(true);
    },
    [authUser]
  );

  // Buffer newly added or resolved Alert Journal entries (zero eager Firestore network writes)
  useEffect(() => {
    if (!authReady || !authUser || !prefsHydratedRef.current || journal.length === 0) return;
    const unbuffered = journal.filter((e) => {
      const safeId = e.id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 128);
      const sig = `${e.outcomeStatus}:${e.netR ?? "n"}:${e.mfeR ?? "n"}:${e.maeR ?? "n"}`;
      return syncedJournalSigsRef.current.get(safeId) !== sig;
    });
    if (unbuffered.length > 0) {
      bufferJournalEntries(authUser.userId, unbuffered);
      setHasUnsavedChanges(true);
    }
  }, [authReady, authUser, journal]);

  // Buffer auto-tracked paper trades (zero eager Firestore network writes)
  useEffect(() => {
    if (!authReady || !authUser || !prefsHydratedRef.current || paperTrades.length === 0) return;
    const unbuffered = paperTrades.filter((t) => {
      const safeId = t.id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 128);
      const sig =
        t.status === "OPEN"
          ? `OPEN:${Math.round(t.unrealizedR * 4) / 4}`
          : `${t.status}:${t.realizedR ?? "n"}:${t.realizedUsd ?? "n"}:${t.closedAtUtc ?? "n"}`;
      return syncedPaperSigsRef.current.get(safeId) !== sig;
    });
    if (unbuffered.length > 0) {
      bufferPaperTrades(authUser.userId, unbuffered);
      setHasUnsavedChanges(true);
    }
  }, [authReady, authUser, paperTrades]);

  const syncCloudMemoryForSymbol = useCallback(
    async (sym: string) => {
      setCloudLoading(true);
      setCloudError(null);
      try {
        const [cloudMem, cloudRuns] = await Promise.all([
          loadCloudModelMemory(sym),
          loadCloudTrainingRuns(sym),
        ]);
        const localMem = loadRlMemory(sym);
        if (
          cloudMem &&
          (cloudMem.episodesLearned >= localMem.episodesLearned ||
            (cloudMem.deepTrainingCompleted && !localMem.deepTrainingCompleted) ||
            (cloudMem.multiYearMl && !localMem.multiYearMl))
        ) {
          const hydrated = hydrateRlMemory(sym, cloudMem);
          setRlMemory(hydrated);
          lastCloudSavedSigRef.current = `${sym}:${hydrated.episodesLearned}:${hydrated.scansCount}:${hydrated.totalBarsTrained}:${hydrated.multiYearMl?.trainedAtUtc ?? ""}`;
          void runScan();
        } else if (localMem.episodesLearned > 0 || localMem.multiYearMl) {
          if (authUser) {
            bufferAiMemory(authUser.userId, sym, localMem);
            setHasUnsavedChanges(true);
          }
          lastCloudSavedSigRef.current = `${sym}:${localMem.episodesLearned}:${localMem.scansCount}:${localMem.totalBarsTrained}:${localMem.multiYearMl?.trainedAtUtc ?? ""}`;
        }

        if (cloudRuns.length > 0) {
          setTrainingRuns(cloudRuns);
          saveLocalTrainingRuns(sym, cloudRuns);
        }
      } catch {
        setCloudError(
          lang === "fa"
            ? "همگام‌سازی حافظه با سرور با خطا مواجه شد. حافظه محلی همچنان فعال است."
            : "Could not sync saved AI model memory with server. Local memory remains active."
        );
      } finally {
        setCloudLoading(false);
      }
    },
    [authUser, lang, runScan]
  );

  // Hydrate persisted cloud model memory & runs when authenticated
  useEffect(() => {
    if (!authReady || !authUser) return;
    void syncCloudMemoryForSymbol(selectedSymbol);
  }, [authReady, authUser, selectedSymbol, syncCloudMemoryForSymbol]);

  // Buffer incremental model updates after live scans (zero eager Firestore network writes)
  useEffect(() => {
    if (!authReady || !authUser || trainingProgress.running || cloudLoading) return;
    if (rlMemory.episodesLearned <= 0 && !rlMemory.multiYearMl) return;
    const sig = `${selectedSymbol}:${rlMemory.episodesLearned}:${rlMemory.scansCount}:${rlMemory.totalBarsTrained}:${rlMemory.multiYearMl?.trainedAtUtc ?? ""}`;
    if (sig === lastCloudSavedSigRef.current) return;
    bufferAiMemory(authUser.userId, selectedSymbol, rlMemory);
    lastCloudSavedSigRef.current = sig;
    setHasUnsavedChanges(true);
  }, [authReady, authUser, selectedSymbol, rlMemory, trainingProgress.running, cloudLoading]);

  const handleSignOut = useCallback(async () => {
    setAuthBusy(true);
    try {
      await logoutSession();
      await refreshAuthSession();
    } finally {
      setAuthBusy(false);
    }
  }, [refreshAuthSession]);

  const handleStartHistoricalTraining = useCallback(async () => {
    if (trainAbortRef.current) {
      trainAbortRef.current.abort();
    }
    const controller = new AbortController();
    trainAbortRef.current = controller;
    setCloudError(null);
    autoTrainedSymbolsRef.current.add(selectedSymbol);

    try {
      const { memory: trainedMem, runDraft } = await runMultiYearHistoricalCurriculum({
        symbol: selectedSymbol,
        mode: dataMode,
        spreadUsd: auditorSpreadUsd,
        baseMemory: loadRlMemory(selectedSymbol),
        signal: controller.signal,
        onProgress: (p) => setTrainingProgress(p),
      });

      const hydrated = hydrateRlMemory(selectedSymbol, trainedMem);
      setRlMemory(hydrated);

      let savedRun: HistoricalTrainingRunRecord = {
        ...runDraft,
        id: `local_${selectedSymbol}_${Date.now()}`,
        createdAtUtc: new Date().toISOString(),
        persistedToCloud: false,
      };

      if (authUser) {
        bufferAiMemory(authUser.userId, selectedSymbol, hydrated);
        bufferTrainingRun(authUser.userId, savedRun);
        lastCloudSavedSigRef.current = `${selectedSymbol}:${hydrated.episodesLearned}:${hydrated.scansCount}:${hydrated.totalBarsTrained}:${hydrated.multiYearMl?.trainedAtUtc ?? ""}`;
        setHasUnsavedChanges(true);
      }

      const targetSymbol = selectedSymbol;
      if (selectedSymbolRef.current === targetSymbol) {
        setTrainingRuns((prev) => {
          const nextRuns = [savedRun, ...prev].slice(0, 25);
          saveLocalTrainingRuns(targetSymbol, nextRuns);
          return nextRuns;
        });
      } else {
        const existingRuns = loadLocalTrainingRuns(targetSymbol);
        saveLocalTrainingRuns(targetSymbol, [savedRun, ...existingRuns].slice(0, 25));
      }

      setTrainingProgress(createIdleTrainingProgress());
      if (selectedSymbolRef.current === targetSymbol) {
        await runScan();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Historical training failed.";
      const wasAborted = controller.signal.aborted || msg.includes("cancelled");
      setTrainingProgress({
        ...createIdleTrainingProgress(),
        error: wasAborted
          ? null
          : lang === "fa"
            ? "خطا در دریافت یا پردازش تاریخچه چندساله. لطفاً دوباره تلاش کنید."
            : msg,
      });
    } finally {
      if (trainAbortRef.current === controller) {
        trainAbortRef.current = null;
      }
    }
  }, [selectedSymbol, dataMode, auditorSpreadUsd, authUser, lang, runScan]);

  const handleCancelHistoricalTraining = useCallback(() => {
    trainAbortRef.current?.abort();
    setTrainingProgress(createIdleTrainingProgress());
  }, []);

  const handleResetSavedMemory = useCallback(async () => {
    autoTrainedSymbolsRef.current.add(selectedSymbol);
    const empty = resetRlMemory(selectedSymbol);
    clearLocalTrainingRuns(selectedSymbol);
    setRlMemory(empty);
    setTrainingRuns([]);
    lastCloudSavedSigRef.current = "";

    if (authUser) {
      bufferDeletedAiMemory(authUser.userId, selectedSymbol);
      bufferClearedTrainingRuns(authUser.userId, selectedSymbol);
      setHasUnsavedChanges(true);
    }
    void runScan();
  }, [selectedSymbol, authUser, lang, runScan]);

  // Automatic initial multi-year historical learning when symbol lacks deep training or multi-year ML weights
  useEffect(() => {
    if (!authReady || cloudLoading || !snapshot || trainingProgress.running) return;
    if (rlMemory.deepTrainingCompleted && rlMemory.multiYearMl) return;
    if (autoTrainedSymbolsRef.current.has(selectedSymbol)) return;

    autoTrainedSymbolsRef.current.add(selectedSymbol);
    const id = window.setTimeout(() => {
      void handleStartHistoricalTraining();
    }, 350);
    return () => window.clearTimeout(id);
  }, [
    authReady,
    cloudLoading,
    snapshot,
    trainingProgress.running,
    rlMemory.deepTrainingCompleted,
    rlMemory.multiYearMl,
    selectedSymbol,
    handleStartHistoricalTraining,
  ]);

  useEffect(() => {
    if (!isAuthenticated) return;
    void runScan();
  }, [isAuthenticated, runScan]);

  useEffect(() => {
    if (!isAuthenticated) return;
    void loadMacro();
  }, [isAuthenticated, loadMacro]);

  useEffect(() => {
    if (!isAuthenticated) return;
    void loadSiblingMtfBars();
  }, [isAuthenticated, loadSiblingMtfBars]);

  // Persist risk settings & paper trades locally
  useEffect(() => {
    saveRiskCalcSettings(riskSettings);
  }, [riskSettings]);

  useEffect(() => {
    savePaperTrades(paperTrades);
  }, [paperTrades]);

  const macroRef = useRef<GoldMacroSnapshot | null>(null);
  const snapshotRef = useRef<AnalysisSnapshot | null>(null);
  useEffect(() => {
    macroRef.current = macro;
  }, [macro]);
  useEffect(() => {
    snapshotRef.current = snapshot;
  }, [snapshot]);

  const watchlistSymbolsKey = config.symbols.slice(0, 6).join(",");
  const runWatchlistScan = useCallback(async () => {
    if (watchlistAbortRef.current) {
      watchlistAbortRef.current.abort();
    }
    const controller = new AbortController();
    watchlistAbortRef.current = controller;
    setWatchlistScanning(true);
    try {
      const syms = watchlistSymbolsKey.split(",").filter(Boolean);
      await scanWatchlistSymbols({
        symbols: syms,
        timeframe: selectedTimeframe,
        primaryVenue: config.primaryVenue,
        mode: dataMode,
        macro: macroRef.current,
        blackoutWindowMinutes: blackoutWindowMin,
        manualUsdEventOffsetMinutes: manualTestEventActive ? 15 : null,
        activeSnapshot: snapshotRef.current,
        signal: controller.signal,
        onRow: (row) => {
          setWatchlistRows((prev) => ({ ...prev, [row.symbol]: row }));
        },
      });
      if (!controller.signal.aborted) {
        setWatchlistLastUtc(new Date().toISOString());
      }
    } finally {
      if (watchlistAbortRef.current === controller) {
        watchlistAbortRef.current = null;
        setWatchlistScanning(false);
      }
    }
  }, [watchlistSymbolsKey, selectedTimeframe, config.primaryVenue, dataMode, blackoutWindowMin, manualTestEventActive]);

  useEffect(() => {
    if (!isAuthenticated) return;
    void runWatchlistScan();
    return () => {
      watchlistAbortRef.current?.abort();
    };
  }, [isAuthenticated, runWatchlistScan]);

  const handleFullMobileRefresh = useCallback(async () => {
    await Promise.allSettled([
      runScan(),
      loadMacro(),
      loadSiblingMtfBars(),
      runWatchlistScan(),
    ]);
  }, [runScan, loadMacro, loadSiblingMtfBars, runWatchlistScan]);

  const pullToRefresh = usePullToRefresh(
    handleFullMobileRefresh,
    !isAuthenticated ||
      mobileNavOpen ||
      mobileMarketSheetOpen ||
      mobileTradeSheetOpen ||
      showSettings ||
      isTechDrawerOpen
  );

  // Keep the active symbol's radar card instantly aligned with the main snapshot
  useEffect(() => {
    if (!snapshot) return;
    const row = buildWatchlistRowFromSnapshot({
      snapshot,
      macro,
      blackoutWindowMinutes: blackoutWindowMin,
      manualUsdEventOffsetMinutes: manualTestEventActive ? 15 : null,
    });
    setWatchlistRows((prev) => ({ ...prev, [row.symbol]: row }));
    setWatchlistLastUtc(row.updatedAtUtc);
  }, [snapshot, macro, blackoutWindowMin, manualTestEventActive]);

  useEffect(() => {
    if (!isAuthenticated || paused) return;
    const baseMs = Math.max(60_000, config.scanIntervalSec * 1000);
    // Automatically back off polling when mobile Data Saver / 2G connection is active
    const ms = networkProfile.isConstrained ? baseMs * 2 : baseMs;
    const id = window.setInterval(() => {
      // Skip background network polling when tab/PWA is hidden to save mobile battery & data
      if (typeof document !== "undefined" && document.hidden) return;
      void runScan();
      void loadMacro();
      void loadSiblingMtfBars();
      if (!networkProfile.isConstrained) {
        void runWatchlistScan();
      }
    }, ms);
    return () => window.clearInterval(id);
  }, [
    isAuthenticated,
    paused,
    config.scanIntervalSec,
    networkProfile.isConstrained,
    runScan,
    loadMacro,
    loadSiblingMtfBars,
    runWatchlistScan,
  ]);

  // Compute 4H / 1H / 15M Multi-Timeframe Alignment dynamically
  const mtfAlignment = useMemo(() => {
    const matchSym = siblingBars.symbol === selectedSymbol;
    const b4h = matchSym ? siblingBars.bars4h : null;
    const b1h =
      snapshot?.timeframe === "1h" && snapshot.symbol === selectedSymbol
        ? snapshot.bars
        : matchSym
          ? siblingBars.bars1h
          : null;
    const b15m =
      snapshot?.timeframe === "15m" && snapshot.symbol === selectedSymbol
        ? snapshot.bars
        : matchSym
          ? siblingBars.bars15m
          : null;
    const b4hUse =
      snapshot?.timeframe === "4h" && snapshot.symbol === selectedSymbol
        ? snapshot.bars
        : b4h;

    if (!b4hUse && !b1h && !b15m) return null;
    return computeMtfAlignment({
      bars4h: b4hUse,
      bars1h: b1h,
      bars15m: b15m,
      source4h: snapshot?.timeframe === "4h" && snapshot.symbol === selectedSymbol ? snapshot.dataSource : matchSym ? siblingBars.source4h : "missing",
      source1h: snapshot?.timeframe === "1h" && snapshot.symbol === selectedSymbol ? snapshot.dataSource : matchSym ? siblingBars.source1h : "missing",
      source15m: snapshot?.timeframe === "15m" && snapshot.symbol === selectedSymbol ? snapshot.dataSource : matchSym ? siblingBars.source15m : "missing",
    });
  }, [siblingBars, selectedSymbol, snapshot]);

  useEffect(() => {
    htfContextRef.current = mtfAlignment?.htfMlContext ?? null;
  }, [mtfAlignment]);

  // Compute Unified 4-Pillar Confluence Verdict dynamically
  const confluence = useMemo(() => {
    if (!snapshot) return null;
    return computeUnifiedConfluence({
      snapshot,
      macro,
      blackoutWindowMinutes: blackoutWindowMin,
      manualUsdEventOffsetMinutes: manualTestEventActive ? 15 : null,
      mtfAlignment,
    });
  }, [snapshot, macro, blackoutWindowMin, manualTestEventActive, mtfAlignment]);

  // Compute Executive Verdict + Multi-Asset Quantitative Engine + Paper Trade Summary
  const executiveVerdict = useMemo(() => {
    if (!snapshot) return null;
    return synthesizeExecutiveVerdict({ snapshot, confluence, macro });
  }, [snapshot, confluence, macro]);

  const arenaChampionAdvisory = useMemo<ArenaChampionAdvisoryInfo | null>(() => {
    if (!arenaState) return null;
    const champ =
      arenaState.agents.find((a) => a.id === arenaState.championId) ?? arenaState.agents[0];
    if (!champ) return null;
    const posOnSym = champ.openPositions.find((p) => p.symbol === selectedSymbol) ?? null;
    const verdictAction = executiveVerdict?.action ?? null;
    let agreesWithVerdict: boolean | null = null;
    if (posOnSym && (verdictAction === "BUY" || verdictAction === "SELL")) {
      agreesWithVerdict =
        (posOnSym.side === "LONG" && verdictAction === "BUY") ||
        (posOnSym.side === "SHORT" && verdictAction === "SELL");
    }
    return {
      agentName: champ.genome.name,
      agentNameFa: champ.genome.nameFa,
      generation: arenaState.generation,
      returnPct: champ.returnPct,
      symbol: selectedSymbol,
      activePosition: posOnSym,
      lastAction:
        champ.lastInspection?.lastSymbol === selectedSymbol
          ? champ.lastInspection.lastAction
          : null,
      ruinRiskPct: champ.lastInspection?.ruinRiskPct ?? null,
      agreesWithVerdict,
    };
  }, [arenaState, selectedSymbol, executiveVerdict]);

  const resolvedMultiAssetQuant = useMemo(() => {
    if (!snapshot?.multiAssetQuant) return null;
    if (
      classifyAssetClass(snapshot.symbol) === "GOLD" &&
      macro?.kalmanSeries &&
      snapshot.multiAssetQuant.gold?.dataSource !== "live_macro_series"
    ) {
      const gold = computeGoldKalmanFairValue(snapshot.bars, macro);
      const compositeScore = Math.round(Math.max(-100, Math.min(100, gold.signalScore * 100)));
      return {
        ...snapshot.multiAssetQuant,
        compositeBias:
          compositeScore >= 18
            ? ("BULLISH" as const)
            : compositeScore <= -18
              ? ("BEARISH" as const)
              : ("NEUTRAL" as const),
        compositeScore,
        gold,
      };
    }
    return snapshot.multiAssetQuant;
  }, [snapshot, macro]);

  const paperSummary = useMemo(() => summarizePaperTrades(paperTrades), [paperTrades]);

  // Auto-track decisive BUY/SELL verdict & mark-to-market open paper trades
  useEffect(() => {
    if (!snapshot || !executiveVerdict || snapshot.bars.length === 0) return;
    const lastBar = snapshot.bars[snapshot.bars.length - 1];
    setPaperTrades((prev) => {
      let next = markToMarketPaperTrades({
        trades: prev,
        symbol: snapshot.symbol,
        bars: snapshot.bars,
      });
      if (
        riskSettings.autoTrackEnabled &&
        executiveVerdict.action !== "HOLD" &&
        executiveVerdict.numericLevels
      ) {
        const effRiskPct =
          riskSettings.riskPctOverride ??
          (executiveVerdict.recommendedRiskPct > 0 ? executiveVerdict.recommendedRiskPct : 0.5);
        const riskOutput = calculatePositionRisk({
          symbol: snapshot.symbol,
          accountBalanceUsd: riskSettings.accountBalanceUsd,
          riskPct: effRiskPct,
          entryPrice: executiveVerdict.numericLevels.entryAnchor,
          stopLossPrice: executiveVerdict.numericLevels.invalidationLevel,
          target1_5R: executiveVerdict.numericLevels.target1_5R,
          target2R: executiveVerdict.numericLevels.target2R,
        });
        const tracked = autoTrackPaperTrade({
          trades: next,
          symbol: snapshot.symbol,
          timeframe: snapshot.timeframe,
          barTime: lastBar.time,
          direction: executiveVerdict.action,
          strength: executiveVerdict.strength,
          entryPrice: executiveVerdict.numericLevels.entryAnchor,
          stopLossPrice: executiveVerdict.numericLevels.invalidationLevel,
          target1_5R: executiveVerdict.numericLevels.target1_5R,
          target2R: executiveVerdict.numericLevels.target2R,
          riskOutput,
        });
        next = tracked.trades;
      }
      return next;
    });
  }, [snapshot, executiveVerdict, riskSettings.autoTrackEnabled, riskSettings.accountBalanceUsd, riskSettings.riskPctOverride]);

  const handleClosePaperTrade = useCallback((tradeId: string) => {
    setPaperTrades((prev) => closePaperTradeManually(prev, tradeId));
  }, []);

  const handleClearClosedTrades = useCallback(() => {
    setPaperTrades((prev) => {
      const closedIds = prev.filter((t) => t.status !== "OPEN").map((t) => t.id);
      if (authUser && closedIds.length > 0) {
        for (const id of closedIds) {
          syncedPaperSigsRef.current.delete(id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 128));
        }
        bufferDeletedPaperTrades(authUser.userId, closedIds);
        setHasUnsavedChanges(true);
      }
      return prev.filter((t) => t.status === "OPEN");
    });
  }, [authUser]);

  // Compute Causal Historical Signal Audit dynamically
  const signalAudit = useMemo(() => {
    if (!snapshot) return null;
    return runCausalSignalAudit(snapshot, auditorSpreadUsd);
  }, [snapshot, auditorSpreadUsd]);

  // Sync Persistent Alert Journal whenever snapshot / audit / confluence updates
  useEffect(() => {
    if (!snapshot || !signalAudit || !confluence) return;
    setJournal((prev) => {
      const updated = upsertJournalEntriesFromSnapshot(prev, snapshot, signalAudit, confluence);
      saveJournalEntries(updated);
      return updated;
    });
  }, [snapshot, signalAudit, confluence]);

  // Smart Notification Dispatcher (respects minTier, sessionFilter, bearishReversalOverride, per-zone cooldown)
  useEffect(() => {
    if (!notificationsEnabled || !snapshot || !confluence) return;
    const sessionOk =
      notifSettings.sessionFilter === "ALL_HOURS" ||
      snapshot.smcPlaybook.session.priority !== "NOT_RECOMMENDED";

    const bear = snapshot.mlForecast.bearishReversal;
    const bearTriggered =
      notifSettings.bearishReversalOverride &&
      (bear.riskLevel === "HIGH_WARNING" || snapshot.mlForecast.signal === "BEARISH_REVERSAL_ALERT");

    if (bearTriggered) {
      const bearKey = `bear-${snapshot.symbol}-${snapshot.timeframe}-${bear.riskLevel}`;
      dispatchNotification(
        {
          kind: "BEARISH_WARNING",
          title: `Bearish Reversal Warning: ${snapshot.symbol} (${snapshot.timeframe.toUpperCase()})`,
          body: `Bearish risk ${bear.scorePct}/100 (ML bearish ${snapshot.mlForecast.bearishProbPct}%). ${bear.triggers[0] ?? ""}`,
        },
        bearKey
      );
      return;
    }

    if (!sessionOk) return;
    const tierAllowed =
      confluence.tier === "TIER_1_HIGH" ||
      (notifSettings.minTier === "TIER_1_AND_2" && confluence.tier === "TIER_2_MODERATE");

    if (tierAllowed && confluence.direction !== "NEUTRAL") {
      const zoneKey = `${snapshot.symbol}-${snapshot.timeframe}-${confluence.direction}-${confluence.zoneLow.toFixed(1)}`;
      dispatchNotification(
        {
          kind: confluence.direction === "BEARISH" ? "BEARISH_WARNING" : "BULLISH_WATCH",
          title: `${confluence.tier}: ${snapshot.symbol} ${confluence.direction}`,
          body: `Zone $${confluence.zoneLow.toFixed(2)}–$${confluence.zoneHigh.toFixed(2)} · Inval $${confluence.invalidationLevel.toFixed(2)} · Score ${confluence.score}/100`,
        },
        zoneKey
      );
    }
  }, [notificationsEnabled, snapshot, confluence, notifSettings, dispatchNotification]);

  const highlightedAlert: AlertCard | null = useMemo(() => {
    if (!snapshot || !highlightedAlertId) return null;
    return snapshot.alerts.find((a) => a.id === highlightedAlertId) ?? null;
  }, [snapshot, highlightedAlertId]);

  const handleCompleteWizard = (nextConfig: UserConfig) => {
    setConfig(nextConfig);
    setShowSettings(false);
  };

  const handleSkipWizard = () => {
    if (!config.wizardCompleted) {
      setConfig((prev) => ({ ...prev, wizardCompleted: true }));
    }
    setShowSettings(false);
  };

  const handleToggleDataMode = () => {
    const nextMode: DataMode = dataMode === "live" ? "demo" : "live";
    setDataMode(nextMode);
    setConfig((prev) => ({ ...prev, preferredMode: nextMode }));
  };

  const handleToggleNotifications = async () => {
    const next = !notificationsEnabled;
    setNotificationsEnabled(next);
    if (next && typeof window !== "undefined" && "Notification" in window) {
      if (Notification.permission === "default") {
        try {
          const perm = await Notification.requestPermission();
          setPermissionState(perm);
        } catch {
          setPermissionState("in-app only");
        }
      } else {
        setPermissionState(Notification.permission);
      }
    }
  };

  const handleTestNotification = () => {
    const isBear = snapshot?.mlForecast.bearishReversal.riskLevel !== "LOW";
    dispatchNotification({
      kind: isBear ? "BEARISH_WARNING" : "BULLISH_WATCH",
      title: isBear
        ? `Test Bearish Alert: ${selectedSymbol} (${selectedTimeframe.toUpperCase()})`
        : `Test Entry Watch: ${selectedSymbol} (${selectedTimeframe.toUpperCase()})`,
      body:
        lang === "fa"
          ? `سیستم هشدار صوتی و نوتیفیکیشن طلا فعال است. آخرین کندل بسته: $${snapshot?.bars[snapshot.bars.length - 1]?.close.toFixed(2) ?? "—"}`
          : `Read-only desktop & sound notifications are active. Latest closed bar: $${snapshot?.bars[snapshot.bars.length - 1]?.close.toFixed(2) ?? "—"}`,
    });
  };

  const latestBar = snapshot?.bars[snapshot.bars.length - 1] ?? null;
  const prevBar =
    snapshot && snapshot.bars.length > 1 ? snapshot.bars[snapshot.bars.length - 2] : null;
  const pctChange =
    latestBar && prevBar && prevBar.close > 0
      ? ((latestBar.close - prevBar.close) / prevBar.close) * 100
      : 0;
  const symbolLabel = SYMBOL_LABELS[selectedSymbol] ?? "Read-Only Market Symbol";
  const isFa = lang === "fa";

  const isAdvanced = uiMode === "advanced";
  const isToolsTabActive =
    activeTab === "ai_history" || activeTab === "smc_macro" || activeTab === "research";
  const regimeInfo = labelRegime(snapshot?.regime.current, lang);

  const isModuleVisible = useCallback(
    (key: ManagedSiteModuleKey): boolean => {
      if (!siteRuntime) return true;
      const level = siteRuntime.modules[key] ?? "enabled";
      if (level === "disabled") return false;
      if (level === "admin_only") return isAdmin;
      return true;
    },
    [siteRuntime, isAdmin]
  );

  // Enforce access guard if current tab becomes restricted or non-admin tries to open "admin"
  useEffect(() => {
    if (!isAuthenticated) return;
    if (activeTab === "admin") {
      if (!isAdmin) setActiveTab("overview");
      return;
    }
    const modKey = activeTab as ManagedSiteModuleKey;
    if (!isModuleVisible(modKey)) {
      const fallbackOrder: ManagedSiteModuleKey[] = [
        "overview",
        "arena",
        "aat",
        "fvg",
        "mirza",
        "smc_macro",
        "ai_history",
        "research",
      ];
      const firstAllowed = fallbackOrder.find((k) => isModuleVisible(k));
      if (firstAllowed && firstAllowed !== modKey) {
        setActiveTab(firstAllowed as WorkspaceTab);
      }
    }
  }, [activeTab, isAuthenticated, isAdmin, isModuleVisible]);

  const firstVisibleToolsTab: WorkspaceTab | null = isModuleVisible("smc_macro")
    ? "smc_macro"
    : isModuleVisible("ai_history")
    ? "ai_history"
    : isModuleVisible("research")
    ? "research"
    : null;

  const allTopNavItems: Array<{
    key: "overview" | "aat" | "fvg" | "mirza" | "arena" | "tools";
    testId: string;
    active: boolean;
    visible: boolean;
    labelFa: string;
    labelEn: string;
    descFa: string;
    descEn: string;
    icon: React.ReactNode;
    onClick: () => void;
  }> = [
    {
      key: "overview",
      testId: "tab-overview",
      active: activeTab === "overview",
      visible: isModuleVisible("overview"),
      labelFa: "نمای کلی",
      labelEn: "Overview",
      descFa: "قیمت، نمودار و تصمیم",
      descEn: "Price, chart & verdict",
      icon: <LayoutDashboard className="h-4 w-4 shrink-0" />,
      onClick: () => {
        setActiveTab("overview");
        setMobileNavOpen(false);
      },
    },
    {
      key: "aat",
      testId: "tab-aat",
      active: activeTab === "aat",
      visible: isModuleVisible("aat"),
      labelFa: "ربات مجازی",
      labelEn: "AAT Bot",
      descFa: "معامله‌گر خودکار اسپات",
      descEn: "Autonomous paper spot",
      icon: <Bot className="h-4 w-4 shrink-0" />,
      onClick: () => {
        setActiveTab("aat");
        setMobileNavOpen(false);
      },
    },
    {
      key: "fvg",
      testId: "tab-fvg",
      active: activeTab === "fvg",
      visible: isModuleVisible("fvg"),
      labelFa: "ربات FVG",
      labelEn: "FVG Bot",
      descFa: "ورود، حد ضرر و تارگت FVG",
      descEn: "Pure FVG entry, SL & TP",
      icon: <Crosshair className="h-4 w-4 shrink-0" />,
      onClick: () => {
        setActiveTab("fvg");
        setMobileNavOpen(false);
      },
    },
    {
      key: "mirza",
      testId: "tab-mirza",
      active: activeTab === "mirza",
      visible: isModuleVisible("mirza"),
      labelFa: "ربات میرزا",
      labelEn: "Mirza Bot",
      descFa: "اوردربلاک ۱ ساعته، CHoCH و IDM",
      descEn: "1H OB, CHoCH, IDM & Half-SL",
      icon: <Layers className="h-4 w-4 shrink-0" />,
      onClick: () => {
        setActiveTab("mirza");
        setMobileNavOpen(false);
      },
    },
    {
      key: "arena",
      testId: "tab-arena",
      active: activeTab === "arena",
      visible: isModuleVisible("arena"),
      labelFa: "آرنا",
      labelEn: "Arena",
      descFa: "رقابت ۸ بات در طلا، کریپتو و فارکس",
      descEn: "8-bot Gold, Crypto & Forex arena",
      icon: <Trophy className="h-4 w-4 shrink-0" />,
      onClick: () => {
        setActiveTab("arena");
        setMobileNavOpen(false);
      },
    },
    {
      key: "tools",
      testId: "tab-tools",
      active: isToolsTabActive,
      visible: firstVisibleToolsTab !== null,
      labelFa: "تحلیل و ابزارها",
      labelEn: "Tools",
      descFa: "ساختار، آموزش و گزارش",
      descEn: "SMC, AI & signal audit",
      icon: <Wrench className="h-4 w-4 shrink-0" />,
      onClick: () => {
        if (!isToolsTabActive && firstVisibleToolsTab) setActiveTab(firstVisibleToolsTab);
        setMobileNavOpen(false);
      },
    },
  ];

  const topNavItems = allTopNavItems.filter((item) => item.visible);

  const activeNavItem =
    activeTab === "admin"
      ? {
          labelFa: "مرکز مدیریت کل سایت",
          labelEn: "Admin Control Center",
        }
      : topNavItems.find((i) => i.active) ?? topNavItems[0] ?? allTopNavItems[0];

  if (authChecking || !isAuthenticated) {
    return (
      <>
        {pwaUpdate.updateAvailable && !pwaUpdate.bannerDismissed && (
          <div className="fixed top-3 inset-x-3 z-50 mx-auto max-w-2xl">
            <PwaUpdateBanner update={pwaUpdate} lang={lang} compact />
          </div>
        )}
        <AuthGate
          session={authSession}
          loading={authChecking}
          lang={lang}
          onToggleLang={() => setLang((prev) => (prev === "fa" ? "en" : "fa"))}
          onRefreshSession={refreshAuthSession}
          themeId={activeThemeId}
          customPalette={activeCustomPalette}
          onSelectTheme={handleSelectTheme}
        />
        <OfflineIndicator lang={lang} />
      </>
    );
  }

  // Maintenance Mode Gate for non-admin members (or everyone if bypass is disabled)
  if (siteRuntime?.maintenance.enabled && (!isAdmin || !siteRuntime.maintenance.allowAdminsBypass)) {
    return (
      <div
        dir={isFa ? "rtl" : "ltr"}
        className="min-h-screen bg-rm-canvas text-rm-ink flex items-center justify-center p-6"
      >
        <div className="max-w-lg w-full bg-rm-surface border border-rm-border rounded-xl p-6 space-y-4 text-center">
          <div className="w-12 h-12 rounded-xl bg-rm-amber/15 border border-rm-amber/40 text-rm-amber flex items-center justify-center mx-auto">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <h1 className="text-lg font-bold text-rm-ink">
            {isFa
              ? siteRuntime.maintenance.titleFa || "سایت در حال بروزرسانی است"
              : siteRuntime.maintenance.titleEn || "System Maintenance"}
          </h1>
          <p className="text-sm text-rm-body leading-relaxed">
            {isFa
              ? siteRuntime.maintenance.messageFa ||
                "در حال انجام بروزرسانی و بهینه‌سازی سیستم هستیم. لطفاً دقایقی دیگر مجدداً تلاش کنید."
              : siteRuntime.maintenance.messageEn ||
                "We are performing scheduled maintenance. Please check back shortly."}
          </p>
          <div className="flex items-center justify-center gap-2 pt-2">
            <button
              type="button"
              onClick={() => void reloadSiteRuntimeConfig()}
              className="inline-flex items-center gap-1.5 h-9 px-4 rounded-lg bg-rm-accent text-rm-accent-contrast text-xs font-semibold"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              {isFa ? "بررسی مجدد" : "Check Again"}
            </button>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="inline-flex items-center gap-1.5 h-9 px-4 rounded-lg border border-rm-border bg-rm-elevated text-xs font-medium text-rm-body hover:text-rm-ink"
            >
              <LogOut className="w-3.5 h-3.5" />
              {isFa ? "خروج" : "Sign Out"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const renderSidebarContent = () => (
    <>
      <div className="space-y-5">
        {/* Custom Radar Market Brand Lockup */}
        <div className="flex items-center justify-between px-4 pt-5 pb-4 border-b border-rm-border">
          <button
            type="button"
            onClick={() => {
              setActiveTab("overview");
              setMobileNavOpen(false);
            }}
            className="text-start focus:outline-none"
          >
            <RadarBrandMark lang={lang} size="md" showSubtitle />
          </button>
          <button
            type="button"
            onClick={() => setMobileNavOpen(false)}
            className="lg:hidden rounded-md p-1.5 text-rm-muted hover:bg-rm-elevated hover:text-rm-ink"
            aria-label={isFa ? "بستن منو" : "Close menu"}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Main Vertical Nav Items */}
        <nav
          className="px-2.5 space-y-1"
          aria-label={isFa ? "بخش‌های اصلی" : "Main sections"}
        >
          {topNavItems.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={item.onClick}
              data-testid={item.testId}
              aria-current={item.active ? "page" : undefined}
              className={`w-full flex items-center gap-3 rounded-md px-3 py-2.5 text-start transition-colors border-s-2 ${
                item.active
                  ? "border-rm-accent bg-rm-elevated text-rm-ink"
                  : "border-transparent text-rm-muted hover:bg-rm-elevated/60 hover:text-rm-ink"
              }`}
            >
              <span className={item.active ? "text-rm-accent" : "text-rm-subtle"}>
                {item.icon}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[13px] font-medium whitespace-nowrap truncate">
                  {isFa ? item.labelFa : item.labelEn}
                </span>
                <span className="block text-[10.5px] text-rm-subtle whitespace-nowrap truncate">
                  {isFa ? item.descFa : item.descEn}
                </span>
              </span>
            </button>
          ))}
        </nav>
      </div>

      {/* Bottom Compact Utilities */}
      <div className="border-t border-rm-border p-3 space-y-2.5 bg-rm-header/70">
        {/* Simple vs Advanced Segmented Control */}
        <div
          className="grid grid-cols-2 gap-1 rounded-md border border-rm-border bg-rm-canvas p-0.5"
          role="group"
          aria-label={isFa ? "حالت نمایش" : "Display mode"}
        >
          <button
            type="button"
            onClick={() => handleChangeUiMode("simple")}
            data-testid="ui-mode-simple-btn"
            className={`rounded-sm px-2 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
              uiMode === "simple"
                ? "bg-rm-accent text-rm-accent-contrast"
                : "text-rm-muted hover:text-rm-ink"
            }`}
          >
            {isFa ? "ساده" : "Simple"}
          </button>
          <button
            type="button"
            onClick={() => handleChangeUiMode("advanced")}
            data-testid="ui-mode-advanced-btn"
            className={`rounded-sm px-2 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
              uiMode === "advanced"
                ? "bg-rm-accent text-rm-accent-contrast"
                : "text-rm-muted hover:text-rm-ink"
            }`}
          >
            {isFa ? "پیشرفته" : "Advanced"}
          </button>
        </div>

        {/* Direct Full-Site Admin Control Center Trigger (Admins Only) */}
        {isAdmin && (
          <button
            type="button"
            onClick={() => {
              setAdminInitialSection("overview");
              setActiveTab("admin");
              setMobileNavOpen(false);
            }}
            data-testid="open-admin-panel-btn"
            className={`w-full inline-flex items-center justify-between rounded-md border px-3 py-2 text-xs font-medium whitespace-nowrap transition-colors ${
              activeTab === "admin"
                ? "border-rm-accent bg-rm-accent text-rm-accent-contrast"
                : "border-rm-border bg-rm-elevated text-rm-ink hover:border-rm-accent/60 hover:text-rm-accent-hover"
            }`}
          >
            <span className="inline-flex items-center gap-2">
              <ShieldCheck
                className={`h-3.5 w-3.5 ${
                  activeTab === "admin" ? "text-rm-accent-contrast" : "text-rm-jade"
                }`}
              />
              <span>{isFa ? "پنل مدیریت کل سایت" : "Full Admin Center"}</span>
            </span>
          </button>
        )}

        {/* Slide-over Technical Details Drawer Trigger */}
        <button
          type="button"
          onClick={() => {
            setIsTechDrawerOpen(true);
            setMobileNavOpen(false);
          }}
          data-testid="open-tech-drawer-btn"
          className="w-full inline-flex items-center justify-between rounded-md border border-rm-border bg-rm-elevated px-3 py-2 text-xs font-medium text-rm-ink hover:border-rm-accent/60 hover:text-rm-accent-hover whitespace-nowrap transition-colors"
        >
          <span className="inline-flex items-center gap-2">
            <SlidersHorizontal className="h-3.5 w-3.5 text-rm-accent" />
            <span>{isFa ? "جزئیات فنی" : "Tech Details"}</span>
          </span>
          <span className="text-[10px] text-rm-subtle font-mono">···</span>
        </button>

        {/* Web App (PWA) Update, Cache Reset & Install Controls */}
        <PwaSidebarActions
          update={pwaUpdate}
          lang={lang}
          onActionDone={() => setMobileNavOpen(false)}
        />

        {/* Compact Row: Language, Theme Switcher, Settings, Lock */}
        <div className="flex items-center justify-between gap-1.5">
          <button
            type="button"
            onClick={() => setLang((l) => (l === "en" ? "fa" : "en"))}
            data-testid="lang-toggle-btn"
            title={isFa ? "تغییر زبان به انگلیسی" : "Switch language to Persian"}
            className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-md border border-rm-border bg-rm-surface px-2.5 py-1.5 text-xs text-rm-body hover:border-rm-accent/50 hover:text-rm-ink whitespace-nowrap transition-colors"
          >
            <Languages className="h-3.5 w-3.5 text-rm-accent" />
            <span>{lang === "fa" ? "EN" : "فارسی"}</span>
          </button>

          <ThemeSwitcherMenu
            themeId={activeThemeId}
            customPalette={activeCustomPalette}
            onSelectTheme={handleSelectTheme}
            onOpenCustomize={() => {
              handleSelectTheme("custom");
              setSettingsInitialTab("settings");
              setShowSettings(true);
              setMobileNavOpen(false);
            }}
            lang={lang}
            placement="top"
            compactLabel
            testIdPrefix="sidebar-theme-menu"
          />

          <button
            type="button"
            onClick={() => {
              setSettingsInitialTab("settings");
              setShowSettings(true);
              setMobileNavOpen(false);
            }}
            data-testid="settings-btn"
            title={isFa ? "تنظیمات تم و نمادها" : "Settings"}
            aria-label={isFa ? "تنظیمات" : "Settings"}
            className="inline-flex items-center justify-center rounded-md border border-rm-border bg-rm-surface p-1.5 text-rm-muted hover:border-rm-accent/50 hover:text-rm-ink transition-colors"
          >
            <Settings className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={() => void handleSignOut()}
            disabled={authBusy}
            data-testid="header-lock-btn"
            title={isFa ? "خروج و قفل برنامه" : "Sign out & lock"}
            aria-label={isFa ? "خروج و قفل برنامه" : "Sign out & lock"}
            className="inline-flex items-center justify-center rounded-md border border-rm-border bg-rm-surface p-1.5 text-rm-muted hover:border-rm-crimson/60 hover:bg-rm-crimson/15 hover:text-rm-crimson-ink disabled:opacity-50 transition-colors"
          >
            <LogOut className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </>
  );

  return (
    <div
      dir={isFa ? "rtl" : "ltr"}
      className="min-h-dvh bg-rm-canvas text-rm-ink flex"
    >
      {/* Fixed Compact Desktop Sidebar (Right in RTL Persian, Left in LTR English) */}
      <aside
        data-testid="app-sidebar"
        className="hidden lg:flex w-[240px] shrink-0 flex-col justify-between sticky top-0 h-screen border-e border-rm-border bg-rm-sidebar z-30"
      >
        {renderSidebarContent()}
      </aside>

      {/* Main Column */}
      <div className="flex-1 min-w-0 flex flex-col pb-[calc(3.85rem+env(safe-area-inset-bottom,0px))] lg:pb-0">
        {/* Slim Single-Row Workspace Header (48px mobile / 56px desktop — keeps sticky height <15%) */}
        <header className="sticky top-0 z-20 border-b border-rm-border bg-rm-header/95 backdrop-blur-md pt-safe">
          <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-2 sm:gap-3 px-3 sm:px-6 h-12 sm:h-14">
            <div className="flex items-center gap-2 sm:gap-3 min-w-0">
              <button
                type="button"
                onClick={() => {
                  triggerHaptic("tap");
                  setMobileNavOpen(true);
                }}
                data-testid="mobile-menu-btn"
                aria-label={isFa ? "باز کردن منو" : "Open menu"}
                className="lg:hidden inline-flex items-center justify-center min-h-[40px] min-w-[40px] rounded-lg border border-rm-border bg-rm-surface text-rm-ink hover:border-rm-accent/60 active:scale-95 transition-transform shrink-0"
              >
                <Menu className="h-4 w-4" />
              </button>

              <span className="lg:hidden font-display text-base sm:text-lg text-rm-accent whitespace-nowrap truncate">
                {isFa
                  ? siteRuntime?.branding.siteNameFa || "رادار مارکت"
                  : siteRuntime?.branding.siteNameEn || "Radar Market"}
              </span>

              <span className="hidden lg:inline font-display text-xl text-rm-ink whitespace-nowrap">
                {isFa ? activeNavItem.labelFa : activeNavItem.labelEn}
              </span>

              {snapshot && latestBar && (
                <div className="hidden sm:flex items-center gap-2 text-xs text-rm-muted border-s border-rm-border ps-3">
                  <span dir="ltr" className="font-mono font-semibold text-rm-accent">
                    {snapshot.symbol}
                  </span>
                  <span dir="ltr" className="font-mono tabular-nums text-rm-ink">
                    {classifyAssetClass(snapshot.symbol) === "FOREX" ? "" : "$"}
                    {latestBar.close.toLocaleString("en-US", {
                      minimumFractionDigits:
                        latestBar.close >= 1000 ? 2 : latestBar.close >= 10 ? 3 : 5,
                      maximumFractionDigits:
                        latestBar.close >= 1000 ? 2 : latestBar.close >= 10 ? 3 : 5,
                    })}
                  </span>
                  <span
                    dir="ltr"
                    className={`font-mono tabular-nums font-medium ${
                      pctChange >= 0 ? "text-rm-jade" : "text-rm-crimson"
                    }`}
                  >
                    {pctChange >= 0 ? "+" : ""}
                    {pctChange.toFixed(2)}%
                  </span>
                </div>
              )}
            </div>

            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
              {(isAdmin || !siteRuntime || siteRuntime.marketDefaults.allowDemoModeSwitch) && (
                <button
                  type="button"
                  onClick={handleToggleDataMode}
                  data-testid="data-mode-toggle"
                  title={
                    isFa
                      ? "تغییر بین داده زنده بازار و داده آزمایشی"
                      : "Switch between Live feed and Demo data"
                  }
                  className={`inline-flex items-center gap-1 rounded-md border border-rm-border bg-rm-surface px-2 sm:px-2.5 min-h-[38px] sm:min-h-[34px] text-[11px] sm:text-xs whitespace-nowrap shrink-0 transition-colors ${
                    snapshot?.dataSource === "live"
                      ? "text-rm-jade hover:border-rm-jade/50"
                      : "text-rm-amber hover:border-rm-amber/50"
                  }`}
                >
                  {snapshot?.dataSource === "live" ? (
                    <Radio className="h-3.5 w-3.5" />
                  ) : (
                    <Database className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {snapshot?.dataSource === "live"
                      ? isFa ? "زنده" : "Live"
                      : isFa ? "آزمایشی" : "Demo"}
                  </span>
                </button>
              )}

              {isAdvanced && (
                <button
                  type="button"
                  onClick={() => setPaused((p) => !p)}
                  data-testid="pause-resume-btn"
                  className="hidden sm:inline-flex items-center gap-1 rounded-md border border-rm-border bg-rm-surface px-2.5 min-h-[34px] text-xs text-rm-body hover:border-rm-accent/50 whitespace-nowrap shrink-0 transition-colors"
                >
                  {paused ? (
                    <Play className="h-3.5 w-3.5 text-rm-jade" />
                  ) : (
                    <Pause className="h-3.5 w-3.5 text-rm-accent" />
                  )}
                  <span>{paused ? (isFa ? "ادامه" : "Resume") : isFa ? "توقف" : "Pause"}</span>
                </button>
              )}

              <PwaHeaderUpdateButton update={pwaUpdate} lang={lang} />

              {authUser && (
                <SyncSaveButton
                  lang={lang}
                  hasUnsavedChanges={hasUnsavedChanges}
                  isSaving={isSavingCloud}
                  saveError={saveCloudError}
                  lastSyncedAtUtc={lastSyncedAtUtc}
                  onSave={() => void handleSaveAllToCloud({ reason: "manual_click" })}
                />
              )}

              {/* Single Primary Accent Action */}
              <button
                type="button"
                onClick={() => {
                  void runScan();
                  void loadMacro();
                  void loadSiblingMtfBars();
                  void runWatchlistScan();
                }}
                disabled={scanning}
                data-testid="scan-now-btn"
                aria-label={isFa ? "به‌روزرسانی بازار" : "Refresh market"}
                className="inline-flex items-center justify-center gap-1.5 rounded-md bg-rm-accent px-2.5 sm:px-4 min-h-[38px] min-w-[38px] sm:min-h-[36px] text-xs font-semibold text-rm-accent-contrast whitespace-nowrap shrink-0 hover:bg-rm-accent-hover disabled:opacity-60 transition-colors"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${scanning ? "animate-spin" : ""}`} />
                <span className="hidden sm:inline">
                  {scanning
                    ? isFa
                      ? "در حال بررسی..."
                      : "Refreshing..."
                    : isFa
                      ? "به‌روزرسانی"
                      : "Refresh"}
                </span>
              </button>
            </div>
          </div>
        </header>

        {/* Main Content */}
        <main className="mx-auto w-full max-w-[1440px] flex-1 px-2.5 sm:px-5 lg:px-6 py-2.5 sm:py-4 space-y-2.5 sm:space-y-4">
          {/* Mobile Pull-to-Refresh Smooth Visual Indicator */}
          {(pullToRefresh.pullDistance > 8 || pullToRefresh.refreshing) && (
            <div
              className="lg:hidden flex items-center justify-center overflow-hidden transition-all"
              style={{ height: `${Math.max(36, pullToRefresh.pullDistance)}px` }}
              aria-live="polite"
            >
              <div className="inline-flex items-center gap-2 rounded-full border border-rm-border bg-rm-surface px-3.5 py-1.5 text-xs text-rm-body shadow-sm">
                <RefreshCw
                  className={`h-3.5 w-3.5 text-rm-accent ${
                    pullToRefresh.refreshing ? "animate-spin" : ""
                  }`}
                />
                <span>
                  {pullToRefresh.refreshing
                    ? isFa
                      ? "در حال به‌روزرسانی بازار..."
                      : "Refreshing live market..."
                    : pullToRefresh.ready
                      ? isFa
                        ? "رها کنید برای به‌روزرسانی"
                        : "Release to refresh"
                      : isFa
                        ? "بکشید پایین برای به‌روزرسانی"
                        : "Pull down to refresh"}
                </span>
              </div>
            </div>
          )}

          {/* Offline Cached Snapshot Timestamp Strip */}
          {offlineCachedAtUtc && (
            <div
              data-testid="offline-cached-snapshot-strip"
              className="flex items-center justify-between gap-2 rounded-lg border border-rm-amber/40 bg-rm-amber/10 px-3 py-1.5 text-[11.5px] text-rm-amber"
            >
              <span>
                {isFa
                  ? `نمایش آخرین تحلیل ذخیره‌شده (${formatCachedAgeLabel(offlineCachedAtUtc, "fa")})`
                  : `Showing saved offline snapshot (${formatCachedAgeLabel(offlineCachedAtUtc, "en")})`}
              </span>
              <button
                type="button"
                onClick={() => void handleFullMobileRefresh()}
                className="font-semibold underline whitespace-nowrap"
              >
                {isFa ? "تلاش مجدد" : "Retry"}
              </button>
            </div>
          )}

          {/* Dismissible Mobile PWA Install Strip */}
          <PwaMobileInstallBanner lang={lang} />

          {/* New Web App / PWA Version Available Banner */}
          <PwaUpdateBanner update={pwaUpdate} lang={lang} />

          {/* Admin Maintenance Mode Active Reminder */}
          {isAdmin && siteRuntime?.maintenance.enabled && (
            <div className="flex items-center justify-between gap-3 rounded-lg border border-rm-amber/50 bg-rm-surface px-4 py-2 text-xs text-rm-amber">
              <div className="flex items-center gap-2 min-w-0">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span className="truncate font-medium">
                  {isFa
                    ? "حالت تعمیرات سایت فعال است (فقط ادمین‌ها به سیستم دسترسی دارند)."
                    : "Site Maintenance Mode is ON (only admins can currently access the platform)."}
                </span>
              </div>
              {activeTab !== "admin" && (
                <button
                  type="button"
                  onClick={() => {
                    setAdminInitialSection("site");
                    setActiveTab("admin");
                  }}
                  className="text-[11px] font-semibold underline whitespace-nowrap shrink-0"
                >
                  {isFa ? "مدیریت حالت تعمیرات" : "Manage Maintenance"}
                </button>
              )}
            </div>
          )}

          {/* Pinned Admin Announcements Strip */}
          {siteRuntime &&
            siteRuntime.announcements
              .filter((a) => a.pinned && !dismissedAnnouncementIds.includes(a.id))
              .map((ann) => {
                const toneClass =
                  ann.severity === "critical"
                    ? "border-rm-crimson/45 text-rm-crimson"
                    : ann.severity === "warning"
                    ? "border-rm-amber/45 text-rm-amber"
                    : ann.severity === "success"
                    ? "border-rm-jade/45 text-rm-jade"
                    : "border-rm-accent/45 text-rm-accent";
                const SevIcon =
                  ann.severity === "critical"
                    ? OctagonAlert
                    : ann.severity === "warning"
                    ? AlertTriangle
                    : ann.severity === "success"
                    ? CheckCircle2
                    : Megaphone;
                const title = isFa ? ann.titleFa || ann.titleEn : ann.titleEn || ann.titleFa;
                const body = isFa ? ann.bodyFa || ann.bodyEn : ann.bodyEn || ann.bodyFa;
                return (
                  <div
                    key={ann.id}
                    data-testid="site-announcement-banner"
                    className={`flex items-start justify-between gap-3 rounded-lg border bg-rm-surface px-4 py-2.5 text-xs ${toneClass}`}
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      <SevIcon className="h-4 w-4 mt-0.5 shrink-0" />
                      <div className="min-w-0">
                        <span className="font-bold text-rm-ink me-2">{title}</span>
                        <span className="text-rm-body leading-relaxed">{body}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDismissAnnouncement(ann.id)}
                      aria-label={isFa ? "بستن اعلان" : "Dismiss announcement"}
                      className="text-rm-muted hover:text-rm-ink shrink-0 p-0.5"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                );
              })}

          {/* Optional Calm 1-Line First-Visit Guide (Dismissible, No Popup) */}
          {!welcomeDismissed && activeTab === "overview" && (
            <div
              data-testid="welcome-guide-strip"
              className="flex items-center justify-between gap-3 rounded-lg border border-rm-border bg-rm-surface px-4 py-2.5 text-xs text-rm-body"
            >
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 leading-relaxed">
                <Info className="h-3.5 w-3.5 text-rm-accent shrink-0" />
                <span>
                  {isFa
                    ? siteRuntime?.branding.welcomeBannerFa ||
                      "راهنمای سریع رادار مارکت: «نمای کلی» قیمت، نمودار و تصمیم ساده را نشان می‌دهد · «ربات مجازی» شبیه‌سازی مستقل اسپات است · «آرنا» رقابت ۸ بات هوش مصنوعی در طلا، کریپتو و فارکس است · آمارهای تخصصی در «جزئیات فنی» قرار دارند."
                    : siteRuntime?.branding.welcomeBannerEn ||
                      "Quick guide: Overview shows price, chart & simple verdict · AAT Bot runs spot paper trading · Arena compares 8 AI bots across Gold, Crypto & Forex · Deep stats live in Tech Details."}
                </span>
              </div>
              <button
                type="button"
                onClick={handleDismissWelcome}
                data-testid="dismiss-welcome-btn"
                className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium text-rm-body hover:bg-rm-elevated hover:text-rm-ink whitespace-nowrap shrink-0 transition-colors"
              >
                <span>{isFa ? "متوجه شدم" : "Got it"}</span>
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* FULL-WORKSPACE ADMIN CONTROL CENTER (Admins Only) */}
          {activeTab === "admin" && isAdmin && (
            <div data-testid="workspace-admin">
              <Suspense
                fallback={
                  <div className="rounded-lg border border-rm-border bg-rm-surface p-8 text-center text-xs text-rm-muted">
                    {isFa ? "در حال بارگذاری پنل مدیریت..." : "Loading Admin Control Center..."}
                  </div>
                }
              >
                <AdminControlCenter
                  lang={lang}
                  currentUserId={authUser?.userId ?? null}
                  initialSection={adminInitialSection}
                  onRuntimeConfigUpdated={() => void reloadSiteRuntimeConfig()}
                  onExitAdmin={() => setActiveTab("overview")}
                />
              </Suspense>
            </div>
          )}

          {/* Slim Single-Row Market Selector & Live Price Bar */}
          {activeTab !== "admin" && (
          <section
            aria-label={isFa ? "انتخاب نماد، تایم‌فریم و وضعیت لحظه‌ای" : "Symbol selector and live price summary"}
            data-testid="persistent-price-header"
            className="rounded-xl sm:rounded-lg border border-rm-border bg-rm-surface px-2.5 sm:px-4 py-1.5 sm:py-2.5 flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-2 sm:gap-3"
          >
            {/* Compact Mobile 1-Tap Market & Timeframe Trigger (Tap for Sheet · Horizontal Swipe Cycles Symbols) */}
            <button
              type="button"
              onClick={() => {
                triggerHaptic("tap");
                setMobileMarketSheetOpen(true);
              }}
              onTouchStart={(e) => {
                if (e.touches.length === 1) {
                  tickerSwipeRef.current = {
                    x: e.touches[0].clientX,
                    y: e.touches[0].clientY,
                  };
                }
              }}
              onTouchEnd={(e) => {
                const start = tickerSwipeRef.current;
                tickerSwipeRef.current = null;
                if (!start || e.changedTouches.length !== 1) return;
                const dx = e.changedTouches[0].clientX - start.x;
                const dy = Math.abs(e.changedTouches[0].clientY - start.y);
                if (Math.abs(dx) >= 48 && Math.abs(dx) > dy * 1.4) {
                  e.preventDefault();
                  const dir: 1 | -1 = dx < 0 ? 1 : -1;
                  const nextSym = cycleWatchlistSymbol(
                    config.symbols,
                    selectedSymbol,
                    dir
                  );
                  if (nextSym !== selectedSymbol) {
                    triggerHaptic("tap");
                    setSelectedSymbol(nextSym);
                  }
                }
              }}
              data-testid="mobile-market-sheet-trigger"
              className="sm:hidden w-full min-h-[46px] flex items-center justify-between gap-2 text-start active:opacity-80 transition-opacity"
            >
              <div className="flex items-center gap-2 min-w-0">
                <span
                  dir="ltr"
                  className="inline-flex items-center gap-1 rounded-lg border border-rm-accent/45 bg-rm-accent/12 px-2.5 py-1 font-mono text-xs font-bold text-rm-accent shrink-0"
                >
                  <span>{selectedSymbol}</span>
                  <span className="opacity-60">·</span>
                  <span className="uppercase">{selectedTimeframe}</span>
                  <ChevronDown className="h-3.5 w-3.5 ms-0.5" />
                </span>
                {snapshot && (
                  <span
                    className={`text-[11px] font-medium truncate ${
                      regimeInfo.tone === "bull"
                        ? "text-rm-jade"
                        : regimeInfo.tone === "bear"
                          ? "text-rm-crimson"
                          : regimeInfo.tone === "warn"
                            ? "text-rm-amber"
                            : "text-rm-muted"
                    }`}
                  >
                    {regimeInfo.text}
                  </span>
                )}
              </div>

              {snapshot && latestBar && (
                <div dir="ltr" className="flex items-baseline gap-1.5 shrink-0">
                  <span className="text-sm font-semibold font-mono tabular-nums text-rm-ink">
                    {classifyAssetClass(snapshot.symbol) === "FOREX" ? "" : "$"}
                    {latestBar.close.toLocaleString("en-US", {
                      minimumFractionDigits:
                        latestBar.close >= 1000 ? 2 : latestBar.close >= 10 ? 3 : 5,
                      maximumFractionDigits:
                        latestBar.close >= 1000 ? 2 : latestBar.close >= 10 ? 3 : 5,
                    })}
                  </span>
                  <span
                    className={`text-[11px] font-mono tabular-nums font-semibold ${
                      pctChange >= 0 ? "text-rm-jade" : "text-rm-crimson"
                    }`}
                  >
                    {pctChange >= 0 ? "+" : ""}
                    {pctChange.toFixed(2)}%
                  </span>
                </div>
              )}
            </button>

            {/* Desktop & Tablet Inline Watchlist + Timeframe Strip */}
            <div className="hidden sm:flex items-center gap-2.5 min-w-0 overflow-x-auto no-scrollbar">
              <div dir="ltr" className="flex items-center gap-1 shrink-0" role="group" aria-label="Watchlist symbols">
                {config.symbols.map((sym) => {
                  const isGold = sym === "XAUUSD" || sym.startsWith("PAXG") || sym.startsWith("XAUT");
                  return (
                    <button
                      key={sym}
                      type="button"
                      onClick={() => setSelectedSymbol(sym)}
                      data-testid={`symbol-btn-${sym}`}
                      className={`rounded-md px-2.5 min-h-[32px] text-xs font-mono font-medium whitespace-nowrap shrink-0 transition-colors ${
                        selectedSymbol === sym
                          ? isGold
                            ? "bg-rm-accent/20 text-rm-accent-hover ring-1 ring-rm-accent/60"
                            : "bg-rm-jade/20 text-rm-jade-ink ring-1 ring-rm-jade/60"
                          : "bg-rm-canvas text-rm-muted hover:text-rm-ink"
                      }`}
                    >
                      {sym}
                    </button>
                  );
                })}
              </div>

              <span className="text-rm-border-strong shrink-0" aria-hidden="true">|</span>

              <div dir="ltr" className="flex items-center gap-1 shrink-0" role="group" aria-label="Timeframe selector">
                {profileInfo.timeframes.map((tf) => (
                  <button
                    key={tf}
                    type="button"
                    onClick={() => setSelectedTimeframe(tf)}
                    data-testid={`tf-btn-${tf}`}
                    className={`rounded-md px-2 min-h-[32px] text-xs font-mono uppercase whitespace-nowrap shrink-0 transition-colors ${
                      selectedTimeframe === tf
                        ? "bg-rm-elevated text-rm-accent ring-1 ring-rm-border"
                        : "text-rm-muted hover:text-rm-ink"
                    }`}
                  >
                    {tf}
                  </button>
                ))}
              </div>
            </div>

            {snapshot && latestBar && (
              <div className="hidden sm:flex items-baseline justify-end gap-x-2.5 gap-y-1">
                <div className="flex items-baseline gap-2">
                  <span className="text-xs text-rm-muted hidden md:inline">{symbolLabel}</span>
                  <span dir="ltr" className="text-lg font-semibold font-mono tabular-nums text-rm-ink">
                    {classifyAssetClass(snapshot.symbol) === "FOREX" ? "" : "$"}
                    {latestBar.close.toLocaleString("en-US", {
                      minimumFractionDigits:
                        latestBar.close >= 1000 ? 2 : latestBar.close >= 10 ? 3 : 5,
                      maximumFractionDigits:
                        latestBar.close >= 1000 ? 2 : latestBar.close >= 10 ? 3 : 5,
                    })}
                  </span>
                  <span
                    dir="ltr"
                    className={`text-xs font-mono tabular-nums font-medium ${
                      pctChange >= 0 ? "text-rm-jade" : "text-rm-crimson"
                    }`}
                  >
                    {pctChange >= 0 ? "+" : ""}
                    {pctChange.toFixed(2)}%
                  </span>
                </div>

                <span className="text-rm-border-strong" aria-hidden="true">·</span>

                <span
                  className={`text-xs font-medium truncate ${
                    regimeInfo.tone === "bull"
                      ? "text-rm-jade"
                      : regimeInfo.tone === "bear"
                        ? "text-rm-crimson"
                        : regimeInfo.tone === "warn"
                          ? "text-rm-amber"
                          : "text-rm-body"
                  }`}
                >
                  {regimeInfo.text}
                </span>

                {isAdvanced && (
                  <span dir="ltr" className="hidden xl:inline-flex items-center gap-x-2 font-mono tabular-nums text-[11px] text-rm-muted">
                    <span aria-hidden="true" className="text-rm-border-strong">·</span>
                    <span>ADX {snapshot.regime.adx.toFixed(1)}</span>
                    <span aria-hidden="true" className="text-rm-border-strong">·</span>
                    <span>RVOL {snapshot.regime.rvol.toFixed(2)}x</span>
                  </span>
                )}
              </div>
            )}
          </section>
          )}

          {/* Sub-navigation bar when inside "تحلیل و ابزارها" */}
          {isToolsTabActive && (
            <div
              className="flex flex-wrap items-center gap-1 rounded-lg border border-rm-border bg-rm-surface p-1"
              role="tablist"
              aria-label={isFa ? "زیربخش‌های تحلیل و ابزارها" : "Tools subsections"}
            >
              {[
                {
                  id: "smc_macro" as WorkspaceTab,
                  modKey: "smc_macro" as ManagedSiteModuleKey,
                  testId: "tab-smc-macro",
                  fa: "ساختار بازار و اخبار کلان",
                  en: "Structure & Macro",
                },
                {
                  id: "ai_history" as WorkspaceTab,
                  modKey: "ai_history" as ManagedSiteModuleKey,
                  testId: "tab-ai-history",
                  fa: "آموزش و تاریخچه هوش مصنوعی",
                  en: "AI & History",
                },
                {
                  id: "research" as WorkspaceTab,
                  modKey: "research" as ManagedSiteModuleKey,
                  testId: "tab-research",
                  fa: "ممیزی، هشدارها و پژوهش",
                  en: "Audit, Alerts & Research",
                },
              ]
                .filter((sub) => isModuleVisible(sub.modKey))
                .map((sub) => {
                  const active = activeTab === sub.id;
                  return (
                    <button
                      key={sub.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      data-testid={sub.testId}
                      onClick={() => setActiveTab(sub.id)}
                      className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                        active ? "bg-rm-elevated text-rm-accent" : "text-rm-muted hover:text-rm-ink"
                      }`}
                    >
                      {isFa ? sub.fa : sub.en}
                    </button>
                  );
                })}
            </div>
          )}

          {/* Weekend / Auto-Fallback Notices */}
          {(snapshot?.weekendNotice || snapshot?.fallbackReason) && (
            <div className="space-y-2">
              {snapshot.weekendNotice && (
                <div
                  data-testid="weekend-notice-banner"
                  className="flex items-start gap-2 rounded-md border border-rm-accent/35 bg-rm-accent/10 px-4 py-2 text-xs text-rm-body"
                >
                  <Info className="h-4 w-4 mt-0.5 shrink-0 text-rm-accent" />
                  <span>{snapshot.weekendNotice}</span>
                </div>
              )}
              {snapshot.fallbackReason && (
                <div className="flex items-start gap-2 rounded-md border border-rm-amber/35 bg-rm-amber/10 px-4 py-2 text-xs text-rm-body">
                  <Info className="h-4 w-4 mt-0.5 shrink-0 text-rm-amber" />
                  <span>{snapshot.fallbackReason}</span>
                </div>
              )}
            </div>
          )}

          {/* Loading skeleton */}
          {!snapshot && activeTab !== "arena" && activeTab !== "aat" && activeTab !== "fvg" && activeTab !== "mirza" && activeTab !== "admin" && (
            <div className="rounded-lg border border-rm-border bg-rm-surface p-10 text-center text-sm text-rm-muted">
              {isFa
                ? "در حال اجرای اسکن تکنیکال، مدل ML و داده‌های فاندامنتال طلا..."
                : "Running deterministic Gold structure, ML, and fundamental scan..."}
            </div>
          )}

          {/* TAB: AUTONOMOUS AI TRADER (AAT) — Paper-Only Simulation */}
          {activeTab === "aat" && (
            <div data-testid="workspace-aat">
              <Suspense
                fallback={
                  <div className="rounded-lg border border-rm-border bg-rm-surface p-8 text-center text-xs text-rm-muted">
                    {isFa ? "در حال بارگذاری ربات اسپات AAT..." : "Loading AAT Spot Desk..."}
                  </div>
                }
              >
                <AatDashboardView
                  lang={lang}
                  uiMode={uiMode}
                  onOpenTechDrawer={() => setIsTechDrawerOpen(true)}
                  onStatusLoaded={setCachedAatStatus}
                  openDeskRequestNonce={aatDeskRequestNonce}
                  openCalibrationRequestNonce={aatCalibrationRequestNonce}
                  onOpenArena={() => setActiveTab("arena")}
                />
              </Suspense>
            </div>
          )}

          {/* TAB: STANDALONE FVG LIQUIDITY-VOID BOT */}
          {activeTab === "fvg" && (
            <div data-testid="workspace-fvg">
              <Suspense
                fallback={
                  <div className="rounded-lg border border-rm-border bg-rm-surface p-8 text-center text-xs text-rm-muted">
                    {isFa ? "در حال بارگذاری ربات FVG..." : "Loading FVG Bot Desk..."}
                  </div>
                }
              >
                <FvgBotView
                  symbol={selectedSymbol}
                  timeframe={selectedTimeframe}
                  bars={snapshot?.bars ?? []}
                  availableSymbols={config.symbols}
                  onChangeSymbol={(sym) => {
                    setSelectedSymbol(sym);
                    setHighlightedAlertId(null);
                    setHighlightedAuditRow(null);
                    setHighlightedArenaTrade(null);
                  }}
                  onChangeTimeframe={(tf) => setSelectedTimeframe(tf)}
                  onRefreshData={() => void runScan()}
                  isRefreshing={scanning}
                  primaryVenue={config.primaryVenue}
                  dataMode={dataMode}
                  onFvgStateSync={ingestFvgState}
                  lang={lang}
                />
              </Suspense>
            </div>
          )}

          {/* TAB: STANDALONE MIRZA 1H ORDER BLOCK BOT */}
          {activeTab === "mirza" && (
            <div data-testid="workspace-mirza">
              <Suspense
                fallback={
                  <div className="rounded-lg border border-rm-border bg-rm-surface p-8 text-center text-xs text-rm-muted">
                    {isFa ? "در حال بارگذاری ربات میرزا..." : "Loading Mirza 1H OB Bot..."}
                  </div>
                }
              >
                <MirzaBotView
                  symbol={selectedSymbol}
                  timeframe={selectedTimeframe}
                  bars={snapshot?.bars ?? []}
                  availableSymbols={config.symbols}
                  onChangeSymbol={(sym) => {
                    setSelectedSymbol(sym);
                    setHighlightedAlertId(null);
                    setHighlightedAuditRow(null);
                    setHighlightedArenaTrade(null);
                  }}
                  onChangeTimeframe={(tf) => setSelectedTimeframe(tf)}
                  onRefreshData={() => void runScan()}
                  isRefreshing={scanning}
                  onMirzaStateSync={setMirzaSummary}
                  lang={lang}
                />
              </Suspense>
            </div>
          )}

        {/* TAB: AUTONOMOUS AI TRADING ARENA (24/7 Self-Learning Multi-Agent Simulation) */}
        {activeTab === "arena" && (
          <div data-testid="workspace-arena">
            <Suspense
              fallback={
                <div className="rounded-lg border border-rm-border bg-rm-surface p-8 text-center text-xs text-rm-muted">
                  {isFa ? "در حال بارگذاری آرنای ۸ ربات هوش مصنوعی..." : "Loading AI Trading Arena..."}
                </div>
              }
            >
              <TradingArenaView
                lang={lang}
                uiMode={uiMode}
                watchlistSymbols={config.symbols}
                onInspectTradeOnChart={handleInspectArenaTradeOnChart}
                onArenaStateSync={ingestArenaState}
                onOpenAatCalibration={() => {
                  setActiveTab("aat");
                  setAatCalibrationRequestNonce((n) => n + 1);
                }}
              />
            </Suspense>
          </div>
        )}

        {/* TAB 1: OVERVIEW — 10-Second Unified Decision Cockpit -> Large Chart -> On-Demand Deep Dive */}
        {snapshot && activeTab === "overview" && (() => {
          const unifiedConsensus = synthesizeUnifiedBotConsensus({
            snapshot,
            executiveVerdict,
            confluence,
            arenaState,
            fvgState,
            mirzaSummary,
            aatStatus: cachedAatStatus,
            riskSettings,
            watchlistRows,
          });

          const preferredDir =
            unifiedConsensus.action === "BUY"
              ? "BULLISH"
              : unifiedConsensus.action === "SELL"
                ? "BEARISH"
                : null;
          const primaryAlert =
            (preferredDir
              ? snapshot.alerts.find((a) => a.direction === preferredDir)
              : undefined) ?? snapshot.alerts[0] ?? null;
          const alternateAlerts = primaryAlert
            ? snapshot.alerts.filter((a) => a.id !== primaryAlert.id)
            : [];
          const lgOverview = analyzeLiquidityGrabSetup(snapshot.bars);

          const activePlan = unifiedConsensus.tradePlan;
          const chartTradeLevels = activePlan
            ? {
                action: activePlan.side,
                entryAnchor: activePlan.entry,
                zoneLow: activePlan.zoneLow,
                zoneHigh: activePlan.zoneHigh,
                invalidationLevel: activePlan.stopLoss,
                target1_5R: activePlan.tp1,
                target2R: activePlan.tp2,
              }
            : executiveVerdict?.numericLevels
              ? {
                  action: executiveVerdict.action,
                  ...executiveVerdict.numericLevels,
                }
              : null;

          const chartTradePlanMeta = activePlan
            ? {
                lotLabel: activePlan.positionRisk
                  ? `${activePlan.positionRisk.lotSize.toFixed(2)} ${activePlan.positionRisk.unitLabel}`
                  : undefined,
                riskUsd: activePlan.positionRisk?.riskUsd,
                riskPct: activePlan.positionRisk?.riskPct ?? activePlan.recommendedRiskPct,
                rr1: activePlan.rr1,
                rr2: activePlan.rr2,
                trimmed: unifiedConsensus.quantGuard.trimmed,
                trimPct: unifiedConsensus.quantGuard.trimPct,
              }
            : null;

          const hasActivePaperTrade = Boolean(
            chartTradeLevels &&
              chartTradeLevels.action !== "HOLD" &&
              paperTrades.some(
                (t) =>
                  t.status === "OPEN" &&
                  t.symbol === snapshot.symbol &&
                  t.timeframe === snapshot.timeframe &&
                  t.direction === chartTradeLevels.action
              )
          );

          const handleQuickPaperEntry = () => {
            if (!chartTradeLevels || chartTradeLevels.action === "HOLD" || snapshot.bars.length === 0) {
              return;
            }
            const lastBar = snapshot.bars[snapshot.bars.length - 1];
            const effRiskPct =
              activePlan?.positionRisk?.riskPct ??
              activePlan?.recommendedRiskPct ??
              unifiedConsensus.quantGuard.effectiveRiskPct ??
              0.5;
            const riskOutput =
              activePlan?.positionRisk ??
              calculatePositionRisk({
                symbol: snapshot.symbol,
                accountBalanceUsd: riskSettings.accountBalanceUsd,
                riskPct: effRiskPct > 0 ? effRiskPct : 0.5,
                entryPrice: chartTradeLevels.entryAnchor,
                stopLossPrice: chartTradeLevels.invalidationLevel,
                target1_5R: chartTradeLevels.target1_5R,
                target2R: chartTradeLevels.target2R,
              });
            setPaperTrades((prev) => {
              const res = autoTrackPaperTrade({
                trades: prev,
                symbol: snapshot.symbol,
                timeframe: snapshot.timeframe,
                barTime: lastBar.time,
                direction: chartTradeLevels.action as "BUY" | "SELL",
                strength: unifiedConsensus.strength,
                entryPrice: chartTradeLevels.entryAnchor,
                stopLossPrice: chartTradeLevels.invalidationLevel,
                target1_5R: chartTradeLevels.target1_5R,
                target2R: chartTradeLevels.target2R,
                riskOutput,
              });
              return res.trades;
            });
          };

          const handlePaperEntryTrigger = () => {
            if (typeof window !== "undefined" && window.innerWidth < 1024) {
              triggerHaptic("tap");
              setMobileTradeSheetOpen(true);
              return;
            }
            handleQuickPaperEntry();
          };

          return (
            <div data-testid="workspace-overview" className="space-y-2.5 sm:space-y-4">
              {/* ZONE 1: 10-Second Unified All-Bot + Alpha Zoo Decision Cockpit */}
              <OverviewDecisionCockpit
                consensus={unifiedConsensus}
                lang={lang}
                riskSettings={riskSettings}
                onUpdateRiskSettings={setRiskSettings}
                onNavigateBot={(tab) => selectTabSmoothly(tab)}
                onOpenDeepDive={(section) => setOverviewDeepTab(section)}
                onQuickPaperEntry={handlePaperEntryTrigger}
                hasActivePaperTrade={hasActivePaperTrade}
              />

              {/* Mobile Slide-to-Confirm Quick Trade Ticket Bottom Sheet (lazy-loaded on open) */}
              {mobileTradeSheetOpen && (
                <Suspense fallback={null}>
                  <MobileQuickTradeSheet
                    open={mobileTradeSheetOpen}
                    onClose={() => setMobileTradeSheetOpen(false)}
                    consensus={unifiedConsensus}
                    riskSettings={riskSettings}
                    onUpdateRiskSettings={setRiskSettings}
                    hasActivePaperTrade={hasActivePaperTrade}
                    onConfirmPaperEntry={handleQuickPaperEntry}
                    lang={lang}
                  />
                </Suspense>
              )}

              {/* ZONE 2: Dominant Large Candlestick Chart with Entry / SL / TP1 / TP2 + One-Click Paper Entry */}
              <div dir="ltr">
                <CandlestickChart
                  snapshot={snapshot}
                  unifiedVerdict={confluence}
                  tradeLevels={chartTradeLevels}
                  tradePlanMeta={chartTradePlanMeta}
                  onQuickPaperEntry={handlePaperEntryTrigger}
                  hasActivePaperTrade={hasActivePaperTrade}
                  highlightedAlert={highlightedAlert}
                  onClearAlertHighlight={() => setHighlightedAlertId(null)}
                  highlightedAuditSignal={highlightedAuditRow}
                  onClearAuditHighlight={() => setHighlightedAuditRow(null)}
                  arenaChampionPosition={arenaChampionPosition}
                  highlightedArenaTrade={highlightedArenaTrade}
                  onClearArenaHighlight={() => setHighlightedArenaTrade(null)}
                  lang={lang}
                  drawingsSyncNonce={drawingsSyncNonce}
                  onDrawingsCommitted={handleDrawingsCommitted}
                />
              </div>

              {/* ZONE 3: Modular On-Demand Deep Inspection Bar (all 5 heavy tabs lazy-loaded) */}
              <OverviewDeepDiveSection
                lang={lang}
                overviewDeepTab={overviewDeepTab}
                onChangeTab={setOverviewDeepTab}
                snapshot={snapshot}
                confluence={confluence}
                macro={macro}
                riskSettings={riskSettings}
                onUpdateRiskSettings={setRiskSettings}
                paperTrades={paperTrades}
                paperSummary={paperSummary}
                onClosePaperTrade={handleClosePaperTrade}
                onClearClosedTrades={handleClearClosedTrades}
                resolvedMultiAssetQuant={resolvedMultiAssetQuant}
                arenaChampionAdvisory={arenaChampionAdvisory}
                onOpenArena={() => setActiveTab("arena")}
                onInspectChampionPosition={handleInspectArenaTradeOnChart}
                aatStatus={cachedAatStatus}
                arenaState={arenaState}
                fvgState={fvgState}
                mirzaSummary={mirzaSummary}
                onNavigateBot={(tab) => setActiveTab(tab)}
                onOpenAnalytics={() => setActiveTab("research")}
                onPauseFvgAll={handlePauseFvgAutoFromGuard}
                watchlistSymbols={config.symbols}
                watchlistRows={watchlistRows}
                selectedSymbol={selectedSymbol}
                selectedTimeframe={selectedTimeframe}
                watchlistScanning={watchlistScanning}
                watchlistLastUtc={watchlistLastUtc}
                onSelectWatchlistSymbol={(sym) => {
                  setSelectedSymbol(sym);
                  setHighlightedAlertId(null);
                  setHighlightedAuditRow(null);
                  setHighlightedArenaTrade(null);
                }}
                onRefreshWatchlist={() => void runWatchlistScan()}
                lgOverview={lgOverview}
                mtfAlignment={mtfAlignment}
                mtfLoading={mtfLoading}
                primaryAlert={primaryAlert}
                alternateAlerts={alternateAlerts}
                highlightedAlertId={highlightedAlert?.id ?? null}
                onSelectAlert={(a) => {
                  setHighlightedAuditRow(null);
                  setHighlightedAlertId((prev) => (prev === a.id ? null : a.id));
                }}
                showAltScenarios={showAltScenarios}
                onToggleAltScenarios={() => setShowAltScenarios((v) => !v)}
              />
            </div>
          );
        })()}

        {/* TAB 2: AI & HISTORY */}
        {snapshot && activeTab === "ai_history" && (
          <Suspense
            fallback={
              <div className="rounded-lg border border-rm-border bg-rm-surface p-8 text-center text-xs text-rm-muted">
                {isFa ? "در حال بارگذاری بخش یادگیری ماشین و تاریخچه..." : "Loading AI & Historical Training..."}
              </div>
            }
          >
            <div
              data-testid="workspace-ai-history"
              className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start"
            >
              <div className="xl:col-span-6 space-y-4">
                <HistoricalTrainingPanel
                  symbol={snapshot.symbol}
                  lang={lang}
                  memory={rlMemory}
                  progress={trainingProgress}
                  runs={trainingRuns}
                  cloudLoading={cloudLoading}
                  cloudError={cloudError}
                  authReady={authReady}
                  userDisplayName={authUser?.displayName ?? authUser?.username ?? null}
                  isSignedIn={Boolean(authUser)}
                  authBusy={authBusy}
                  onSignOut={() => void handleSignOut()}
                  onStartTraining={() => void handleStartHistoricalTraining()}
                  onCancelTraining={handleCancelHistoricalTraining}
                  onResetMemory={() => void handleResetSavedMemory()}
                  onRetryCloudSync={() => {
                    if (authUser) {
                      void syncCloudMemoryForSymbol(selectedSymbol);
                    }
                  }}
                />
              </div>

              <div className="xl:col-span-6 space-y-4">
                <MlForecastPanel
                  symbol={snapshot.symbol}
                  forecast={snapshot.mlForecast}
                  lang={lang}
                  onResetRlMemory={() => {
                    void handleResetSavedMemory();
                  }}
                  mlPipeline={isAuthenticated ? mlPipeline : null}
                  onMlRetrain={
                    isAuthenticated
                      ? () => {
                          void handleMlRetrain();
                        }
                      : undefined
                  }
                  onMlRollback={
                    isAuthenticated
                      ? () => {
                          void handleMlRollback();
                        }
                      : undefined
                  }
                  onMlExport={
                    isAuthenticated
                      ? () => {
                          void handleMlExport();
                        }
                      : undefined
                  }
                />
              </div>
            </div>
          </Suspense>
        )}

        {/* TAB 3: SMC & MACRO */}
        {snapshot && activeTab === "smc_macro" && (
          <Suspense
            fallback={
              <div className="rounded-lg border border-rm-border bg-rm-surface p-8 text-center text-xs text-rm-muted">
                {isFa ? "در حال بارگذاری اسمارت‌مانی و ماکرو..." : "Loading SMC & Macro Intelligence..."}
              </div>
            }
          >
            <div
              data-testid="workspace-smc-macro"
              className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start"
            >
              <div className="xl:col-span-6 space-y-4">
                <SmcPlaybookPanel
                  symbol={snapshot.symbol}
                  playbook={snapshot.smcPlaybook}
                  lang={lang}
                />
                {isModuleVisible("gemini_briefing") && (
                  <div dir="ltr">
                    <BriefingPanel
                      snapshot={snapshot}
                      sharedContradictions={confluence?.conflictsEn}
                    />
                  </div>
                )}
              </div>

              <div className="xl:col-span-6 space-y-4">
                {confluence && (
                  <LiquidityAndFeedPanel
                    liquidity={snapshot.liquidity}
                    macroDivergence={confluence.macroDivergence}
                    blackout={confluence.blackout}
                    feedHealth={snapshot.feedHealth}
                    blackoutWindowMin={blackoutWindowMin}
                    onChangeBlackoutWindowMin={setBlackoutWindowMin}
                    manualTestEventActive={manualTestEventActive}
                    onToggleManualTestEvent={() => setManualTestEventActive((v) => !v)}
                    lang={lang}
                  />
                )}
                <GoldFundamentalPanel
                  macro={macro}
                  loading={macroLoading}
                  onRefresh={() => void loadMacro()}
                  lang={lang}
                />
              </div>
            </div>
          </Suspense>
        )}

        {/* TAB 4: RESEARCH & AUDIT */}
        {snapshot && activeTab === "research" && (
          <Suspense
            fallback={
              <div className="rounded-lg border border-rm-border bg-rm-surface p-8 text-center text-xs text-rm-muted">
                {isFa ? "در حال بارگذاری آزمایشگاه تحقیق و اعتبارسنجی کوانت..." : "Loading Research & Quant Validation Lab..."}
              </div>
            }
          >
            <div data-testid="workspace-research" className="space-y-4">
              <CrossBotAnalyticsPanel
                aatStatus={cachedAatStatus}
                arenaState={arenaState}
                fvgState={fvgState}
                lang={lang}
              />

              <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
                <div className="xl:col-span-7 space-y-4">
                  {signalAudit && (
                    <SignalAuditorPanel
                      audit={signalAudit}
                      spreadUsd={auditorSpreadUsd}
                      onChangeSpreadUsd={setAuditorSpreadUsd}
                      highlightedAuditId={highlightedAuditRow?.id ?? null}
                      onHighlightAuditRow={(row) => {
                        setHighlightedAuditRow(row);
                        if (row) setActiveTab("overview");
                      }}
                      journal={journal}
                      lang={lang}
                    />
                  )}
                </div>

                <div className="xl:col-span-5 space-y-4">
                  <NotificationCenter
                    notificationsEnabled={notificationsEnabled}
                    soundEnabled={soundEnabled}
                    permissionState={permissionState}
                    items={notifications}
                    settings={notifSettings}
                    onUpdateSettings={setNotifSettings}
                    onToggleNotifications={() => void handleToggleNotifications()}
                    onToggleSound={() => setSoundEnabled((s) => !s)}
                    onOpenAudioCustomizer={() => setShowAudioCustomizer(true)}
                    onTestAlert={handleTestNotification}
                    lang={lang}
                  />
                </div>
              </div>

              <div dir="ltr">
                <AdvancedResearchView
                  snapshot={snapshot}
                  lang={lang}
                  paperTrades={paperTrades}
                  initialBalance={riskSettings.accountBalanceUsd}
                  watchlistRows={watchlistRows}
                  watchlistScanning={watchlistScanning}
                  onTriggerWatchlistScan={() => void runWatchlistScan()}
                />
              </div>
            </div>
          </Suspense>
        )}
      </main>

        {/* Weekend & Session Status Footer */}
        <WeekendFooterBar
          symbol={selectedSymbol}
          isWeekendClosed={Boolean(snapshot?.weekendFallback) || isForexWeekendUtc()}
          session={snapshot?.smcPlaybook.session ?? null}
          scannedAtUtc={snapshot?.scannedAtUtc ?? null}
          lang={lang}
          onSwitchToBackup={() => setSelectedSymbol("PAXGUSDT")}
          onOpenAlertSettings={() => setShowAlertSettings(true)}
        />
      </div>

      {/* Read-Only Alert & Telegram Settings Modal (lazy-loaded on open) */}
      {showAlertSettings && (
        <Suspense fallback={null}>
          <AlertSettingsModal
            open={showAlertSettings}
            onClose={() => setShowAlertSettings(false)}
            lang={lang}
            symbol={selectedSymbol}
            timeframe={selectedTimeframe}
            verdict={confluence}
            notificationsEnabled={notificationsEnabled}
            soundEnabled={soundEnabled}
            settings={notifSettings}
            onToggleNotifications={() => void handleToggleNotifications()}
            onToggleSound={() => setSoundEnabled((s) => !s)}
            onOpenAudioCustomizer={() => setShowAudioCustomizer(true)}
            onUpdateSettings={setNotifSettings}
            onSendTestAlert={handleTestNotification}
          />
        </Suspense>
      )}

      {/* Audio Alert Chime & Frequency Customizer Modal (lazy-loaded on open) */}
      {showAudioCustomizer && (
        <Suspense fallback={null}>
          <AudioAlertModal
            open={showAudioCustomizer}
            onClose={() => setShowAudioCustomizer(false)}
            lang={lang}
            soundEnabled={soundEnabled}
            onToggleSound={() => setSoundEnabled((s) => !s)}
            config={audioConfig}
            onChangeConfig={setAudioConfig}
          />
        </Suspense>
      )}

      {/* First-Run Setup Wizard / Settings Modal (lazy-loaded on open) */}
      {showSettings && (
        <Suspense fallback={null}>
          <SetupWizard
            initialConfig={config}
            isFirstRun={!config.wizardCompleted}
            onComplete={handleCompleteWizard}
            onSkip={handleSkipWizard}
            onClose={() => {
              handleRevertTheme();
              setShowSettings(false);
            }}
            isAdmin={isAdmin}
            initialTab={settingsInitialTab}
            lang={lang}
            themeId={activeThemeId}
            customPalette={activeCustomPalette}
            onPreviewTheme={handlePreviewTheme}
            onCommitTheme={handleCommitTheme}
            onRevertTheme={handleRevertTheme}
          />
        </Suspense>
      )}

      {/* Slide-over Advanced Technical Details Drawer (lazy-loaded on open) */}
      {isTechDrawerOpen && (
        <Suspense fallback={null}>
          <AdvancedTechDrawer
            open={isTechDrawerOpen}
            onClose={() => setIsTechDrawerOpen(false)}
            lang={lang}
            uiMode={uiMode}
            onChangeUiMode={handleChangeUiMode}
            snapshot={snapshot}
            mlPipeline={mlPipeline}
            aatStatus={cachedAatStatus}
            onJumpToAatDesk={() => {
              setActiveTab("aat");
              setAatDeskRequestNonce((n) => n + 1);
            }}
            onJumpToTools={(section) => setActiveTab(section)}
          />
        </Suspense>
      )}

      {mobileMarketSheetOpen && (
        <Suspense fallback={null}>
          <MobileQuickMarketSheet
            open={mobileMarketSheetOpen}
            onClose={() => setMobileMarketSheetOpen(false)}
            symbols={config.symbols}
            selectedSymbol={selectedSymbol}
            onSelectSymbol={setSelectedSymbol}
            timeframes={profileInfo.timeframes}
            selectedTimeframe={selectedTimeframe}
            onSelectTimeframe={setSelectedTimeframe}
            watchlistRows={watchlistRows}
            scanning={scanning}
            onRefresh={() => void handleFullMobileRefresh()}
            lang={lang}
          />
        </Suspense>
      )}

      {mobileNavOpen && (
        <Suspense fallback={null}>
          <MobileWorkspaceSheet
            open={mobileNavOpen}
            onClose={() => setMobileNavOpen(false)}
            activeTab={activeTab}
            uiMode={uiMode}
            onChangeUiMode={handleChangeUiMode}
            lang={lang}
            onToggleLang={() => setLang((l) => (l === "en" ? "fa" : "en"))}
            isAdmin={isAdmin}
            visibility={{
              aat: isModuleVisible("aat"),
              smc_macro: isModuleVisible("smc_macro"),
              ai_history: isModuleVisible("ai_history"),
              research: isModuleVisible("research"),
              fvg: isModuleVisible("fvg"),
              mirza: isModuleVisible("mirza"),
            }}
            onSelectTab={(tab) => selectTabSmoothly(tab)}
            onOpenAdmin={() => {
              setAdminInitialSection("overview");
              selectTabSmoothly("admin");
            }}
            onOpenTechDrawer={() => setIsTechDrawerOpen(true)}
            onOpenSettings={() => {
              setSettingsInitialTab("settings");
              setShowSettings(true);
            }}
            onSignOut={() => void handleSignOut()}
            authBusy={authBusy}
            themeId={activeThemeId}
            customPalette={activeCustomPalette}
            onSelectTheme={handleSelectTheme}
            onOpenCustomizeTheme={() => {
              handleSelectTheme("custom");
              setSettingsInitialTab("settings");
              setShowSettings(true);
            }}
            pwaUpdate={pwaUpdate}
            wakeLock={wakeLock}
          />
        </Suspense>
      )}

      <MobileBottomNav
        activeTab={activeTab}
        isToolsTabActive={isToolsTabActive}
        visibility={{
          overview: isModuleVisible("overview"),
          arena: isModuleVisible("arena"),
          fvg: isModuleVisible("fvg"),
          mirza: isModuleVisible("mirza"),
          aat: isModuleVisible("aat"),
          tools: firstVisibleToolsTab !== null,
        }}
        firstVisibleToolsTab={firstVisibleToolsTab}
        hasAppUpdate={pwaUpdate.updateAvailable}
        wakeLockActive={wakeLock.active}
        lang={lang}
        onSelectTab={(tab) => {
          selectTabSmoothly(tab);
          setMobileNavOpen(false);
        }}
        onOpenMoreMenu={() => setMobileNavOpen(true)}
      />

      <OfflineIndicator lang={lang} />
    </div>
  );
};

export default App;
