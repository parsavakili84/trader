/**
 * AAT v2.0 Institutional Quantitative Trading Desk Panels.
 *
 * 7 modular sub-views:
 *   - Trading Terminal (Market Structure, MTF causal alignment, Volume Profile approx, Regimes)
 *   - Strategy Center  (Tiered Strategy Registry CORE/ADVANCED/EXPERIMENTAL + RS ranking)
 *   - Risk Control     (Portfolio Heat vs 1.5%, VaR/CVaR 95%, Correlation Matrix, Risk Parity, Psychology)
 *   - Execution        (Real Binance L2 depth snapshots when available, shortfall, square-root impact)
 *   - Trade Journal    (Immutable pre-trade thesis + post-trade mistake classification)
 *   - Agent Desk       (8 deterministic desk agents + Critic objections + CRO final veto)
 *   - Research Lab     (Calibration bins/ECE/Brier, PSI drift, Monte Carlo stress test, Backtester)
 *
 * Strictly labeled SIMULATED PAPER TRADING ONLY; OHLCV Volume Profile explicitly marked as approximation.
 */

import React, { useCallback, useEffect, useState } from "react";
import { FlaskConical, ShieldAlert, ShieldCheck, Users } from "lucide-react";
import type { AatJournalEntry } from "../aat/deskAgents";
import type { AatOrderBookSnapshot } from "../aat/marketContext";
import type { AatOrderRecord } from "../aat/types";
import {
  fetchAatDesk,
  fetchAatDeskExecution,
  fetchAatDeskJournal,
  fetchAatDeskRisk,
  runAatValidation,
  type AatDeskPayload,
} from "../lib/aatApi";

export type AatDeskSubTab =
  | "terminal"
  | "strategy_center"
  | "risk_control"
  | "execution"
  | "journal"
  | "agent_desk"
  | "research_lab";

