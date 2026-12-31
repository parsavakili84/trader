import React, { useState } from "react";
import {
  ArrowDownToLine,
  CheckCircle2,
  Download,
  RefreshCw,
  RotateCcw,
  Share,
  WifiOff,
  X,
} from "lucide-react";
import type { PwaUpdateState } from "../lib/usePwaUpdate";
import { useOnlineStatus, usePWAInstall } from "../lib/usePWAInstall";

type UiLang = "fa" | "en";

interface PwaUpdateBannerProps {
  update: PwaUpdateState;
  lang: UiLang;
  compact?: boolean;
}

export const PwaUpdateBanner: React.FC<PwaUpdateBannerProps> = ({
  update,
  lang,
  compact = false,
}) => {
  const isFa = lang === "fa";

  if (!update.updateAvailable || update.bannerDismissed) {
    return null;
  }

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="pwa-update-banner"
      dir={isFa ? "rtl" : "ltr"}
      className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border border-rm-accent/60 bg-rm-surface text-rm-ink ${
        compact ? "px-3.5 py-2.5" : "px-4 py-3"
      }`}
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-rm-accent/40 bg-rm-accent/15 text-rm-accent">
          <ArrowDownToLine className="h-4 w-4" />
        </div>
        <div className="min-w-0">
          <div className="text-xs sm:text-sm font-semibold text-rm-ink">
            {isFa
              ? "نسخه جدید رادار مارکت آماده است"
              : "A new version of Radar Market is ready"}
          </div>
          <div className="text-[11px] text-rm-muted">
            {isFa
              ? "برای دریافت آخرین تغییرات و پاکسازی کامل کش قدیمی، برنامه را بروزرسانی کنید."
              : "Update now to clear cached files and load the latest release."}
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={() => void update.applyUpdate({ forceClearCache: true })}
          disabled={update.updating}
          data-testid="pwa-update-now-btn"
          className="inline-flex items-center gap-1.5 rounded-md bg-rm-accent px-3.5 py-1.5 text-xs font-semibold text-rm-accent-contrast hover:bg-rm-accent-hover disabled:opacity-60 whitespace-nowrap transition-colors"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${update.updating ? "animate-spin" : ""}`} />
          <span>
            {update.updating
              ? isFa
                ? "در حال بروزرسانی..."
                : "Updating..."
              : isFa
                ? "بروزرسانی برنامه"
                : "Update Now"}
          </span>
        </button>

        {!update.updating && (
          <button
            type="button"
            onClick={update.dismissBanner}
            aria-label={isFa ? "بستن اعلان بروزرسانی" : "Dismiss update banner"}
            className="rounded-md p-1.5 text-rm-muted hover:bg-rm-elevated hover:text-rm-ink transition-colors"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  );
};

interface PwaHeaderUpdateButtonProps {
  update: PwaUpdateState;
  lang: UiLang;
}

export const PwaHeaderUpdateButton: React.FC<PwaHeaderUpdateButtonProps> = ({
  update,
  lang,
}) => {
  const isFa = lang === "fa";
  const [recentUpToDate, setRecentUpToDate] = useState(false);

  // Always show when an update is ready OR when running as an installed Web App (PWA)
  if (!update.updateAvailable && !update.isStandalonePwa) {
    return null;
  }

  const handleClick = async () => {
    if (update.updateAvailable) {
      await update.applyUpdate({ forceClearCache: true });
      return;
    }
    const status = await update.checkForUpdate();
    if (status === "up-to-date") {
      setRecentUpToDate(true);
      window.setTimeout(() => setRecentUpToDate(false), 3500);
    }
  };

  return (
    <button
      type="button"
      onClick={() => void handleClick()}
      disabled={update.updating || update.checkingUpdate}
      data-testid="pwa-header-update-btn"
      title={
        update.updateAvailable
          ? isFa
            ? "نصب نسخه جدید و پاکسازی کش"
            : "Install new version & clear cache"
          : isFa
            ? "بررسی وجود نسخه جدید وب‌اپلیکیشن"
            : "Check for Web App updates"
      }
      className={`inline-flex items-center gap-1 sm:gap-1.5 rounded-md border px-2 sm:px-2.5 min-h-[34px] text-[11px] sm:text-xs font-medium whitespace-nowrap shrink-0 transition-colors disabled:opacity-60 ${
        update.updateAvailable
          ? "border-rm-jade/60 bg-rm-jade/15 text-rm-jade-ink hover:bg-rm-jade/25"
          : recentUpToDate
            ? "border-rm-jade/40 bg-rm-surface text-rm-jade"
            : "border-rm-border bg-rm-surface text-rm-body hover:border-rm-accent/60 hover:text-rm-ink"
      }`}
    >
      {update.updating || update.checkingUpdate ? (
        <RefreshCw className="h-3.5 w-3.5 animate-spin" />
      ) : update.updateAvailable ? (
        <ArrowDownToLine className="h-3.5 w-3.5" />
      ) : recentUpToDate ? (
        <CheckCircle2 className="h-3.5 w-3.5" />
      ) : (
        <ArrowDownToLine className="h-3.5 w-3.5 text-rm-accent" />
      )}
      <span>
        {update.updating
          ? isFa
            ? "در حال آپدیت..."
            : "Updating..."
          : update.checkingUpdate
            ? isFa
              ? "بررسی نسخه..."
              : "Checking..."
            : update.updateAvailable
              ? isFa
                ? "آپدیت جدید"
                : "Update Ready"
              : recentUpToDate
                ? isFa
                  ? "به‌روز است"
                  : "Up to date"
                : isFa
                  ? "آپدیت برنامه"
                  : "App Update"}
      </span>
    </button>
  );
};

