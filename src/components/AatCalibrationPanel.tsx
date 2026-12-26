import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Award,
  CheckCircle2,
  Cpu,
  RotateCcw,
  Save,
  ShieldCheck,
  Sliders,
  Trophy,
} from "lucide-react";
import {
  DEFAULT_AAT_LEARNING_CALIBRATION,
  type AatEnsembleWeightMode,
  type AatLearningCalibrationConfig,
  type AatLearningControlMode,
  type AatStatusPayload,
} from "../aat/types";
import { promoteAatChallenger, resetAatDrift, updateAatSettings } from "../lib/aatApi";
import { fetchArenaState } from "../lib/arenaApi";
import type { ArenaStatePayload } from "../quant/arenaTypes";

export interface AatCalibrationPanelProps {
  status: AatStatusPayload;
  lang: "en" | "fa";
  onStatusChange: (nextStatus: AatStatusPayload) => void;
  onOpenArena?: () => void;
}

function cloneCalibration(src?: Partial<AatLearningCalibrationConfig>): AatLearningCalibrationConfig {
  const d = DEFAULT_AAT_LEARNING_CALIBRATION;
  return {
    ...d,
    ...src,
    manualEnsembleWeights: {
      mlp: src?.manualEnsembleWeights?.mlp ?? d.manualEnsembleWeights.mlp,
      sgd: src?.manualEnsembleWeights?.sgd ?? d.manualEnsembleWeights.sgd,
      strategy: src?.manualEnsembleWeights?.strategy ?? d.manualEnsembleWeights.strategy,
    },
  };
}