function fmtUsd(v: number, signed = false): string {
  const n = Number.isFinite(v) ? v : 0;
  const s = n < 0 ? "-" : signed && n > 0 ? "+" : "";
  return `${s}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function verdictBadge(verdict: "APPROVE" | "CAUTION" | "VETO" | "INFO"): string {
  switch (verdict) {
    case "APPROVE":
      return "border-rm-jade/40 bg-rm-jade/12 text-rm-jade-ink";
    case "VETO":
      return "border-rm-crimson/40 bg-rm-crimson/12 text-rm-crimson-ink";
    case "CAUTION":
      return "border-rm-amber/40 bg-rm-amber/12 text-rm-amber-ink";
    default:
      return "border-rm-border-strong bg-rm-elevated/60 text-rm-body";
  }
}

export const AatDeskPanels: React.FC<{ tab: AatDeskSubTab; lang: "en" | "fa" }> = ({ tab, lang }) => {
  const isFa = lang === "fa";
  const [desk, setDesk] = useState<AatDeskPayload | null>(null);
  const [riskData, setRiskData] = useState<Awaited<ReturnType<typeof fetchAatDeskRisk>> | null>(null);
  const [journal, setJournal] = useState<{ entries: AatJournalEntry[]; total: number } | null>(null);
  const [execData, setExecData] = useState<{
    executionSummary: AatDeskPayload["executionSummary"];
    orderBooks: AatOrderBookSnapshot[];
    recentOrders: AatOrderRecord[];
    volumeProfileNote: string;
  } | null>(null);
  const [selectedSymbol, setSelectedSymbol] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [validating, setValidating] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const loadForTab = useCallback(async () => {
    try {
      setError(null);
      if (tab === "risk_control") {
        setRiskData(await fetchAatDeskRisk());
      } else if (tab === "journal") {
        setJournal(await fetchAatDeskJournal(80));
      } else if (tab === "execution") {
        setExecData(await fetchAatDeskExecution());
      } else {
        const d = await fetchAatDesk();
        setDesk(d);
        if (!selectedSymbol && d.marketContexts.length > 0) {
          setSelectedSymbol(d.marketContexts[0].symbol);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load desk data.");
    }
  }, [tab, selectedSymbol]);

  useEffect(() => {
    void loadForTab();
  }, [loadForTab]);

  const handleRunValidation = async () => {
    setValidating(true);
    setNotice(null);
    setError(null);
    try {
      const res = await runAatValidation();
      const d = await fetchAatDesk();
      setDesk(d);
      setNotice(
        isFa
          ? `آزمایش اعتبارسنجی روی ${res.symbolEvaluated} (${res.barsUsed} کندل) تکمیل شد.`
          : `Validation Lab completed on ${res.symbolEvaluated} (${res.barsUsed} real bars).`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Validation run failed.");
    } finally {
      setValidating(false);
    }
  };

  if (error) {
    return (
      <div className="rounded-lg border border-rm-crimson/35 bg-rm-crimson/15 p-4 text-xs text-rm-crimson-ink">
        {error}
      </div>
    );
  }

  // 1. TRADING TERMINAL
  if (tab === "terminal") {
    const contexts = desk?.marketContexts ?? [];
    const active = contexts.find((c) => c.symbol === selectedSymbol) ?? contexts[0] ?? null;
    if (!desk) {
      return <div className="rounded-lg border border-rm-border bg-rm-surface p-6 text-center text-xs text-rm-muted">Loading Trading Terminal...</div>;
    }
    if (!active) {
      return (
        <div className="rounded-lg border border-rm-border bg-rm-surface p-6 text-center text-xs text-rm-muted">
          {isFa ? "هنوز داده ساختار بازار ثبت نشده است. یک چرخه اجرا کنید." : "No market context snapshot yet. Click 'Run Cycle Now' to populate live structure, MTF, and regime context."}
        </div>
      );
    }

    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            {contexts.map((c) => (
              <button
                key={c.symbol}
                type="button"
                onClick={() => setSelectedSymbol(c.symbol)}
                className={`rounded border px-2.5 py-1 font-mono text-xs ${
                  active.symbol === c.symbol
                    ? "border-rm-accent/50 bg-rm-accent/15 text-rm-accent-hover"
                    : "border-rm-border-strong bg-rm-surface text-rm-muted hover:text-rm-ink"
                }`}
              >
                {c.symbol}
              </button>
            ))}
          </div>
          <div className="font-mono text-[11px] text-rm-muted">
            {active.detailedRegime} · Risk Scale {active.regimeRiskFactor.toFixed(2)}x · Conf {Math.round(active.regimeConfidence * 100)}%
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-lg border border-rm-border bg-rm-surface p-3 text-xs space-y-1">
            <div className="text-[10px] uppercase tracking-wide text-rm-muted">Causal Structure (pivot=3)</div>
            <div className="font-mono text-sm font-semibold text-rm-ink">{active.structure.patternLabel} · {active.structure.structureBias}</div>
            <div className="font-mono text-[11px] text-rm-body">BOS: {active.structure.bosDetected} · CHoCH: {active.structure.chochDetected}</div>
            <div className="font-mono text-[11px] text-rm-muted">Sweep Hyp: {active.structure.liquiditySweepHypothesis}</div>
            <div className="font-mono text-[11px] text-rm-muted">Compression: {active.structure.rangeCompressionRatio.toFixed(2)}x</div>
          </div>

          <div className="rounded-lg border border-rm-border bg-rm-surface p-3 text-xs space-y-1">
            <div className="text-[10px] uppercase tracking-wide text-rm-muted">MTF Causal Alignment</div>
            <div className="grid grid-cols-4 gap-1 font-mono text-[11px] pt-1">
              {[
                { tf: "1D", v: active.mtf.macro1d },
                { tf: "4H", v: active.mtf.trend4h },
                { tf: "1H", v: active.mtf.setup1h },
                { tf: "15M", v: active.mtf.entry15m },
              ].map((m) => (
                <div key={m.tf} className="rounded border border-rm-border bg-rm-header p-1 text-center">
                  <div className="text-[9px] text-rm-subtle">{m.tf}</div>
                  <div className={m.v === "BULL" ? "text-rm-jade-ink" : m.v === "BEAR" ? "text-rm-crimson-ink" : "text-rm-body"}>{m.v}</div>
                </div>
              ))}
            </div>
            <div className={`text-[11px] pt-1 ${active.mtf.conflicting ? "text-rm-amber-ink" : "text-rm-jade-ink"}`}>
              Score {active.mtf.alignmentScore.toFixed(2)} {active.mtf.conflicting ? `(Conflict -${Math.round(active.mtf.confidencePenalty * 100)}%)` : "(Aligned)"}
            </div>
          </div>

          <div className="rounded-lg border border-rm-border bg-rm-surface p-3 text-xs space-y-1">
            <div className="text-[10px] uppercase tracking-wide text-rm-muted">Volatility & Squeeze</div>
            <div className="font-mono text-sm font-semibold text-rm-ink">
              {active.volatility.volRegime} {active.volatility.squeezeActive ? "· SQUEEZE" : ""}
            </div>
            <div className="font-mono text-[11px] text-rm-body">ATR {active.volatility.atrPct.toFixed(2)}% · BB Width {active.volatility.bbWidthPct.toFixed(2)}%</div>
            <div className="font-mono text-[11px] text-rm-muted">Parkinson {active.volatility.parkinsonVolPct.toFixed(2)}% · GK {active.volatility.garmanKlassVolPct.toFixed(2)}%</div>
            <div className="font-mono text-[11px] text-rm-muted">ADX {active.trend.adx14.toFixed(1)} (+DI {active.trend.plusDi.toFixed(1)} / -DI {active.trend.minusDi.toFixed(1)})</div>
          </div>

          <div className="rounded-lg border border-rm-border bg-rm-surface p-3 text-xs space-y-1">
            <div className="text-[10px] uppercase tracking-wide text-rm-muted">VWAP & Volume Profile (Approx)</div>
            <div className="font-mono text-sm font-semibold text-rm-ink">VWAP {fmtUsd(active.volume.vwap24h)}</div>
            <div className="font-mono text-[11px] text-rm-body">POC {fmtUsd(active.volume.pocPriceApprox)} · RelVol {active.volume.relativeVolume.toFixed(2)}x</div>
            <div className="font-mono text-[11px] text-rm-muted">VAH {fmtUsd(active.volume.vahPriceApprox)} / VAL {fmtUsd(active.volume.valPriceApprox)}</div>
            <div className="text-[10px] text-rm-amber-ink/90">{active.volume.volumeProfileNote}</div>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div className="rounded-lg border border-rm-border bg-rm-surface p-3 text-xs space-y-1 font-mono">
            <div className="font-sans text-[11px] font-semibold text-rm-ink">Key Structural Levels ({active.symbol})</div>
            <div className="text-rm-body">Last Price: {fmtUsd(active.lastPrice)} · EMA20 {fmtUsd(active.trend.ema20)} · EMA50 {fmtUsd(active.trend.ema50)}</div>
            <div className="text-rm-muted">Swing High / Low: {active.structure.lastSwingHigh ? fmtUsd(active.structure.lastSwingHigh) : "n/a"} / {active.structure.lastSwingLow ? fmtUsd(active.structure.lastSwingLow) : "n/a"}</div>
            <div className="text-rm-muted">Support Zone: {active.structure.supportZone ? `${fmtUsd(active.structure.supportZone[0])} – ${fmtUsd(active.structure.supportZone[1])}` : "n/a"}</div>
            <div className="text-rm-muted">Resistance Zone: {active.structure.resistanceZone ? `${fmtUsd(active.structure.resistanceZone[0])} – ${fmtUsd(active.structure.resistanceZone[1])}` : "n/a"}</div>
          </div>
          <div className="rounded-lg border border-rm-border bg-rm-surface p-3 text-xs space-y-1 font-mono">
            <div className="font-sans text-[11px] font-semibold text-rm-ink">Momentum & Microstructure</div>
            <div className="text-rm-body">RSI14 {active.momentum.rsi14.toFixed(1)} · StochK {active.momentum.stochK.toFixed(1)} · MFI14 {active.volume.mfi14.toFixed(1)}</div>
            <div className="text-rm-muted">ROC10 {active.momentum.roc10Pct.toFixed(2)}% · Accel {active.momentum.acceleration.toFixed(2)} · OBV Slope {active.volume.obvSlope.toFixed(2)}</div>
            <div className={active.orderBook?.available ? "text-rm-jade-ink" : "text-rm-amber-ink"}>
              {active.orderBook?.available
                ? `Real L2 (${active.orderBook.provider}): Spread ${active.orderBook.spreadBps?.toFixed(2)} bps · Imbal ${active.orderBook.orderBookImbalance?.toFixed(3)}`
                : "Real L2 depth unavailable — using ticker/OHLCV spread estimate."}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // 2. STRATEGY CENTER
  if (tab === "strategy_center") {
    if (!desk) {
      return <div className="rounded-lg border border-rm-border bg-rm-surface p-6 text-center text-xs text-rm-muted">Loading Strategy Center...</div>;
    }
    return (
      <div className="space-y-4">
        <div className="rounded-lg border border-rm-border bg-rm-surface p-4 overflow-x-auto">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-xs font-semibold text-rm-ink">{isFa ? "رجیستری استراتژی‌های کمی v2.0" : "Strategy Registry & Governance (v2.0)"}</h3>
            <span className="font-mono text-[10px] text-rm-muted">{desk.strategyRegistry.length} registered strategies</span>
          </div>
          <table className="w-full text-left text-xs">
            <thead className="border-b border-rm-border font-mono text-[10px] uppercase text-rm-muted">
              <tr><th className="py-1.5">Strategy</th><th>Tier</th><th>Horizon</th><th>Risk</th><th>Suited Regimes</th><th>Avoid</th></tr>
            </thead>
            <tbody>
              {desk.strategyRegistry.map((s) => (
                <tr key={s.id} className="border-b border-rm-border/60">
                  <td className="py-2 pr-2">
                    <div className="font-mono font-semibold text-rm-ink">{s.id}</div>
                    <div className="text-[11px] text-rm-muted">{isFa ? s.labelFa : s.labelEn}</div>
                  </td>
                  <td className="font-mono text-[10px]">
                    <span className={`rounded border px-1.5 py-0.5 ${s.tier === "CORE" ? "border-rm-jade/40 bg-rm-jade/12 text-rm-jade-ink" : s.tier === "ADVANCED" ? "border-rm-accent/40 bg-rm-accent/12 text-rm-accent-hover" : "border-rm-amber/40 bg-rm-amber/12 text-rm-amber-ink"}`}>
                      {s.tier}
                    </span>
                  </td>
                  <td className="font-mono text-rm-body">{s.holdingHorizon}</td>
                  <td className="font-mono text-[11px] text-rm-body">{s.riskProfile}</td>
                  <td className="text-[10px] text-rm-jade-ink/90 pr-2">{s.suitableRegimes.join(", ")}</td>
                  <td className="text-[10px] text-rm-crimson-ink/90">{s.avoidRegimes.join(", ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="rounded-lg border border-rm-border bg-rm-surface p-4 overflow-x-auto">
          <h3 className="mb-2 text-xs font-semibold text-rm-ink">{isFa ? "رتبه‌بندی قدرت نسبی (تعدیل‌شده با نوسان)" : "Cross-Asset Relative Strength Ranking"}</h3>
          {desk.relativeStrengthRanking.length === 0 ? (
            <p className="text-xs text-rm-subtle">Run a cycle to compute cross-asset relative strength.</p>
          ) : (
            <table className="w-full text-left text-xs font-mono tabular-nums">
              <thead className="border-b border-rm-border text-[10px] uppercase text-rm-muted">
                <tr><th className="py-1.5">Rank</th><th>Symbol</th><th>ROC 10</th><th>ROC 24</th><th>Realized Vol</th><th>RS Score</th></tr>
              </thead>
              <tbody>
                {desk.relativeStrengthRanking.map((r) => (
                  <tr key={r.symbol} className="border-b border-rm-border/60">
                    <td className="py-1.5 text-rm-muted">#{r.rank}</td>
                    <td className="font-semibold text-rm-ink">{r.symbol}</td>
                    <td className={r.roc10Pct >= 0 ? "text-rm-jade-ink" : "text-rm-crimson-ink"}>{r.roc10Pct.toFixed(2)}%</td>
                    <td className={r.roc24Pct >= 0 ? "text-rm-jade-ink" : "text-rm-crimson-ink"}>{r.roc24Pct.toFixed(2)}%</td>
                    <td className="text-rm-body">{r.realizedVolPct.toFixed(2)}%</td>
                    <td className={r.riskAdjustedScore >= 0 ? "text-rm-accent-hover" : "text-rm-amber-ink"}>{r.riskAdjustedScore.toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    );
  }

  // 3. RISK CONTROL
  if (tab === "risk_control") {
    if (!riskData) {
      return <div className="rounded-lg border border-rm-border bg-rm-surface p-6 text-center text-xs text-rm-muted">Loading Risk Officer Console...</div>;
    }
    const pr = riskData.portfolioRisk;
    const lim = riskData.configLimits;
    const syms = pr ? Object.keys(pr.correlationMatrix) : [];

    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <div className="rounded-lg border border-rm-border bg-rm-surface p-3">
            <div className="text-[11px] text-rm-muted">Portfolio Heat vs Cap</div>
            <div className={`mt-1 font-mono text-sm font-semibold ${(pr?.portfolioHeatPct ?? 0) >= lim.portfolioHeatLimitPct ? "text-rm-crimson-ink" : "text-rm-jade-ink"}`}>
              {(pr?.portfolioHeatPct ?? 0).toFixed(2)}% / {lim.portfolioHeatLimitPct.toFixed(2)}%
            </div>
            <div className="font-mono text-[10px] text-rm-subtle">{fmtUsd(pr?.portfolioHeatUsd ?? 0)} at stop</div>
          </div>
          <div className="rounded-lg border border-rm-border bg-rm-surface p-3">
            <div className="text-[11px] text-rm-muted">Historical VaR / CVaR (95%)</div>
            <div className="mt-1 font-mono text-sm font-semibold text-rm-ink">
              {pr?.var95Pct !== null && pr?.var95Pct !== undefined ? `${pr.var95Pct.toFixed(2)}%` : "n/a"} / {pr?.cvar95Pct !== null && pr?.cvar95Pct !== undefined ? `${pr.cvar95Pct.toFixed(2)}%` : "n/a"}
            </div>
            <div className="font-mono text-[10px] text-rm-subtle">{pr?.sampleReturnCount ?? 0} curve obs (min 12)</div>
          </div>
          <div className="rounded-lg border border-rm-border bg-rm-surface p-3">
            <div className="text-[11px] text-rm-muted">Drift PSI / Calibration</div>
            <div className={`mt-1 font-mono text-sm font-semibold ${riskData.driftPsi >= 0.25 ? "text-rm-amber-ink" : "text-rm-jade-ink"}`}>
              {riskData.driftPsi.toFixed(3)} · {riskData.calibrationReport?.status ?? "INSUFFICIENT_DATA"}
            </div>
            <div className="font-mono text-[10px] text-rm-subtle">Veto threshold: PSI &gt;= 0.35</div>
          </div>
          <div className="rounded-lg border border-rm-border bg-rm-surface p-3">
            <div className="text-[11px] text-rm-muted">Psychology Control</div>
            <div className={`mt-1 font-mono text-sm font-semibold ${pr?.psychologyState.cooldownActive ? "text-rm-amber-ink" : "text-rm-jade-ink"}`}>
              {(pr?.psychologyState.riskScaleMultiplier ?? 1).toFixed(2)}x {pr?.psychologyState.cooldownActive ? "(COOLDOWN)" : "(NORMAL)"}
            </div>
            <div className="font-mono text-[10px] text-rm-subtle">Loss streak: {pr?.psychologyState.consecutiveLosses ?? 0}</div>
          </div>
        </div>

        <div className="rounded-lg border border-rm-border bg-rm-surface p-4 text-xs">
          <div className="mb-1 flex items-center gap-1.5 font-semibold text-rm-ink">
            <ShieldCheck className="h-3.5 w-3.5 text-rm-jade" />
            <span>Hardcoded Institutional Risk Controls</span>
          </div>
          <div className="grid grid-cols-2 gap-2 font-mono text-[11px] text-rm-body md:grid-cols-3">
            <div>Max Open Positions: {lim.maxOpenPositions}</div>
            <div>Max Allocation / Asset: {(lim.maxPositionAllocation * 100).toFixed(0)}%</div>
            <div>Min Cash Reserve: {(lim.minCashReserve * 100).toFixed(0)}%</div>
            <div>Max Risk / Trade: {(lim.maxRiskPerTrade * 100).toFixed(2)}%</div>
            <div>Daily DD Breaker: {(lim.maxDailyDrawdown * 100).toFixed(1)}%</div>
            <div>Portfolio Kill Switch: {(lim.maxPortfolioDrawdown * 100).toFixed(1)}%</div>
          </div>
          {pr?.psychologyState.reason && (
            <p className="mt-2 text-[11px] text-rm-muted">{pr.psychologyState.reason}</p>
          )}
        </div>

        {pr && syms.length > 0 && (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="rounded-lg border border-rm-border bg-rm-surface p-4 overflow-x-auto">
              <h3 className="mb-2 text-xs font-semibold text-rm-ink">Rolling Return Correlation Matrix</h3>
              <table className="w-full text-left text-xs font-mono tabular-nums">
                <thead className="border-b border-rm-border text-[10px] text-rm-muted">
                  <tr>
                    <th className="py-1">Asset</th>
                    {syms.map((s) => <th key={s}>{s.replace("USDT", "")}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {syms.map((a) => (
                    <tr key={a} className="border-b border-rm-border/60">
                      <td className="py-1.5 font-semibold text-rm-ink">{a.replace("USDT", "")}</td>
                      {syms.map((b) => {
                        const v = pr.correlationMatrix[a]?.[b] ?? 0;
                        return (
                          <td key={b} className={a === b ? "text-rm-subtle" : v >= 0.75 ? "text-rm-amber-ink" : v <= -0.2 ? "text-rm-jade-ink" : "text-rm-body"}>
                            {v.toFixed(2)}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-2">
              <h3 className="text-xs font-semibold text-rm-ink">Inverse-Volatility Risk Parity Target Weights</h3>
              {Object.entries(pr.riskParityWeights).map(([sym, w]) => (
                <div key={sym} className="space-y-1">
                  <div className="flex justify-between font-mono text-[11px]">
                    <span className="text-rm-body">{sym}</span>
                    <span className="text-rm-accent-hover">{(w * 100).toFixed(1)}%</span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-rm-elevated">
                    <div className="h-1.5 rounded-full bg-rm-accent" style={{ width: `${Math.min(100, w * 100)}%` }} />
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  }

  // 4. EXECUTION INTELLIGENCE
  if (tab === "execution") {
    if (!execData) {
      return <div className="rounded-lg border border-rm-border bg-rm-surface p-6 text-center text-xs text-rm-muted">Loading Execution Analytics...</div>;
    }
    const es = execData.executionSummary;
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <div className="rounded-lg border border-rm-border bg-rm-surface p-3">
            <div className="text-[11px] text-rm-muted">Avg Shortfall / Slippage</div>
            <div className="mt-1 font-mono text-sm font-semibold text-rm-amber-ink">{(es?.avgShortfallBps ?? 0).toFixed(1)} / {(es?.avgSlippageBps ?? 0).toFixed(1)} bps</div>
          </div>
          <div className="rounded-lg border border-rm-border bg-rm-surface p-3">
            <div className="text-[11px] text-rm-muted">Est. Spread / Sqrt Impact</div>
            <div className="mt-1 font-mono text-sm font-semibold text-rm-ink">{(es?.avgSpreadBps ?? 0).toFixed(1)} / {(es?.lastImpactEstimateBps ?? 0).toFixed(1)} bps</div>
          </div>
          <div className="rounded-lg border border-rm-border bg-rm-surface p-3">
            <div className="text-[11px] text-rm-muted">Fill / Rejection Rate</div>
            <div className="mt-1 font-mono text-sm font-semibold text-rm-jade-ink">{(es?.fillRatePct ?? 100).toFixed(1)}% / {(es?.rejectionRatePct ?? 0).toFixed(1)}%</div>
          </div>
          <div className="rounded-lg border border-rm-border bg-rm-surface p-3">
            <div className="text-[11px] text-rm-muted">Total Friction Costs</div>
            <div className="mt-1 font-mono text-sm font-semibold text-rm-crimson-ink">{fmtUsd(es?.totalFrictionUsd ?? 0)}</div>
          </div>
        </div>

        <div className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-rm-ink">Real Top-20 L2 Order Book Snapshots</h3>
            <span className="text-[10px] text-rm-amber-ink">{execData.volumeProfileNote}</span>
          </div>
          {execData.orderBooks.length === 0 ? (
            <p className="text-xs text-rm-subtle">No order book snapshot yet. Run a cycle to query public Binance depth API.</p>
          ) : (
            <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
              {execData.orderBooks.map((ob) => (
                <div key={ob.symbol} className="rounded border border-rm-border bg-rm-header p-2.5 font-mono text-[11px] space-y-0.5">
                  <div className="flex justify-between">
                    <span className="font-semibold text-rm-ink">{ob.symbol}</span>
                    <span className={ob.available ? "text-rm-jade-ink" : "text-rm-amber-ink"}>{ob.available ? "LIVE L2" : "UNAVAILABLE"}</span>
                  </div>
                  {ob.available ? (
                    <>
                      <div className="text-rm-body">Bid {ob.bestBid} / Ask {ob.bestAsk}</div>
                      <div className="text-rm-muted">Spread {ob.spreadBps?.toFixed(2)} bps · Imbal {ob.orderBookImbalance?.toFixed(3)}</div>
                      <div className="text-rm-muted">Depth: {fmtUsd(ob.bidDepthUsd ?? 0)} / {fmtUsd(ob.askDepthUsd ?? 0)}</div>
                    </>
                  ) : (
                    <div className="font-sans text-[10px] text-rm-muted">{ob.note}</div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  // 5. TRADE JOURNAL
  if (tab === "journal") {
    if (!journal) {
      return <div className="rounded-lg border border-rm-border bg-rm-surface p-6 text-center text-xs text-rm-muted">Loading Trade Journal...</div>;
    }
    return (
      <div className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-3 overflow-x-auto">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold text-rm-ink">Immutable Pre-Trade Thesis & Post-Trade Review ({journal.total})</h3>
          <span className="text-[10px] text-rm-muted">Separates process quality from realized PnL outcome</span>
        </div>
        {journal.entries.length === 0 ? (
          <p className="text-xs text-rm-subtle">No simulated spot positions have been opened yet under v2.0 journal tracking.</p>
        ) : (
          <div className="space-y-2">
            {journal.entries.map((j) => (
              <div key={j.id} className="rounded border border-rm-border/80 bg-rm-header p-3 text-xs space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-mono">
                    <span className="font-semibold text-rm-ink">{j.symbol}</span>
                    <span className={`rounded px-1.5 py-0.5 text-[10px] ${j.status === "OPEN" ? "bg-rm-accent/20 text-rm-accent-hover" : (j.netPnlUsd ?? 0) >= 0 ? "bg-rm-jade/20 text-rm-jade-ink" : "bg-rm-crimson/20 text-rm-crimson-ink"}`}>
                      {j.status} {j.netPnlUsd !== null ? fmtUsd(j.netPnlUsd, true) : ""}
                    </span>
                    <span className="text-[10px] text-rm-muted">{j.strategyId} · {j.detailedRegimeAtEntry}</span>
                  </div>
                  <div className="font-mono text-[10px] text-rm-muted">
                    Process Score: <span className={j.processQualityScore >= 70 ? "text-rm-jade-ink" : "text-rm-amber-ink"}>{j.processQualityScore}/100</span> · Meta P={Math.round(j.metaLabelProbAtEntry * 100)}%
                  </div>
                </div>
                <div className="text-[11px] text-rm-body">Thesis: {j.preTradeThesis}</div>
                {j.criticObjectionsAtEntry.length > 0 && (
                  <div className="text-[10px] text-rm-amber-ink">Critic objections at entry: {j.criticObjectionsAtEntry.join(" · ")}</div>
                )}
                {j.mistakeClass && (
                  <div className="pt-1 font-mono text-[10px] text-rm-accent-hover">
                    Post-Trade Class: {j.mistakeClass} — <span className="font-sans text-rm-body">{j.outcomeVsProcessNote}</span>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  // 6. AGENT DESK (8 Deterministic Agents + CRO Veto)
  if (tab === "agent_desk") {
    const evals = desk?.deskEvaluations ?? [];
    const activeEval = evals.find((e) => e.symbol === selectedSymbol) ?? evals[0] ?? null;
    if (!desk) {
      return <div className="rounded-lg border border-rm-border bg-rm-surface p-6 text-center text-xs text-rm-muted">Loading 8-Agent Desk Council...</div>;
    }
    if (!activeEval) {
      return <div className="rounded-lg border border-rm-border bg-rm-surface p-6 text-center text-xs text-rm-muted">No desk council evaluation recorded yet. Run a cycle to convene the 8 deterministic agents.</div>;
    }
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            {evals.map((e) => (
              <button
                key={e.symbol}
                type="button"
                onClick={() => setSelectedSymbol(e.symbol)}
                className={`rounded border px-2.5 py-1 font-mono text-xs ${
                  activeEval.symbol === e.symbol
                    ? "border-rm-accent/50 bg-rm-accent/15 text-rm-accent-hover"
                    : "border-rm-border-strong bg-rm-surface text-rm-muted hover:text-rm-ink"
                }`}
              >
                {e.symbol} {e.croVetoReason ? (isFa ? "· هشدار" : "· ADVISORY") : ""}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2 font-mono text-[11px]">
            <Users className="h-3.5 w-3.5 text-rm-accent" />
            <span className="text-rm-body">Proposed: {activeEval.proposedAction} → Final: {activeEval.finalAction}</span>
          </div>
        </div>

        {activeEval.croVetoReason && (
          <div className="flex items-center gap-2 rounded-lg border border-rm-amber/40 bg-rm-amber/12 p-3 text-xs text-rm-amber-ink">
            <ShieldAlert className="h-4 w-4 shrink-0 text-rm-amber" />
            <span>{activeEval.croVetoReason}</span>
          </div>
        )}

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4">
          {activeEval.agents.map((ag) => (
            <div key={ag.agentId} className="rounded-lg border border-rm-border bg-rm-surface p-3 text-xs space-y-1.5">
              <div className="flex items-center justify-between gap-1">
                <span className="font-semibold text-rm-ink">{ag.roleTitle}</span>
                <span className={`rounded border px-1.5 py-0.5 font-mono text-[9px] uppercase ${verdictBadge(ag.verdict)}`}>{ag.verdict}</span>
              </div>
              <p className="text-[11px] text-rm-body">{ag.summary}</p>
              <div className="space-y-0.5 pt-1 font-mono text-[10px] text-rm-muted">
                {ag.keyMetrics.map((m, i) => <div key={i}>• {m}</div>)}
              </div>
            </div>
          ))}
        </div>

        {activeEval.missingDataDisclosures.length > 0 && (
          <div className="rounded-lg border border-rm-amber/35 bg-rm-amber/10 p-3 text-[11px] text-rm-amber-ink">
            <span className="font-semibold">Missing Data Disclosures:</span> {activeEval.missingDataDisclosures.join(" | ")}
          </div>
        )}
      </div>
    );
  }

  // 7. RESEARCH LAB (Calibration, PSI, Monte Carlo, Independent Backtester)
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rm-border bg-rm-surface p-3">
        <div className="text-xs text-rm-body">
          <div className="font-semibold text-rm-ink">Quantitative Validation & Stress-Test Lab</div>
          <div className="text-[11px] text-rm-muted">Runs Monte Carlo bootstrap (250 paths), Deflated Sharpe haircut, and causal net-of-cost backtests across all 8 strategies.</div>
        </div>
        <button
          type="button"
          disabled={validating}
          onClick={() => void handleRunValidation()}
          className="flex items-center gap-1.5 rounded-md bg-rm-accent px-3 py-1.5 text-xs font-semibold text-rm-accent-contrast hover:bg-rm-accent-hover disabled:opacity-50"
        >
          <FlaskConical className={`h-3.5 w-3.5 ${validating ? "animate-pulse" : ""}`} />
          {validating ? "Running Validation..." : "Run Validation Lab"}
        </button>
      </div>

      {notice && <div className="rounded border border-rm-jade/35 bg-rm-jade/12 px-3 py-1.5 text-xs text-rm-jade-ink">{notice}</div>}

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="rounded-lg border border-rm-border bg-rm-surface p-4 text-xs space-y-2">
          <h3 className="font-semibold text-rm-ink">Probability Calibration & Drift</h3>
          <div className="font-mono text-[11px] text-rm-body">
            Status: <span className="text-rm-accent-hover">{desk?.calibrationReport?.status ?? "INSUFFICIENT_DATA"}</span> · ECE:{" "}
            {desk?.calibrationReport?.ece !== null && desk?.calibrationReport?.ece !== undefined ? desk.calibrationReport.ece.toFixed(3) : "n/a"} · Brier:{" "}
            {desk?.calibrationReport?.brierScore !== null && desk?.calibrationReport?.brierScore !== undefined ? desk.calibrationReport.brierScore.toFixed(4) : "n/a"} · PSI:{" "}
            {(desk?.driftPsi ?? 0).toFixed(3)}
          </div>
          {desk?.calibrationReport && desk.calibrationReport.bins.length > 0 ? (
            <table className="w-full text-left font-mono text-[11px]">
              <thead className="border-b border-rm-border text-[10px] text-rm-muted">
                <tr><th className="py-1">Bucket</th><th>Count</th><th>Avg Conf</th><th>Empirical Acc</th></tr>
              </thead>
              <tbody>
                {desk.calibrationReport.bins.map((b) => (
                  <tr key={b.bucket} className="border-b border-rm-border/60">
                    <td className="py-1">{b.bucket}</td>
                    <td>{b.count}</td>
                    <td>{(b.avgConfidence * 100).toFixed(1)}%</td>
                    <td>{(b.empiricalAccuracy * 100).toFixed(1)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="text-[11px] text-rm-subtle">Awaiting at least 10 resolved horizon predictions for reliability bins.</p>
          )}
        </div>

        <div className="rounded-lg border border-rm-border bg-rm-surface p-4 text-xs space-y-2">
          <h3 className="font-semibold text-rm-ink">Monte Carlo Bootstrap Stress Test</h3>
          {desk?.validationReport ? (
            <div className="space-y-1 font-mono text-[11px] text-rm-body">
              <div>Runs: {desk.validationReport.runs} · Sample Trades: {desk.validationReport.sampleTrades}</div>
              <div>Median Return: {desk.validationReport.medianReturnPct.toFixed(2)}% · P5 Tail: {desk.validationReport.p5ReturnPct.toFixed(2)}%</div>
              <div>P95 Max DD: {desk.validationReport.p95MaxDrawdownPct.toFixed(2)}% · P(DD&gt;15%): {desk.validationReport.probDrawdownOver15Pct.toFixed(1)}%</div>
              <div>Deflated Sharpe Approx: {desk.validationReport.deflatedSharpeApprox !== null ? desk.validationReport.deflatedSharpeApprox.toFixed(2) : "n/a"}</div>
              <div className="pt-1 font-sans text-[11px] text-rm-amber-ink">{desk.validationReport.note}</div>
            </div>
          ) : (
            <p className="text-[11px] text-rm-subtle">Click "Run Validation Lab" to evaluate bootstrap drawdown distributions and Deflated Sharpe.</p>
          )}
        </div>
      </div>

      <div className="rounded-lg border border-rm-border bg-rm-surface p-4 overflow-x-auto">
        <h3 className="mb-2 text-xs font-semibold text-rm-ink">Independent Per-Strategy Causal Backtests (Net of Fees & Slippage)</h3>
        {!desk || desk.strategyBacktests.length === 0 ? (
          <p className="text-xs text-rm-subtle">Click "Run Validation Lab" to run chronological next-bar open backtests on real market candles.</p>
        ) : (
          <table className="w-full text-left font-mono text-xs tabular-nums">
            <thead className="border-b border-rm-border text-[10px] uppercase text-rm-muted">
              <tr><th className="py-1.5">Strategy</th><th>Trades</th><th>Win Rate</th><th>Net Return</th><th>Max DD</th><th>PF</th><th>Sharpe~</th></tr>
            </thead>
            <tbody>
              {desk.strategyBacktests.map((bt) => (
                <tr key={bt.strategyId} className="border-b border-rm-border/60">
                  <td className="py-1.5 font-semibold text-rm-ink">{bt.strategyId}</td>
                  <td>{bt.trades}{!bt.sampleSufficient ? "*" : ""}</td>
                  <td>{bt.winRatePct.toFixed(1)}%</td>
                  <td className={bt.netReturnPct >= 0 ? "text-rm-jade-ink" : "text-rm-crimson-ink"}>{bt.netReturnPct >= 0 ? "+" : ""}{bt.netReturnPct.toFixed(2)}%</td>
                  <td className="text-rm-body">{bt.maxDrawdownPct.toFixed(2)}%</td>
                  <td>{bt.profitFactor !== null ? bt.profitFactor.toFixed(2) : "n/a"}</td>
                  <td>{bt.sharpeApprox !== null ? bt.sharpeApprox.toFixed(2) : "n/a"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="mt-2 text-[10px] text-rm-subtle">* Fewer than 8 trades — insufficient statistical sample. Past simulated backtests do not guarantee future performance.</p>
      </div>
    </div>
  );
};