interface PwaSidebarActionsProps {
  update: PwaUpdateState;
  lang: UiLang;
  onActionDone?: () => void;
}

export const PwaSidebarActions: React.FC<PwaSidebarActionsProps> = ({
  update,
  lang,
  onActionDone,
}) => {
  const isFa = lang === "fa";
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIosGuide, setShowIosGuide] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const handleCheckOrApply = async () => {
    if (update.updateAvailable) {
      await update.applyUpdate({ forceClearCache: true });
      return;
    }
    setStatusMessage(null);
    const res = await update.checkForUpdate();
    if (res === "up-to-date") {
      setStatusMessage(isFa ? "برنامه روی آخرین نسخه است" : "You are on the latest version");
      window.setTimeout(() => setStatusMessage(null), 4000);
    } else if (res === "update-available") {
      setStatusMessage(isFa ? "نسخه جدید پیدا شد — آماده نصب" : "New version found — ready");
    } else {
      setStatusMessage(isFa ? "خطا در بررسی نسخه" : "Update check failed");
      window.setTimeout(() => setStatusMessage(null), 4000);
    }
  };

  const handleInstallClick = async () => {
    if (isIOS) {
      setShowIosGuide(true);
      return;
    }
    const accepted = await install();
    if (accepted) {
      onActionDone?.();
    }
  };

  return (
    <div className="space-y-1.5">
      {/* Update / Cache Refresh Row */}
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => void handleCheckOrApply()}
          disabled={update.checkingUpdate || update.updating}
          data-testid="pwa-sidebar-update-btn"
          className={`flex-1 min-w-0 inline-flex items-center justify-between gap-1.5 rounded-md border px-2.5 py-2 text-xs font-medium whitespace-nowrap transition-colors disabled:opacity-60 ${
            update.updateAvailable
              ? "border-rm-jade/60 bg-rm-jade/15 text-rm-jade-ink hover:bg-rm-jade/25"
              : "border-rm-border bg-rm-elevated text-rm-ink hover:border-rm-accent/60 hover:text-rm-accent-hover"
          }`}
        >
          <span className="inline-flex items-center gap-2 min-w-0">
            {update.updating || update.checkingUpdate ? (
              <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin text-rm-accent" />
            ) : (
              <ArrowDownToLine
                className={`h-3.5 w-3.5 shrink-0 ${
                  update.updateAvailable ? "text-rm-jade" : "text-rm-accent"
                }`}
              />
            )}
            <span className="truncate">
              {update.updating
                ? isFa
                  ? "در حال بروزرسانی..."
                  : "Updating..."
                : update.checkingUpdate
                  ? isFa
                    ? "بررسی نسخه جدید..."
                    : "Checking..."
                  : update.updateAvailable
                    ? isFa
                      ? "نصب نسخه جدید"
                      : "Install Update"
                    : isFa
                      ? "بررسی آپدیت برنامه"
                      : "Check for Update"}
            </span>
          </span>
          {update.updateAvailable && (
            <span className="rounded bg-rm-jade px-1.5 py-0.5 text-[10px] font-bold text-rm-accent-contrast shrink-0">
              {isFa ? "جدید" : "NEW"}
            </span>
          )}
        </button>

        {/* Force Clear Cache & Hard Reload Button (always available for stubborn PWA caches) */}
        <button
          type="button"
          onClick={() => void update.applyUpdate({ forceClearCache: true })}
          disabled={update.updating}
          data-testid="pwa-force-clear-cache-btn"
          title={
            isFa
              ? "پاکسازی کش و بارگذاری مجدد کامل"
              : "Clear cache & force reload latest version"
          }
          aria-label={
            isFa
              ? "پاکسازی کش و بارگذاری مجدد کامل"
              : "Clear cache & force reload latest version"
          }
          className="inline-flex items-center justify-center rounded-md border border-rm-border bg-rm-surface p-2 text-rm-muted hover:border-rm-accent/60 hover:text-rm-ink disabled:opacity-50 transition-colors shrink-0"
        >
          <RotateCcw className={`h-3.5 w-3.5 ${update.updating ? "animate-spin" : ""}`} />
        </button>
      </div>

      {statusMessage && (
        <div
          data-testid="pwa-update-status-msg"
          className="px-1 text-[10.5px] text-rm-muted flex items-center justify-between gap-2"
        >
          <span className="truncate">{statusMessage}</span>
          <span dir="ltr" className="font-mono text-[9.5px] text-rm-subtle shrink-0">
            {update.currentBuildId.slice(0, 12)}
          </span>
        </div>
      )}

      {/* In-App Install Web App Button (auto-hides once installed in standalone mode) */}
      {!isInstalled && (isInstallable || isIOS) && (
        <button
          type="button"
          onClick={() => void handleInstallClick()}
          data-testid="pwa-install-btn"
          className="w-full inline-flex items-center justify-between rounded-md border border-rm-accent/45 bg-rm-accent/10 px-3 py-2 text-xs font-medium text-rm-accent hover:bg-rm-accent/20 whitespace-nowrap transition-colors"
        >
          <span className="inline-flex items-center gap-2">
            <Download className="h-3.5 w-3.5 shrink-0" />
            <span>{isFa ? "نصب نسخه وب‌اپلیکیشن" : "Install Web App"}</span>
          </span>
          <span className="text-[10px] font-mono opacity-80">PWA</span>
        </button>
      )}

      {/* iOS Safari Add to Home Screen Modal */}
      {showIosGuide && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          onClick={() => setShowIosGuide(false)}
        >
          <div
            dir={isFa ? "rtl" : "ltr"}
            className="w-full max-w-sm rounded-xl border border-rm-border bg-rm-surface p-5 space-y-3 text-rm-ink"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">
                {isFa ? "نصب وب‌اپلیکیشن روی iPhone / iPad" : "Install on iPhone / iPad"}
              </h3>
              <button
                type="button"
                onClick={() => setShowIosGuide(false)}
                className="rounded-md p-1 text-rm-muted hover:text-rm-ink"
                aria-label={isFa ? "بستن" : "Close"}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <ol className="space-y-2 text-xs text-rm-body leading-relaxed list-decimal list-inside">
              <li>
                {isFa ? (
                  <>
                    در پایین مرورگر Safari دکمه اشتراک‌گذاری (
                    <Share className="inline h-3.5 w-3.5 text-rm-accent mx-0.5" />) را بزنید.
                  </>
                ) : (
                  <>
                    Tap the Share button (
                    <Share className="inline h-3.5 w-3.5 text-rm-accent mx-0.5" />) in Safari.
                  </>
                )}
              </li>
              <li>
                {isFa
                  ? "گزینه «Add to Home Screen» (افزودن به صفحه اصلی) را انتخاب کنید."
                  : 'Select "Add to Home Screen".'}
              </li>
              <li>
                {isFa
                  ? "در بالا روی «Add» بزنید تا رادار مارکت مثل اپلیکیشن باز شود."
                  : 'Tap "Add" to launch Radar Market as a standalone app.'}
              </li>
            </ol>
            <button
              type="button"
              onClick={() => setShowIosGuide(false)}
              className="w-full rounded-md bg-rm-accent py-2 text-xs font-semibold text-rm-accent-contrast hover:bg-rm-accent-hover transition-colors"
            >
              {isFa ? "متوجه شدم" : "Got it"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

interface OfflineIndicatorProps {
  lang: UiLang;
}

export const OfflineIndicator: React.FC<OfflineIndicatorProps> = ({ lang }) => {
  const isOnline = useOnlineStatus();
  const isFa = lang === "fa";

  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="pwa-offline-indicator"
      dir={isFa ? "rtl" : "ltr"}
      className="fixed bottom-[calc(4.25rem+env(safe-area-inset-bottom,0px))] lg:bottom-4 start-3 sm:start-4 z-50 flex items-center gap-2 rounded-lg border border-rm-amber/50 bg-rm-surface px-3 py-2 text-xs font-medium text-rm-amber shadow-lg"
    >
      <WifiOff className="h-3.5 w-3.5 shrink-0" />
      <span>
        {isFa
          ? "اتصال اینترنت قطع است — نمایش حالت آفلاین"
          : "You are offline — showing cached view"}
      </span>
    </div>
  );
};

const INSTALL_BANNER_DISMISS_KEY = "radar_market_pwa_install_banner_dismissed_v1";

interface PwaMobileInstallBannerProps {
  lang: UiLang;
}

export const PwaMobileInstallBanner: React.FC<PwaMobileInstallBannerProps> = ({
  lang,
}) => {
  const isFa = lang === "fa";
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [dismissed, setDismissed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(INSTALL_BANNER_DISMISS_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [showIosGuide, setShowIosGuide] = useState(false);

  if (isInstalled || dismissed || (!isInstallable && !isIOS)) {
    return null;
  }

  const handleDismiss = () => {
    setDismissed(true);
    try {
      window.localStorage.setItem(INSTALL_BANNER_DISMISS_KEY, "1");
    } catch {
      // ignore
    }
  };

  const handleInstall = async () => {
    if (isIOS) {
      setShowIosGuide(true);
      return;
    }
    const accepted = await install();
    if (accepted) {
      setDismissed(true);
    }
  };

  return (
    <>
      <div
        dir={isFa ? "rtl" : "ltr"}
        data-testid="pwa-mobile-install-banner"
        className="lg:hidden flex items-center justify-between gap-2.5 rounded-xl border border-rm-accent/45 bg-rm-surface px-3 py-2.5 text-rm-ink"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-rm-accent/35 bg-rm-accent/12 text-rm-accent">
            <Download className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <div className="text-xs font-semibold text-rm-ink truncate">
              {isFa ? "نصب اپلیکیشن رادار مارکت" : "Install Radar Market App"}
            </div>
            <div className="text-[11px] text-rm-muted truncate">
              {isFa
                ? "اجرای تمام‌صفحه، سریع‌تر و دسترسی آفلاین"
                : "Fullscreen app experience with offline access"}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => void handleInstall()}
            data-testid="pwa-mobile-banner-install-btn"
            className="min-h-[36px] rounded-lg bg-rm-accent px-3 text-xs font-semibold text-rm-accent-contrast hover:bg-rm-accent-hover active:scale-95 transition-transform whitespace-nowrap"
          >
            {isFa ? "نصب" : "Install"}
          </button>
          <button
            type="button"
            onClick={handleDismiss}
            aria-label={isFa ? "بستن پیشنهاد نصب" : "Dismiss install banner"}
            className="inline-flex items-center justify-center min-h-[36px] min-w-[36px] rounded-lg text-rm-muted hover:text-rm-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {showIosGuide && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/70 p-3 sm:p-4"
          onClick={() => setShowIosGuide(false)}
        >
          <div
            dir={isFa ? "rtl" : "ltr"}
            className="w-full max-w-sm rounded-3xl sm:rounded-xl border border-rm-border bg-rm-surface p-5 space-y-3 text-rm-ink pb-safe"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">
                {isFa ? "نصب روی آیفون و آیپد (Safari)" : "Install on iPhone / iPad (Safari)"}
              </h3>
              <button
                type="button"
                onClick={() => setShowIosGuide(false)}
                className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-xl text-rm-muted hover:text-rm-ink"
                aria-label={isFa ? "بستن" : "Close"}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <ol className="space-y-2 text-xs text-rm-body leading-relaxed list-decimal list-inside">
              <li>
                {isFa ? (
                  <>
                    دکمه اشتراک‌گذاری پایین Safari (
                    <Share className="inline h-3.5 w-3.5 text-rm-accent mx-0.5" />) را لمس کنید.
                  </>
                ) : (
                  <>
                    Tap the Share button (
                    <Share className="inline h-3.5 w-3.5 text-rm-accent mx-0.5" />) in Safari.
                  </>
                )}
              </li>
              <li>
                {isFa
                  ? "گزینه «Add to Home Screen» (افزودن به صفحه اصلی) را انتخاب کنید."
                  : 'Select "Add to Home Screen".'}
              </li>
              <li>
                {isFa
                  ? "روی «Add» بزنید تا برنامه با آیکون اختصاصی و حالت تمام‌صفحه اجرا شود."
                  : 'Tap "Add" to launch Radar Market as a standalone app.'}
              </li>
            </ol>
            <button
              type="button"
              onClick={() => setShowIosGuide(false)}
              className="w-full min-h-[44px] rounded-xl bg-rm-accent text-xs font-semibold text-rm-accent-contrast hover:bg-rm-accent-hover transition-colors"
            >
              {isFa ? "متوجه شدم" : "Got it"}
            </button>
          </div>
        </div>
      )}
    </>
  );
};