function fmtUsd(v: number): string {
  const n = Number.isFinite(v) ? v : 0;
  return `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export const AatCalibrationPanel: React.FC<AatCalibrationPanelProps> = ({
  status,
  lang,
  onStatusChange,
  onOpenArena,
}) => {
  const isFa = lang === "fa";

  const persistedCalibration = useMemo(
    () => cloneCalibration(status.config.learningCalibration),
    [status.config.learningCalibration]
  );

  const [draft, setDraft] = useState<AatLearningCalibrationConfig>(() => persistedCalibration);
  const [busy, setBusy] = useState(false);
  const [promoting, setPromoting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [arena, setArena] = useState<ArenaStatePayload | null>(null);
  const [arenaLoading, setArenaLoading] = useState(true);

  const isDirty = useMemo(
    () => JSON.stringify(draft) !== JSON.stringify(persistedCalibration),
    [draft, persistedCalibration]
  );

  useEffect(() => {
    setDraft(persistedCalibration);
  }, [persistedCalibration]);

  const loadArenaStandings = useCallback(async () => {
    setArenaLoading(true);
    try {
      const state = await fetchArenaState();
      setArena(state);
    } catch {
      setArena(null);
    } finally {
      setArenaLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadArenaStandings();
  }, [loadArenaStandings, status.lastCycleAtUtc]);

  const aatArenaSummary = useMemo(() => {
    if (!arena || !arena.agents.length) return null;
    const sorted = [...arena.agents].sort((a, b) => b.fitnessScore - a.fitnessScore);
    const rankIdx = sorted.findIndex((a) => a.id === "agent_aat_calibrated");
    if (rankIdx < 0) return null;
    return {
      rank: rankIdx + 1,
      totalContenders: sorted.length,
      agent: sorted[rankIdx],
      generation: arena.generation,
      totalTicks: arena.totalTicks,
    };
  }, [arena]);

  const validationError = useMemo(() => {
    if (draft.psiResumeThreshold > draft.psiPauseThreshold) {
      return isFa
        ? "آستانه ادامه یادگیری (PSI Resume) نباید بزرگ‌تر از آستانه توقف (PSI Pause) باشد."
        : "PSI Resume threshold cannot exceed PSI Pause threshold.";
    }
    if (draft.metaLabelSoftPsiThreshold > draft.metaLabelHardPsiThreshold) {
      return isFa
        ? "آستانه نرم PSI در Meta-Label نباید از آستانه سخت بزرگ‌تر باشد."
        : "Meta-Label soft PSI threshold cannot exceed hard PSI threshold.";
    }
    if (draft.sellScoreThreshold >= draft.buyScoreThreshold) {
      return isFa
        ? "آستانه فروش باید کوچک‌تر از آستانه خرید باشد."
        : "Sell score threshold must be lower than Buy score threshold.";
    }
    const weightSum =
      Math.max(0, draft.manualEnsembleWeights.mlp) +
      Math.max(0, draft.manualEnsembleWeights.sgd) +
      Math.max(0, draft.manualEnsembleWeights.strategy);
    if (draft.ensembleWeightMode === "MANUAL" && weightSum <= 0) {
      return isFa
        ? "مجموع وزن‌های دستی Ensemble باید بزرگ‌تر از صفر باشد."
        : "Manual ensemble weights must sum to greater than zero.";
    }
    return null;
  }, [draft, isFa]);

  const normalizedWeights = useMemo(() => {
    const m = Math.max(0, draft.manualEnsembleWeights.mlp);
    const s = Math.max(0, draft.manualEnsembleWeights.sgd);
    const st = Math.max(0, draft.manualEnsembleWeights.strategy);
    const sum = m + s + st;
    if (sum <= 0) return { mlp: 40, sgd: 25, strategy: 35 };
    return {
      mlp: Math.round((m / sum) * 100),
      sgd: Math.round((s / sum) * 100),
      strategy: Math.round((st / sum) * 100),
    };
  }, [draft.manualEnsembleWeights]);

  const updateNum = <K extends keyof AatLearningCalibrationConfig>(
    key: K,
    raw: string,
    fallback: number
  ) => {
    const parsed = Number(raw);
    setDraft((prev) => ({
      ...prev,
      [key]: Number.isFinite(parsed) ? parsed : fallback,
    }));
  };

  const updateWeight = (key: "mlp" | "sgd" | "strategy", raw: string) => {
    const parsed = Number(raw);
    setDraft((prev) => ({
      ...prev,
      manualEnsembleWeights: {
        ...prev.manualEnsembleWeights,
        [key]: Number.isFinite(parsed) ? Math.max(0, parsed) : 0,
      },
    }));
  };

  const handleSave = async () => {
    if (validationError) {
      setError(validationError);
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const next = await updateAatSettings({ learningCalibration: draft });
      onStatusChange(next);
      setNotice(
        isFa
          ? "تنظیمات کالیبراسیون و کنترل یادگیری با موفقیت روی سرور ذخیره و اعمال شد."
          : "Calibration and learning controls saved and applied on server."
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save calibration.");
    } finally {
      setBusy(false);
    }
  };

  const handleResetGroup = (
    group: "drift" | "nn" | "risk" | "ensemble" | "all"
  ) => {
    const d = DEFAULT_AAT_LEARNING_CALIBRATION;
    setNotice(null);
    setError(null);
    if (group === "all") {
      setDraft(cloneCalibration(d));
      return;
    }
    if (group === "drift") {
      setDraft((prev) => ({
        ...prev,
        learningControlMode: d.learningControlMode,
        manualLearningEnabled: d.manualLearningEnabled,
        autoPauseOnDriftEnabled: d.autoPauseOnDriftEnabled,
        psiPauseThreshold: d.psiPauseThreshold,
        psiResumeThreshold: d.psiResumeThreshold,
        psiRefWindowBars: d.psiRefWindowBars,
        psiCurWindowBars: d.psiCurWindowBars,
        psiBins: d.psiBins,
      }));
    } else if (group === "nn") {
      setDraft((prev) => ({
        ...prev,
        mlpChampionLr: d.mlpChampionLr,
        mlpChallengerLr: d.mlpChallengerLr,
        mlpL2Reg: d.mlpL2Reg,
        mlpMaxIterations: d.mlpMaxIterations,
        mlpBatchSize: d.mlpBatchSize,
        sgdLr: d.sgdLr,
        sgdL2Reg: d.sgdL2Reg,
        banditAlpha: d.banditAlpha,
        directionNeutralBand: d.directionNeutralBand,
      }));
    } else if (group === "risk") {
      setDraft((prev) => ({
        ...prev,
        metaLabelAcceptThreshold: d.metaLabelAcceptThreshold,
        metaLabelMinNetEdgeBps: d.metaLabelMinNetEdgeBps,
        metaLabelSoftPsiThreshold: d.metaLabelSoftPsiThreshold,
        metaLabelHardPsiThreshold: d.metaLabelHardPsiThreshold,
        metaLabelMaxEceThreshold: d.metaLabelMaxEceThreshold,
        croDriftVetoEnabled: d.croDriftVetoEnabled,
        croDriftVetoThreshold: d.croDriftVetoThreshold,
        criticDriftWarningThreshold: d.criticDriftWarningThreshold,
        croMaxFomoAtr: d.croMaxFomoAtr,
        croMaxCriticObjections: d.croMaxCriticObjections,
        portfolioHeatLimitPct: d.portfolioHeatLimitPct,
      }));
    } else if (group === "ensemble") {
      setDraft((prev) => ({
        ...prev,
        ensembleWeightMode: d.ensembleWeightMode,
        manualEnsembleWeights: { ...d.manualEnsembleWeights },
        buyScoreThreshold: d.buyScoreThreshold,
        sellScoreThreshold: d.sellScoreThreshold,
        reduceScoreThreshold: d.reduceScoreThreshold,
        rewardCorrectDirBonus: d.rewardCorrectDirBonus,
        rewardWrongDirPenalty: d.rewardWrongDirPenalty,
        rewardAbsErrorMultiplier: d.rewardAbsErrorMultiplier,
        challengerPromotionMinResolved: d.challengerPromotionMinResolved,
        challengerPromotionMinBrierGain: d.challengerPromotionMinBrierGain,
        challengerPromotionMaxEce: d.challengerPromotionMaxEce,
      }));
    }
  };

  const handlePromoteChallenger = async (forceManual: boolean) => {
    setPromoting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await promoteAatChallenger(forceManual);
      onStatusChange(res.status);
      setNotice(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Promotion failed.");
    } finally {
      setPromoting(false);
    }
  };

  const modeOptions: Array<{
    id: AatLearningControlMode;
    labelFa: string;
    labelEn: string;
    descFa: string;
    descEn: string;
  }> = [
    {
      id: "MANUAL",
      labelFa: "کنترل دستی کامل",
      labelEn: "Manual Control",
      descFa: "توقف خودکار درفت کاملاً غیرفعال است؛ یادگیری فقط با کلید روشن/خاموش شما کنترل می‌شود.",
      descEn: "Disables automatic drift pauses; learning follows your explicit ON/OFF switch.",
    },
    {
      id: "AUTO_CALIBRATED",
      labelFa: "خودکار با پارامترهای من",
      labelEn: "Auto (Calibrated)",
      descFa: "توقف/ادامه خودکار بر اساس آستانه‌ها و پنجره‌های PSI که خودتان تنظیم کرده‌اید.",
      descEn: "Automatic pause/resume using your custom PSI thresholds and rolling windows.",
    },
    {
      id: "AUTO_DEFAULT",
      labelFa: "خودکار استاندارد",
      labelEn: "Auto (Default)",
      descFa: "قوانین پیش‌فرض محافظه‌کارانه سیستم برای توقف موقت هنگام تغییر شدید بازار.",
      descEn: "Standard conservative safety defaults for auto-pausing on regime shift.",
    },
  ];

  const driftPsi = status.driftPsi ?? 0;
  const resolvedCount = status.activeChampion?.resolvedPredictions ?? 0;
  const eceVal = status.analytics.calibrationError ?? 0;

  return (
    <div className="space-y-4" data-testid="aat-calibration-panel">
      {/* Live AI Trading Arena Contender Strip */}
      <section className="rounded-lg border border-rm-border bg-rm-surface p-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Trophy className="h-4 w-4 text-rm-accent shrink-0" />
            <h3 className="text-sm font-semibold text-rm-ink">
              {isFa
                ? "رقابت سیستم کالیبره‌شده شما در آرنای هوش مصنوعی"
                : "Your Calibrated AAT System in AI Trading Arena"}
            </h3>
          </div>
          {arenaLoading ? (
            <p className="text-xs text-rm-muted">
              {isFa ? "در حال دریافت جایگاه فعلی از آرنا..." : "Loading live Arena standing..."}
            </p>
          ) : aatArenaSummary ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-rm-body">
              <span className="font-mono tabular-nums text-rm-accent font-semibold">
                {isFa ? `رتبه #${aatArenaSummary.rank} از ${aatArenaSummary.totalContenders}` : `Rank #${aatArenaSummary.rank} of ${aatArenaSummary.totalContenders}`}
              </span>
              <span aria-hidden="true" className="text-rm-subtle">·</span>
              <span dir="ltr" className="font-mono tabular-nums text-rm-ink">
                {fmtUsd(aatArenaSummary.agent.equityUsd)}
              </span>
              <span aria-hidden="true" className="text-rm-subtle">·</span>
              <span
                dir="ltr"
                className={`font-mono tabular-nums font-medium ${
                  aatArenaSummary.agent.returnPct >= 0 ? "text-rm-jade-ink" : "text-rm-crimson-ink"
                }`}
              >
                {aatArenaSummary.agent.returnPct >= 0 ? "+" : ""}
                {aatArenaSummary.agent.returnPct.toFixed(2)}%
              </span>
              <span aria-hidden="true" className="text-rm-subtle">·</span>
              <span className="font-mono tabular-nums text-rm-muted">
                {isFa ? (
                  <>
                    <span dir="ltr" className="inline-block">{aatArenaSummary.agent.totalTrades}</span> معامله · نرخ برد{" "}
                    <span dir="ltr" className="inline-block">{aatArenaSummary.agent.winRatePct.toFixed(0)}%</span>
                  </>
                ) : (
                  <span dir="ltr" className="inline-block">
                    {aatArenaSummary.agent.totalTrades} trades · {aatArenaSummary.agent.winRatePct.toFixed(0)}% win
                  </span>
                )}
              </span>
              {aatArenaSummary.agent.isChampion && (
                <>
                  <span aria-hidden="true" className="text-rm-subtle">·</span>
                  <span className="text-rm-jade-ink font-medium">
                    {isFa ? "قهرمان فعلی آرنا" : "Current Arena Champion"}
                  </span>
                </>
              )}
            </div>
          ) : (
            <p className="text-xs text-rm-muted">
              {isFa
                ? "نتیجه نهایی تنظیمات شما همزمان به عنوان رقیب ۵ام در آرنا با ۴ هوش مصنوعی دیگر رقابت می‌کند."
                : "Your calibrated AAT pipeline competes live as the 5th contender against the 4 neural RL agents."}
            </p>
          )}
        </div>

        {onOpenArena && (
          <button
            type="button"
            onClick={onOpenArena}
            data-testid="aat-open-arena-btn"
            className="inline-flex items-center gap-1.5 rounded-md border border-rm-border bg-rm-header px-3.5 py-2 text-xs font-medium text-rm-ink hover:border-rm-accent/60 hover:text-rm-accent-hover whitespace-nowrap shrink-0 transition-colors"
          >
            <span>{isFa ? "مشاهده در آرنا" : "View in Arena"}</span>
            <ArrowUpRight className="h-3.5 w-3.5" />
          </button>
        )}
      </section>

      {/* Primary Learning Control Mode Selector + Live Telemetry */}
      <section className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between border-b border-rm-border/80 pb-3">
          <div>
            <h3 className="text-sm font-semibold text-rm-ink flex items-center gap-2">
              <Sliders className="h-4 w-4 text-rm-accent shrink-0" />
              <span>
                {isFa ? "حالت کنترل یادگیری و کالیبراسیون" : "Learning Control Mode & Live State"}
              </span>
            </h3>
            <p className="text-xs text-rm-muted mt-0.5">
              {isFa
                ? "تعیین کنید توقف یا ادامه یادگیری کاملاً دستی باشد یا بر اساس آستانه‌های کالیبره‌شده خودتان."
                : "Choose full manual learning control, custom calibrated automation, or standard defaults."}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-mono tabular-nums">
            <span className={status.learningDegraded ? "text-rm-amber-ink font-semibold" : "text-rm-jade-ink font-semibold"}>
              {status.learningDegraded
                ? isFa ? "وضعیت: متوقف" : "Learning: PAUSED"
                : isFa ? "وضعیت: فعال" : "Learning: ACTIVE"}
            </span>
            <span aria-hidden="true" className="text-rm-subtle">·</span>
            <span className="text-rm-body">PSI {driftPsi.toFixed(3)}</span>
            <span aria-hidden="true" className="text-rm-subtle">·</span>
            <span className="text-rm-body">ECE {eceVal.toFixed(3)}</span>
            <span aria-hidden="true" className="text-rm-subtle">·</span>
            <span className="text-rm-muted">{resolvedCount} resolved</span>
          </div>
        </div>

        {resolvedCount < 10 && (
          <div className="rounded border border-rm-amber/30 bg-rm-amber/10 px-3 py-2 text-xs text-rm-amber-ink flex items-center justify-between gap-2">
            <span>
              {isFa
                ? `اخطار: نمونه کالیبراسیون کم (${resolvedCount}/10 پیش‌بینی حل‌شده).`
                : `Calibration sample low (${resolvedCount}/10 resolved predictions).`}
            </span>
          </div>
        )}

        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3" role="radiogroup" aria-label={isFa ? "حالت کنترل یادگیری" : "Learning control mode"}>
          {modeOptions.map((opt) => {
            const active = draft.learningControlMode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={active}
                data-testid={`cal-mode-${opt.id}`}
                onClick={() =>
                  setDraft((prev) => ({
                    ...prev,
                    learningControlMode: opt.id,
                  }))
                }
                className={`rounded-md border p-3 text-start transition-colors ${
                  active
                    ? "border-rm-accent bg-rm-elevated text-rm-ink"
                    : "border-rm-border bg-rm-canvas text-rm-body hover:border-rm-border-strong"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-rm-ink">
                    {isFa ? opt.labelFa : opt.labelEn}
                  </span>
                  {active && <CheckCircle2 className="h-3.5 w-3.5 text-rm-accent shrink-0" />}
                </div>
                <p className="mt-1 text-[11px] text-rm-muted leading-relaxed">
                  {isFa ? opt.descFa : opt.descEn}
                </p>
              </button>
            );
          })}
        </div>

        {draft.learningControlMode === "MANUAL" && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-rm-border bg-rm-canvas px-3.5 py-2.5">
            <div className="space-y-0.5">
              <div className="text-xs font-semibold text-rm-ink">
                {isFa ? "کلید دستی یادگیری آنلاین (Manual Learning Switch)" : "Manual Online Learning Switch"}
              </div>
              <p className="text-[11px] text-rm-muted">
                {isFa
                  ? "در حالت دستی، انحراف بازار (PSI) هرچقدر هم بالا باشد یادگیری متوقف نمی‌شود مگر خودتان آن را خاموش کنید."
                  : "When enabled in Manual mode, market shift (PSI) will never auto-pause online learning."}
              </p>
            </div>
            <button
              type="button"
              data-testid="cal-manual-learning-toggle"
              onClick={() =>
                setDraft((prev) => ({
                  ...prev,
                  manualLearningEnabled: !prev.manualLearningEnabled,
                }))
              }
              className={`rounded-md border px-3.5 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                draft.manualLearningEnabled
                  ? "border-rm-jade/50 bg-rm-jade/18 text-rm-jade-ink"
                  : "border-rm-crimson/50 bg-rm-crimson/15 text-rm-crimson-ink"
              }`}
            >
              {draft.manualLearningEnabled
                ? isFa ? "یادگیری روشن است (ON)" : "Learning ON"
                : isFa ? "یادگیری خاموش است (OFF)" : "Learning OFF"}
            </button>
          </div>
        )}

        {status.learningDegradedReason && (
          <div className="space-y-2 rounded-md border border-rm-amber/30 bg-rm-amber/10 p-3">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div className="text-xs text-rm-amber-ink">
                <span className="font-semibold">{isFa ? "دلیل وضعیت فعلی:" : "Current reason:"}</span>{" "}
                <span dir="ltr" className="font-mono">{status.learningDegradedReason}</span>
              </div>
              <button
                type="button"
                data-testid="cal-reset-drift-btn"
                onClick={async () => {
                  try {
                    const updated = await resetAatDrift();
                    onStatusChange(updated);
                  } catch (e) {
                    console.error(e);
                  }
                }}
                className="rounded border border-rm-amber/50 bg-rm-elevated px-2.5 py-1 text-xs font-semibold text-rm-ink hover:border-rm-accent transition-colors whitespace-nowrap shrink-0"
              >
                {isFa ? "بازنشانی مبنا و ادامه یادگیری" : "Reset Drift Baseline & Resume"}
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Group 1: Drift & Learning Gate */}
      <section className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rm-border/80 pb-2.5">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-rm-accent shrink-0" />
            <h4 className="text-xs font-semibold text-rm-ink">
              {isFa
                ? "۱. آستانه‌های توقف یادگیری و انحراف بازار (PSI & Drift Gate)"
                : "1. Drift Detection & Learning Gate (PSI)"}
            </h4>
          </div>
          <button
            type="button"
            onClick={() => handleResetGroup("drift")}
            className="inline-flex items-center gap-1 text-[11px] text-rm-muted hover:text-rm-ink"
          >
            <RotateCcw className="h-3 w-3" />
            <span>{isFa ? "بازگردانی این بخش" : "Reset group"}</span>
          </button>
        </div>

        <label className="flex items-center gap-2 text-xs text-rm-body cursor-pointer">
          <input
            type="checkbox"
            checked={draft.autoPauseOnDriftEnabled}
            disabled={draft.learningControlMode !== "AUTO_CALIBRATED"}
            onChange={(e) =>
              setDraft((prev) => ({ ...prev, autoPauseOnDriftEnabled: e.target.checked }))
            }
            className="accent-rm-accent"
          />
          <span>
            {isFa
              ? "فعال بودن توقف خودکار بر اساس PSI در حالت «خودکار با پارامترهای من»"
              : "Enable automatic PSI drift pause in Auto (Calibrated) mode"}
          </span>
        </label>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5 text-xs">
          <label className="space-y-1">
            <span className="text-rm-muted block">{isFa ? "آستانه توقف PSI" : "PSI Pause Threshold"}</span>
            <input
              dir="ltr"
              type="number"
              step="0.01"
              min="0.05"
              max="2.0"
              data-testid="cal-psi-pause-input"
              value={draft.psiPauseThreshold}
              onChange={(e) => updateNum("psiPauseThreshold", e.target.value, 0.45)}
              className="w-full rounded border border-rm-border bg-rm-input px-2.5 py-1.5 font-mono tabular-nums text-rm-ink"
            />
          </label>
          <label className="space-y-1">
            <span className="text-rm-muted block">{isFa ? "آستانه ادامه PSI" : "PSI Resume Threshold"}</span>
            <input
              dir="ltr"
              type="number"
              step="0.01"
              min="0.01"
              max="1.9"
              data-testid="cal-psi-resume-input"
              value={draft.psiResumeThreshold}
              onChange={(e) => updateNum("psiResumeThreshold", e.target.value, 0.35)}
              className="w-full rounded border border-rm-border bg-rm-input px-2.5 py-1.5 font-mono tabular-nums text-rm-ink"
            />
          </label>
          <label className="space-y-1">
            <span className="text-rm-muted block">{isFa ? "پنجره مرجع (کندل)" : "Reference Window (bars)"}</span>
            <input
              dir="ltr"
              type="number"
              step="1"
              min="30"
              max="500"
              value={draft.psiRefWindowBars}
              onChange={(e) => updateNum("psiRefWindowBars", e.target.value, 120)}
              className="w-full rounded border border-rm-border bg-rm-input px-2.5 py-1.5 font-mono tabular-nums text-rm-ink"
            />
          </label>
          <label className="space-y-1">
            <span className="text-rm-muted block">{isFa ? "پنجره فعلی (کندل)" : "Current Window (bars)"}</span>
            <input
              dir="ltr"
              type="number"
              step="1"
              min="5"
              max="200"
              value={draft.psiCurWindowBars}
              onChange={(e) => updateNum("psiCurWindowBars", e.target.value, 20)}
              className="w-full rounded border border-rm-border bg-rm-input px-2.5 py-1.5 font-mono tabular-nums text-rm-ink"
            />
          </label>
          <label className="space-y-1">
            <span className="text-rm-muted block">{isFa ? "تعداد دسته‌های PSI" : "PSI Bins"}</span>
            <input
              dir="ltr"
              type="number"
              step="1"
              min="4"
              max="20"
              value={draft.psiBins}
              onChange={(e) => updateNum("psiBins", e.target.value, 8)}
              className="w-full rounded border border-rm-border bg-rm-input px-2.5 py-1.5 font-mono tabular-nums text-rm-ink"
            />
          </label>
        </div>
      </section>

      {/* Group 2: Neural Net, Online SGD & Bandit */}
      <section className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rm-border/80 pb-2.5">
          <div className="flex items-center gap-2">
            <Cpu className="h-4 w-4 text-rm-accent shrink-0" />
            <h4 className="text-xs font-semibold text-rm-ink">
              {isFa
                ? "۲. نرخ یادگیری شبکه عصبی (MLP)، SGD و Bandit"
                : "2. Neural Network (MLP), Online SGD & LinUCB Bandit"}
            </h4>
          </div>
          <button
            type="button"
            onClick={() => handleResetGroup("nn")}
            className="inline-flex items-center gap-1 text-[11px] text-rm-muted hover:text-rm-ink"
          >
            <RotateCcw className="h-3 w-3" />
            <span>{isFa ? "بازگردانی این بخش" : "Reset group"}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:grid-cols-5 text-xs">
          <label className="space-y-1">
            <span className="text-rm-muted block">{isFa ? "نرخ یادگیری قهرمان (MLP)" : "Champion MLP LR"}</span>
            <input
              dir="ltr"
              type="number"
              step="0.0005"
              min="0.0001"
              max="0.05"
              value={draft.mlpChampionLr}
              onChange={(e) => updateNum("mlpChampionLr", e.target.value, 0.0035)}
              className="w-full rounded border border-rm-border bg-rm-input px-2.5 py-1.5 font-mono tabular-nums text-rm-ink"
            />
          </label>
          <label className="space-y-1">
            <span className="text-rm-muted block">{isFa ? "نرخ یادگیری رقیب (MLP)" : "Challenger MLP LR"}</span>
            <input
              dir="ltr"
              type="number"
              step="0.0005"
              min="0.0001"
              max="0.05"
              value={draft.mlpChallengerLr}
              onChange={(e) => updateNum("mlpChallengerLr", e.target.value, 0.0045)}
              className="w-full rounded border border-rm-border bg-rm-input px-2.5 py-1.5 font-mono tabular-nums text-rm-ink"
            />
          </label>
          <label className="space-y-1">
            <span className="text-rm-muted block">{isFa ? "جریمه L2 شبکه عصبی" : "MLP L2 Regularization"}</span>
            <input
              dir="ltr"
              type="number"
              step="0.0001"
              min="0"
              max="0.01"
              value={draft.mlpL2Reg}
              onChange={(e) => updateNum("mlpL2Reg", e.target.value, 0.0001)}
              className="w-full rounded border border-rm-border bg-rm-input px-2.5 py-1.5 font-mono tabular-nums text-rm-ink"
            />
          </label>
          <label className="space-y-1">
            <span className="text-rm-muted block">{isFa ? "حداکثر تکرار آموزش" : "MLP Max Iterations"}</span>
            <input
              dir="ltr"
              type="number"
              step="1"
              min="1"
              max="12"
              value={draft.mlpMaxIterations}
              onChange={(e) => updateNum("mlpMaxIterations", e.target.value, 3)}
              className="w-full rounded border border-rm-border bg-rm-input px-2.5 py-1.5 font-mono tabular-nums text-rm-ink"
            />
          </label>
          <label className="space-y-1">
            <span className="text-rm-muted block">{isFa ? "اندازه دسته (Batch)" : "MLP Batch Size"}</span>
            <input
              dir="ltr"
              type="number"
              step="1"
              min="4"
              max="64"
              value={draft.mlpBatchSize}
              onChange={(e) => updateNum("mlpBatchSize", e.target.value, 16)}
              className="w-full rounded border border-rm-border bg-rm-input px-2.5 py-1.5 font-mono tabular-nums text-rm-ink"
            />
          </label>
          <label className="space-y-1">
            <span className="text-rm-muted block">{isFa ? "نرخ یادگیری SGD" : "SGD Learning Rate"}</span>
            <input
              dir="ltr"
              type="number"
              step="0.001"
              min="0.0005"
              max="0.1"
              value={draft.sgdLr}
              onChange={(e) => updateNum("sgdLr", e.target.value, 0.012)}
              className="w-full rounded border border-rm-border bg-rm-input px-2.5 py-1.5 font-mono tabular-nums text-rm-ink"
            />
          </label>
          <label className="space-y-1">
            <span className="text-rm-muted block">{isFa ? "جریمه L2 مدل SGD" : "SGD L2 Reg"}</span>
            <input
              dir="ltr"
              type="number"
              step="0.0005"
              min="0"
              max="0.05"
              value={draft.sgdL2Reg}
              onChange={(e) => updateNum("sgdL2Reg", e.target.value, 0.001)}
              className="w-full rounded border border-rm-border bg-rm-input px-2.5 py-1.5 font-mono tabular-nums text-rm-ink"
            />
          </label>
          <label className="space-y-1">
            <span className="text-rm-muted block">{isFa ? "کاوش Bandit (Alpha)" : "LinUCB Alpha"}</span>
            <input
              dir="ltr"
              type="number"
              step="0.05"
              min="0.05"
              max="2.0"
              value={draft.banditAlpha}
              onChange={(e) => updateNum("banditAlpha", e.target.value, 0.35)}
              className="w-full rounded border border-rm-border bg-rm-input px-2.5 py-1.5 font-mono tabular-nums text-rm-ink"
            />
          </label>
          <label className="space-y-1">
            <span className="text-rm-muted block">{isFa ? "باند خنثی جهت" : "Neutral Direction Band"}</span>
            <input
              dir="ltr"
              type="number"
              step="0.0005"
              min="0.0002"
              max="0.02"
              value={draft.directionNeutralBand}
              onChange={(e) => updateNum("directionNeutralBand", e.target.value, 0.0025)}
              className="w-full rounded border border-rm-border bg-rm-input px-2.5 py-1.5 font-mono tabular-nums text-rm-ink"
            />
          </label>
        </div>
      </section>

      {/* Group 3: Risk Council, CRO Veto & Meta-Labeling */}
      <section className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rm-border/80 pb-2.5">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-rm-accent shrink-0" />
            <h4 className="text-xs font-semibold text-rm-ink">
              {isFa
                ? "۳. هشدارهای ریسک (غیرمسدودکننده) و Meta-Labeling"
                : "3. Risk Advisories (Non-Blocking) & Meta-Labeling"}
            </h4>
          </div>
          <button
            type="button"
            onClick={() => handleResetGroup("risk")}
            className="inline-flex items-center gap-1 text-[11px] text-rm-muted hover:text-rm-ink"
          >
            <RotateCcw className="h-3 w-3" />
            <span>{isFa ? "بازگردانی این بخش" : "Reset group"}</span>
          </button>
        </div>

        <label className="flex items-center gap-2 text-xs text-rm-body cursor-pointer">
          <input
            type="checkbox"
            checked={draft.croDriftVetoEnabled}
            onChange={(e) =>
              setDraft((prev) => ({ ...prev, croDriftVetoEnabled: e.target.checked }))
            }
            className="accent-rm-accent"
          />
          <span>
            {isFa
              ? "نمایش هشدار ریسک (غیرمسدودکننده) هنگام بالا رفتن PSI بازار"
              : "Show non-blocking PSI drift risk advisory on entries"}
          </span>
        </label>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:grid-cols-5 text-xs">
          <label className="space-y-1">
            <span className="text-rm-muted block">{isFa ? "حداقل احتمال Meta-Label" : "Meta-Label Accept Prob"}</span>
            <input
              dir="ltr"
              type="number"
              step="0.01"
              min="0.35"
              max="0.85"
              value={draft.metaLabelAcceptThreshold}
              onChange={(e) => updateNum("metaLabelAcceptThreshold", e.target.value, 0.52)}
              className="w-full rounded border border-rm-border bg-rm-input px-2.5 py-1.5 font-mono tabular-nums text-rm-ink"
            />
          </label>
          <label className="space-y-1">
            <span className="text-rm-muted block">{isFa ? "حداقل لبه سود (bps)" : "Min Net Edge (bps)"}</span>
            <input
              dir="ltr"
              type="number"
              step="1"
              min="0"
              max="100"
              value={draft.metaLabelMinNetEdgeBps}
              onChange={(e) => updateNum("metaLabelMinNetEdgeBps", e.target.value, 10)}
              className="w-full rounded border border-rm-border bg-rm-input px-2.5 py-1.5 font-mono tabular-nums text-rm-ink"
            />
          </label>
          <label className="space-y-1">
            <span className="text-rm-muted block">{isFa ? "آستانه نرم PSI (Meta)" : "Meta Soft PSI"}</span>
            <input
              dir="ltr"
              type="number"
              step="0.01"
              min="0.05"
              max="1.5"
              value={draft.metaLabelSoftPsiThreshold}
              onChange={(e) => updateNum("metaLabelSoftPsiThreshold", e.target.value, 0.25)}
              className="w-full rounded border border-rm-border bg-rm-input px-2.5 py-1.5 font-mono tabular-nums text-rm-ink"
            />
          </label>
          <label className="space-y-1">
            <span className="text-rm-muted block">{isFa ? "آستانه سخت PSI (Meta)" : "Meta Hard PSI"}</span>
            <input
              dir="ltr"
              type="number"
              step="0.01"
              min="0.1"
              max="2.0"
              value={draft.metaLabelHardPsiThreshold}
              onChange={(e) => updateNum("metaLabelHardPsiThreshold", e.target.value, 0.35)}
              className="w-full rounded border border-rm-border bg-rm-input px-2.5 py-1.5 font-mono tabular-nums text-rm-ink"
            />
          </label>
          <label className="space-y-1">
            <span className="text-rm-muted block">{isFa ? "حداکثر ECE مجاز" : "Max Allowed ECE"}</span>
            <input
              dir="ltr"
              type="number"
              step="0.01"
              min="0.03"
              max="0.5"
              value={draft.metaLabelMaxEceThreshold}
              onChange={(e) => updateNum("metaLabelMaxEceThreshold", e.target.value, 0.15)}
              className="w-full rounded border border-rm-border bg-rm-input px-2.5 py-1.5 font-mono tabular-nums text-rm-ink"
            />
          </label>
          <label className="space-y-1">
            <span className="text-rm-muted block">{isFa ? "آستانه وتوی PSI توسط CRO" : "CRO PSI Veto"}</span>
            <input
              dir="ltr"
              type="number"
              step="0.01"
              min="0.1"
              max="2.0"
              value={draft.croDriftVetoThreshold}
              onChange={(e) => updateNum("croDriftVetoThreshold", e.target.value, 0.35)}
              className="w-full rounded border border-rm-border bg-rm-input px-2.5 py-1.5 font-mono tabular-nums text-rm-ink"
            />
          </label>
          <label className="space-y-1">
            <span className="text-rm-muted block">{isFa ? "آستانه هشدار منتقد" : "Critic PSI Warning"}</span>
            <input
              dir="ltr"
              type="number"
              step="0.01"
              min="0.05"
              max="1.5"
              value={draft.criticDriftWarningThreshold}
              onChange={(e) => updateNum("criticDriftWarningThreshold", e.target.value, 0.25)}
              className="w-full rounded border border-rm-border bg-rm-input px-2.5 py-1.5 font-mono tabular-nums text-rm-ink"
            />
          </label>
          <label className="space-y-1">
            <span className="text-rm-muted block">{isFa ? "سقف تعقیب قیمت (ATR)" : "Max FOMO Chase (ATR)"}</span>
            <input
              dir="ltr"
              type="number"
              step="0.1"
              min="1.0"
              max="6.0"
              value={draft.croMaxFomoAtr}
              onChange={(e) => updateNum("croMaxFomoAtr", e.target.value, 2.6)}
              className="w-full rounded border border-rm-border bg-rm-input px-2.5 py-1.5 font-mono tabular-nums text-rm-ink"
            />
          </label>
          <label className="space-y-1">
            <span className="text-rm-muted block">{isFa ? "حداکثر ایراد مجاز منتقد" : "Max Critic Objections"}</span>
            <input
              dir="ltr"
              type="number"
              step="1"
              min="1"
              max="6"
              value={draft.croMaxCriticObjections}
              onChange={(e) => updateNum("croMaxCriticObjections", e.target.value, 3)}
              className="w-full rounded border border-rm-border bg-rm-input px-2.5 py-1.5 font-mono tabular-nums text-rm-ink"
            />
          </label>
          <label className="space-y-1">
            <span className="text-rm-muted block">{isFa ? "سقف حرارت پورتفو (%)" : "Portfolio Heat Limit (%)"}</span>
            <input
              dir="ltr"
              type="number"
              step="0.1"
              min="0.25"
              max="5.0"
              value={draft.portfolioHeatLimitPct}
              onChange={(e) => updateNum("portfolioHeatLimitPct", e.target.value, 1.5)}
              className="w-full rounded border border-rm-border bg-rm-input px-2.5 py-1.5 font-mono tabular-nums text-rm-ink"
            />
          </label>
        </div>
      </section>

      {/* Group 4: Ensemble Weights, Scoring, Reward Shaping & Challenger Promotion */}
      <section className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rm-border/80 pb-2.5">
          <div className="flex items-center gap-2">
            <Award className="h-4 w-4 text-rm-accent shrink-0" />
            <h4 className="text-xs font-semibold text-rm-ink">
              {isFa
                ? "۴. اوزان Ensemble، امتیازدهی تصمیم، پاداش و ارتقای قهرمان"
                : "4. Ensemble Weights, Scoring Thresholds, Reward & Promotion"}
            </h4>
          </div>
          <button
            type="button"
            onClick={() => handleResetGroup("ensemble")}
            className="inline-flex items-center gap-1 text-[11px] text-rm-muted hover:text-rm-ink"
          >
            <RotateCcw className="h-3 w-3" />
            <span>{isFa ? "بازگردانی این بخش" : "Reset group"}</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-rm-border bg-rm-canvas px-3 py-2">
          <div className="flex items-center gap-2">
            <span className="text-xs text-rm-muted">{isFa ? "حالت وزن‌دهی مدل‌ها:" : "Ensemble Weight Mode:"}</span>
            {(["AUTO_ADAPTIVE", "MANUAL"] as AatEnsembleWeightMode[]).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setDraft((prev) => ({ ...prev, ensembleWeightMode: m }))}
                className={`rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                  draft.ensembleWeightMode === m
                    ? "bg-rm-accent text-rm-accent-contrast"
                    : "text-rm-muted hover:text-rm-ink"
                }`}
              >
                {m === "AUTO_ADAPTIVE"
                  ? isFa ? "تطبیقی خودکار" : "Auto Adaptive"
                  : isFa ? "وزن دستی" : "Manual"}
              </button>
            ))}
          </div>
          <span dir="ltr" className="font-mono text-[11px] text-rm-muted">
            {draft.ensembleWeightMode === "MANUAL"
              ? `Normalized: MLP ${normalizedWeights.mlp}% · SGD ${normalizedWeights.sgd}% · Strat ${normalizedWeights.strategy}%`
              : `Live: MLP ${Math.round(status.ensembleWeights.mlp * 100)}% · SGD ${Math.round(status.ensembleWeights.sgd * 100)}% · Strat ${Math.round(status.ensembleWeights.strategy * 100)}%`}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:grid-cols-6 text-xs">
          <label className="space-y-1">
            <span className="text-rm-muted block">{isFa ? "وزن MLP" : "Weight: MLP"}</span>
            <input
              dir="ltr"
              type="number"
              step="0.05"
              min="0"
              max="1"
              disabled={draft.ensembleWeightMode !== "MANUAL"}
              value={draft.manualEnsembleWeights.mlp}
              onChange={(e) => updateWeight("mlp", e.target.value)}
              className="w-full rounded border border-rm-border bg-rm-input px-2.5 py-1.5 font-mono tabular-nums text-rm-ink disabled:opacity-50"
            />
          </label>
          <label className="space-y-1">
            <span className="text-rm-muted block">{isFa ? "وزن SGD" : "Weight: SGD"}</span>
            <input
              dir="ltr"
              type="number"
              step="0.05"
              min="0"
              max="1"
              disabled={draft.ensembleWeightMode !== "MANUAL"}
              value={draft.manualEnsembleWeights.sgd}
              onChange={(e) => updateWeight("sgd", e.target.value)}
              className="w-full rounded border border-rm-border bg-rm-input px-2.5 py-1.5 font-mono tabular-nums text-rm-ink disabled:opacity-50"
            />
          </label>
          <label className="space-y-1">
            <span className="text-rm-muted block">{isFa ? "وزن استراتژی" : "Weight: Strategy"}</span>
            <input
              dir="ltr"
              type="number"
              step="0.05"
              min="0"
              max="1"
              disabled={draft.ensembleWeightMode !== "MANUAL"}
              value={draft.manualEnsembleWeights.strategy}
              onChange={(e) => updateWeight("strategy", e.target.value)}
              className="w-full rounded border border-rm-border bg-rm-input px-2.5 py-1.5 font-mono tabular-nums text-rm-ink disabled:opacity-50"
            />
          </label>

          <label className="space-y-1">
            <span className="text-rm-muted block">{isFa ? "آستانه خرید (Score)" : "Buy Threshold"}</span>
            <input
              dir="ltr"
              type="number"
              step="0.01"
              min="0.05"
              max="0.6"
              value={draft.buyScoreThreshold}
              onChange={(e) => updateNum("buyScoreThreshold", e.target.value, 0.22)}
              className="w-full rounded border border-rm-border bg-rm-input px-2.5 py-1.5 font-mono tabular-nums text-rm-ink"
            />
          </label>
          <label className="space-y-1">
            <span className="text-rm-muted block">{isFa ? "آستانه کاهش حجم" : "Reduce Threshold"}</span>
            <input
              dir="ltr"
              type="number"
              step="0.01"
              min="-0.45"
              max="-0.02"
              value={draft.reduceScoreThreshold}
              onChange={(e) => updateNum("reduceScoreThreshold", e.target.value, -0.14)}
              className="w-full rounded border border-rm-border bg-rm-input px-2.5 py-1.5 font-mono tabular-nums text-rm-ink"
            />
          </label>
          <label className="space-y-1">
            <span className="text-rm-muted block">{isFa ? "آستانه فروش (Score)" : "Sell Threshold"}</span>
            <input
              dir="ltr"
              type="number"
              step="0.01"
              min="-0.6"
              max="-0.05"
              value={draft.sellScoreThreshold}
              onChange={(e) => updateNum("sellScoreThreshold", e.target.value, -0.25)}
              className="w-full rounded border border-rm-border bg-rm-input px-2.5 py-1.5 font-mono tabular-nums text-rm-ink"
            />
          </label>

          <label className="space-y-1">
            <span className="text-rm-muted block">{isFa ? "پاداش پیش‌بینی درست" : "Correct Dir Bonus"}</span>
            <input
              dir="ltr"
              type="number"
              step="0.05"
              min="0"
              max="2"
              value={draft.rewardCorrectDirBonus}
              onChange={(e) => updateNum("rewardCorrectDirBonus", e.target.value, 0.5)}
              className="w-full rounded border border-rm-border bg-rm-input px-2.5 py-1.5 font-mono tabular-nums text-rm-ink"
            />
          </label>
          <label className="space-y-1">
            <span className="text-rm-muted block">{isFa ? "جریمه پیش‌بینی غلط" : "Wrong Dir Penalty"}</span>
            <input
              dir="ltr"
              type="number"
              step="0.05"
              min="-2"
              max="0"
              value={draft.rewardWrongDirPenalty}
              onChange={(e) => updateNum("rewardWrongDirPenalty", e.target.value, -0.4)}
              className="w-full rounded border border-rm-border bg-rm-input px-2.5 py-1.5 font-mono tabular-nums text-rm-ink"
            />
          </label>
          <label className="space-y-1">
            <span className="text-rm-muted block">{isFa ? "ضریب خطای بازده" : "Abs Error Mult"}</span>
            <input
              dir="ltr"
              type="number"
              step="0.5"
              min="0"
              max="30"
              value={draft.rewardAbsErrorMultiplier}
              onChange={(e) => updateNum("rewardAbsErrorMultiplier", e.target.value, 10)}
              className="w-full rounded border border-rm-border bg-rm-input px-2.5 py-1.5 font-mono tabular-nums text-rm-ink"
            />
          </label>
          <label className="space-y-1">
            <span className="text-rm-muted block">{isFa ? "حداقل نمونه برای ارتقا" : "Promo Min Resolved"}</span>
            <input
              dir="ltr"
              type="number"
              step="1"
              min="5"
              max="200"
              value={draft.challengerPromotionMinResolved}
              onChange={(e) => updateNum("challengerPromotionMinResolved", e.target.value, 20)}
              className="w-full rounded border border-rm-border bg-rm-input px-2.5 py-1.5 font-mono tabular-nums text-rm-ink"
            />
          </label>
          <label className="space-y-1">
            <span className="text-rm-muted block">{isFa ? "حداقل بهبود Brier" : "Promo Min Brier Gain"}</span>
            <input
              dir="ltr"
              type="number"
              step="0.005"
              min="-0.05"
              max="0.15"
              value={draft.challengerPromotionMinBrierGain}
              onChange={(e) => updateNum("challengerPromotionMinBrierGain", e.target.value, 0.015)}
              className="w-full rounded border border-rm-border bg-rm-input px-2.5 py-1.5 font-mono tabular-nums text-rm-ink"
            />
          </label>
          <label className="space-y-1">
            <span className="text-rm-muted block">{isFa ? "سقف ECE ارتقای قهرمان" : "Promo Max ECE"}</span>
            <input
              dir="ltr"
              type="number"
              step="0.01"
              min="0.03"
              max="0.5"
              value={draft.challengerPromotionMaxEce}
              onChange={(e) => updateNum("challengerPromotionMaxEce", e.target.value, 0.14)}
              className="w-full rounded border border-rm-border bg-rm-input px-2.5 py-1.5 font-mono tabular-nums text-rm-ink"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-rm-border/70 pt-3">
          <span className="text-[11px] text-rm-muted">
            {isFa
              ? `قهرمان فعلی: ${status.activeChampion?.version ?? "—"} · رقیب فعلی: ${status.activeChallenger?.version ?? "—"}`
              : `Champion: ${status.activeChampion?.version ?? "—"} · Challenger: ${status.activeChallenger?.version ?? "—"}`}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={promoting || busy}
              onClick={() => void handlePromoteChallenger(false)}
              className="rounded-md border border-rm-border bg-rm-header px-3 py-1.5 text-xs font-medium text-rm-body hover:border-rm-accent/50 hover:text-rm-ink disabled:opacity-50"
            >
              {isFa ? "ارزیابی ارتقا با آستانه‌ها" : "Evaluate Gate Promotion"}
            </button>
            <button
              type="button"
              disabled={promoting || busy}
              data-testid="cal-force-promote-btn"
              onClick={() => void handlePromoteChallenger(true)}
              className="rounded-md border border-rm-accent/50 bg-rm-accent/15 px-3 py-1.5 text-xs font-semibold text-rm-accent hover:bg-rm-accent/25 disabled:opacity-50"
            >
              {isFa ? "ارتقای دستی مدل رقیب به قهرمان" : "Force Promote Challenger"}
            </button>
          </div>
        </div>
      </section>

      {/* Inline Feedback & Save Bar */}
      {(validationError || error) && (
        <div className="rounded-md border border-rm-crimson/40 bg-rm-crimson/15 px-3.5 py-2 text-xs text-rm-crimson-ink flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{validationError || error}</span>
        </div>
      )}
      {notice && (
        <div className="rounded-md border border-rm-jade/40 bg-rm-jade/12 px-3.5 py-2 text-xs text-rm-jade-ink flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-rm-border bg-rm-surface px-4 py-3">
        <div className="text-xs text-rm-muted">
          {isDirty
            ? isFa
              ? "تغییرات ذخیره نشده دارید — برای اعمال در چرخه‌های سرور و آرنا ذخیره کنید."
              : "You have unsaved calibration changes."
            : isFa
              ? "کالیبراسیون فعلی با سرور و فایربیس همگام است."
              : "Calibration is synced with server & Firestore."}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => handleResetGroup("all")}
            className="inline-flex items-center gap-1.5 rounded-md border border-rm-border bg-rm-header px-3 py-1.5 text-xs text-rm-body hover:text-rm-ink disabled:opacity-50"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>{isFa ? "بازگردانی کل پیش‌فرض‌ها" : "Reset All Defaults"}</span>
          </button>
          <button
            type="button"
            disabled={busy || Boolean(validationError) || !isDirty}
            data-testid="cal-save-btn"
            onClick={() => void handleSave()}
            className="inline-flex items-center gap-1.5 rounded-md bg-rm-accent px-4 py-1.5 text-xs font-semibold text-rm-accent-contrast hover:bg-rm-accent-hover disabled:opacity-50 whitespace-nowrap"
          >
            <Save className="h-3.5 w-3.5" />
            <span>{isFa ? "ذخیره و اعمال کالیبراسیون" : "Save & Apply Calibration"}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
