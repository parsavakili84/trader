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
      return "border-emerald-500/40 bg-emerald-500/10 text-emerald-300";
    case "VETO":
      return "border-rose-500/40 bg-rose-500/10 text-rose-300";
    case "CAUTION":
      return "border-amber-500/40 bg-amber-500/10 text-amber-300";
    default:
      return "border-slate-700 bg-slate-800/60 text-slate-300";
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
      <div className="rounded-lg border border-rose-500/30 bg-rose-950/20 p-4 text-xs text-rose-200">
        {error}
      </div>
    );
  }

  // 1. TRADING TERMINAL
  if (tab === "terminal") {
    const contexts = desk?.marketContexts ?? [];
    const active = contexts.find((c) => c.symbol === selectedSymbol) ?? contexts[0] ?? null;
    if (!desk) {
      return <div className="rounded-lg border border-slate-800 bg-[#111722] p-6 text-center text-xs text-slate-400">Loading Trading Terminal...</div>;
    }
    if (!active) {
      return (
        <div className="rounded-lg border border-slate-800 bg-[#111722] p-6 text-center text-xs text-slate-400">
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
                    ? "border-sky-500/50 bg-sky-500/20 text-sky-200"
                    : "border-slate-700 bg-[#111722] text-slate-400 hover:text-slate-200"
                }`}
              >
                {c.symbol}
              </button>
            ))}
          </div>
          <div className="font-mono text-[11px] text-slate-400">
            {active.detailedRegime} · Risk Scale {active.regimeRiskFactor.toFixed(2)}x · Conf {Math.round(active.regimeConfidence * 100)}%
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-lg border border-slate-800 bg-[#111722] p-3 text-xs space-y-1">
            <div className="text-[10px] uppercase tracking-wide text-slate-400">Causal Structure (pivot=3)</div>
            <div className="font-mono text-sm font-semibold text-slate-100">{active.structure.patternLabel} · {active.structure.structureBias}</div>
            <div className="font-mono text-[11px] text-slate-300">BOS: {active.structure.bosDetected} · CHoCH: {active.structure.chochDetected}</div>
            <div className="font-mono text-[11px] text-slate-400">Sweep Hyp: {active.structure.liquiditySweepHypothesis}</div>
            <div className="font-mono text-[11px] text-slate-400">Compression: {active.structure.rangeCompressionRatio.toFixed(2)}x</div>
          </div>

          <div className="rounded-lg border border-slate-800 bg-[#111722] p-3 text-xs space-y-1">
            <div className="text-[10px] uppercase tracking-wide text-slate-400">MTF Causal Alignment</div>
            <div className="grid grid-cols-4 gap-1 font-mono text-[11px] pt-1">
              {[
                { tf: "1D", v: active.mtf.macro1d },
                { tf: "4H", v: active.mtf.trend4h },
                { tf: "1H", v: active.mtf.setup1h },
                { tf: "15M", v: active.mtf.entry15m },
              ].map((m) => (
                <div key={m.tf} className="rounded border border-slate-800 bg-[#0B0F14] p-1 text-center">
                  <div className="text-[9px] text-slate-500">{m.tf}</div>
                  <div className={m.v === "BULL" ? "text-emerald-300" : m.v === "BEAR" ? "text-rose-300" : "text-slate-300"}>{m.v}</div>
                </div>
              ))}
            </div>
            <div className={`text-[11px] pt-1 ${active.mtf.conflicting ? "text-amber-300" : "text-emerald-300"}`}>
              Score {active.mtf.alignmentScore.toFixed(2)} {active.mtf.conflicting ? `(Conflict -${Math.round(active.mtf.confidencePenalty * 100)}%)` : "(Aligned)"}
            </div>
          </div>

          <div className="rounded-lg border border-slate-800 bg-[#111722] p-3 text-xs space-y-1">
            <div className="text-[10px] uppercase tracking-wide text-slate-400">Volatility & Squeeze</div>
            <div className="font-mono text-sm font-semibold text-slate-100">
              {active.volatility.volRegime} {active.volatility.squeezeActive ? "· SQUEEZE" : ""}
            </div>
            <div className="font-mono text-[11px] text-slate-300">ATR {active.volatility.atrPct.toFixed(2)}% · BB Width {active.volatility.bbWidthPct.toFixed(2)}%</div>
            <div className="font-mono text-[11px] text-slate-400">Parkinson {active.volatility.parkinsonVolPct.toFixed(2)}% · GK {active.volatility.garmanKlassVolPct.toFixed(2)}%</div>
            <div className="font-mono text-[11px] text-slate-400">ADX {active.trend.adx14.toFixed(1)} (+DI {active.trend.plusDi.toFixed(1)} / -DI {active.trend.minusDi.toFixed(1)})</div>
          </div>

          <div className="rounded-lg border border-slate-800 bg-[#111722] p-3 text-xs space-y-1">
            <div className="text-[10px] uppercase tracking-wide text-slate-400">VWAP & Volume Profile (Approx)</div>
            <div className="font-mono text-sm font-semibold text-slate-100">VWAP {fmtUsd(active.volume.vwap24h)}</div>
            <div className="font-mono text-[11px] text-slate-300">POC {fmtUsd(active.volume.pocPriceApprox)} · RelVol {active.volume.relativeVolume.toFixed(2)}x</div>
            <div className="font-mono text-[11px] text-slate-400">VAH {fmtUsd(active.volume.vahPriceApprox)} / VAL {fmtUsd(active.volume.valPriceApprox)}</div>
            <div className="text-[10px] text-amber-300/90">{active.volume.volumeProfileNote}</div>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div className="rounded-lg border border-slate-800 bg-[#111722] p-3 text-xs space-y-1 font-mono">
            <div className="font-sans text-[11px] font-semibold text-slate-200">Key Structural Levels ({active.symbol})</div>
            <div className="text-slate-300">Last Price: {fmtUsd(active.lastPrice)} · EMA20 {fmtUsd(active.trend.ema20)} · EMA50 {fmtUsd(active.trend.ema50)}</div>
            <div className="text-slate-400">Swing High / Low: {active.structure.lastSwingHigh ? fmtUsd(active.structure.lastSwingHigh) : "n/a"} / {active.structure.lastSwingLow ? fmtUsd(active.structure.lastSwingLow) : "n/a"}</div>
            <div className="text-slate-400">Support Zone: {active.structure.supportZone ? `${fmtUsd(active.structure.supportZone[0])} – ${fmtUsd(active.structure.supportZone[1])}` : "n/a"}</div>
            <div className="text-slate-400">Resistance Zone: {active.structure.resistanceZone ? `${fmtUsd(active.structure.resistanceZone[0])} – ${fmtUsd(active.structure.resistanceZone[1])}` : "n/a"}</div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-[#111722] p-3 text-xs space-y-1 font-mono">
            <div className="font-sans text-[11px] font-semibold text-slate-200">Momentum & Microstructure</div>
            <div className="text-slate-300">RSI14 {active.momentum.rsi14.toFixed(1)} · StochK {active.momentum.stochK.toFixed(1)} · MFI14 {active.volume.mfi14.toFixed(1)}</div>
            <div className="text-slate-400">ROC10 {active.momentum.roc10Pct.toFixed(2)}% · Accel {active.momentum.acceleration.toFixed(2)} · OBV Slope {active.volume.obvSlope.toFixed(2)}</div>
            <div className={active.orderBook?.available ? "text-emerald-300" : "text-amber-300"}>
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
      return <div className="rounded-lg border border-slate-800 bg-[#111722] p-6 text-center text-xs text-slate-400">Loading Strategy Center...</div>;
    }
    return (
      <div className="space-y-4">
        <div className="rounded-lg border border-slate-800 bg-[#111722] p-4 overflow-x-auto">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-xs font-semibold text-slate-200">{isFa ? "رجیستری استراتژی‌های کمی v2.0" : "Strategy Registry & Governance (v2.0)"}</h3>
            <span className="font-mono text-[10px] text-slate-400">{desk.strategyRegistry.length} registered strategies</span>
          </div>
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 font-mono text-[10px] uppercase text-slate-400">
              <tr><th className="py-1.5">Strategy</th><th>Tier</th><th>Horizon</th><th>Risk</th><th>Suited Regimes</th><th>Avoid</th></tr>
            </thead>
            <tbody>
              {desk.strategyRegistry.map((s) => (
                <tr key={s.id} className="border-b border-slate-800/60">
                  <td className="py-2 pr-2">
                    <div className="font-mono font-semibold text-slate-100">{s.id}</div>
                    <div className="text-[11px] text-slate-400">{isFa ? s.labelFa : s.labelEn}</div>
                  </td>
                  <td className="font-mono text-[10px]">
                    <span className={`rounded border px-1.5 py-0.5 ${s.tier === "CORE" ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300" : s.tier === "ADVANCED" ? "border-sky-500/40 bg-sky-500/10 text-sky-300" : "border-amber-500/40 bg-amber-500/10 text-amber-300"}`}>
                      {s.tier}
                    </span>
                  </td>
                  <td className="font-mono text-slate-300">{s.holdingHorizon}</td>
                  <td className="font-mono text-[11px] text-slate-300">{s.riskProfile}</td>
                  <td className="text-[10px] text-emerald-300/90 pr-2">{s.suitableRegimes.join(", ")}</td>
                  <td className="text-[10px] text-rose-300/90">{s.avoidRegimes.join(", ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="rounded-lg border border-slate-800 bg-[#111722] p-4 overflow-x-auto">
          <h3 className="mb-2 text-xs font-semibold text-slate-200">{isFa ? "رتبه‌بندی قدرت نسبی (تعدیل‌شده با نوسان)" : "Cross-Asset Relative Strength Ranking"}</h3>
          {desk.relativeStrengthRanking.length === 0 ? (
            <p className="text-xs text-slate-500">Run a cycle to compute cross-asset relative strength.</p>
          ) : (
            <table className="w-full text-left text-xs font-mono tabular-nums">
              <thead className="border-b border-slate-800 text-[10px] uppercase text-slate-400">
                <tr><th className="py-1.5">Rank</th><th>Symbol</th><th>ROC 10</th><th>ROC 24</th><th>Realized Vol</th><th>RS Score</th></tr>
              </thead>
              <tbody>
                {desk.relativeStrengthRanking.map((r) => (
                  <tr key={r.symbol} className="border-b border-slate-800/60">
                    <td className="py-1.5 text-slate-400">#{r.rank}</td>
                    <td className="font-semibold text-slate-100">{r.symbol}</td>
                    <td className={r.roc10Pct >= 0 ? "text-emerald-300" : "text-rose-300"}>{r.roc10Pct.toFixed(2)}%</td>
                    <td className={r.roc24Pct >= 0 ? "text-emerald-300" : "text-rose-300"}>{r.roc24Pct.toFixed(2)}%</td>
                    <td className="text-slate-300">{r.realizedVolPct.toFixed(2)}%</td>
                    <td className={r.riskAdjustedScore >= 0 ? "text-sky-300" : "text-amber-300"}>{r.riskAdjustedScore.toFixed(2)}</td>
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
      return <div className="rounded-lg border border-slate-800 bg-[#111722] p-6 text-center text-xs text-slate-400">Loading Risk Officer Console...</div>;
    }
    const pr = riskData.portfolioRisk;
    const lim = riskData.configLimits;
    const syms = pr ? Object.keys(pr.correlationMatrix) : [];

    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <div className="rounded-lg border border-slate-800 bg-[#111722] p-3">
            <div className="text-[11px] text-slate-400">Portfolio Heat vs Cap</div>
            <div className={`mt-1 font-mono text-sm font-semibold ${(pr?.portfolioHeatPct ?? 0) >= lim.portfolioHeatLimitPct ? "text-rose-300" : "text-emerald-300"}`}>
              {(pr?.portfolioHeatPct ?? 0).toFixed(2)}% / {lim.portfolioHeatLimitPct.toFixed(2)}%
            </div>
            <div className="font-mono text-[10px] text-slate-500">{fmtUsd(pr?.portfolioHeatUsd ?? 0)} at stop</div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-[#111722] p-3">
            <div className="text-[11px] text-slate-400">Historical VaR / CVaR (95%)</div>
            <div className="mt-1 font-mono text-sm font-semibold text-slate-100">
              {pr?.var95Pct !== null && pr?.var95Pct !== undefined ? `${pr.var95Pct.toFixed(2)}%` : "n/a"} / {pr?.cvar95Pct !== null && pr?.cvar95Pct !== undefined ? `${pr.cvar95Pct.toFixed(2)}%` : "n/a"}
            </div>
            <div className="font-mono text-[10px] text-slate-500">{pr?.sampleReturnCount ?? 0} curve obs (min 12)</div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-[#111722] p-3">
            <div className="text-[11px] text-slate-400">Drift PSI / Calibration</div>
            <div className={`mt-1 font-mono text-sm font-semibold ${riskData.driftPsi >= 0.25 ? "text-amber-300" : "text-emerald-300"}`}>
              {riskData.driftPsi.toFixed(3)} · {riskData.calibrationReport?.status ?? "INSUFFICIENT_DATA"}
            </div>
            <div className="font-mono text-[10px] text-slate-500">Veto threshold: PSI &gt;= 0.35</div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-[#111722] p-3">
            <div className="text-[11px] text-slate-400">Psychology Control</div>
            <div className={`mt-1 font-mono text-sm font-semibold ${pr?.psychologyState.cooldownActive ? "text-amber-300" : "text-emerald-300"}`}>
              {(pr?.psychologyState.riskScaleMultiplier ?? 1).toFixed(2)}x {pr?.psychologyState.cooldownActive ? "(COOLDOWN)" : "(NORMAL)"}
            </div>
            <div className="font-mono text-[10px] text-slate-500">Loss streak: {pr?.psychologyState.consecutiveLosses ?? 0}</div>
          </div>
        </div>

        <div className="rounded-lg border border-slate-800 bg-[#111722] p-4 text-xs">
          <div className="mb-1 flex items-center gap-1.5 font-semibold text-slate-200">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
            <span>Hardcoded Institutional Risk Controls</span>
          </div>
          <div className="grid grid-cols-2 gap-2 font-mono text-[11px] text-slate-300 md:grid-cols-3">
            <div>Max Open Positions: {lim.maxOpenPositions}</div>
            <div>Max Allocation / Asset: {(lim.maxPositionAllocation * 100).toFixed(0)}%</div>
            <div>Min Cash Reserve: {(lim.minCashReserve * 100).toFixed(0)}%</div>
            <div>Max Risk / Trade: {(lim.maxRiskPerTrade * 100).toFixed(2)}%</div>
            <div>Daily DD Breaker: {(lim.maxDailyDrawdown * 100).toFixed(1)}%</div>
            <div>Portfolio Kill Switch: {(lim.maxPortfolioDrawdown * 100).toFixed(1)}%</div>
          </div>
          {pr?.psychologyState.reason && (
            <p className="mt-2 text-[11px] text-slate-400">{pr.psychologyState.reason}</p>
          )}
        </div>

        {pr && syms.length > 0 && (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="rounded-lg border border-slate-800 bg-[#111722] p-4 overflow-x-auto">
              <h3 className="mb-2 text-xs font-semibold text-slate-200">Rolling Return Correlation Matrix</h3>
              <table className="w-full text-left text-xs font-mono tabular-nums">
                <thead className="border-b border-slate-800 text-[10px] text-slate-400">
                  <tr>
                    <th className="py-1">Asset</th>
                    {syms.map((s) => <th key={s}>{s.replace("USDT", "")}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {syms.map((a) => (
                    <tr key={a} className="border-b border-slate-800/60">
                      <td className="py-1.5 font-semibold text-slate-200">{a.replace("USDT", "")}</td>
                      {syms.map((b) => {
                        const v = pr.correlationMatrix[a]?.[b] ?? 0;
                        return (
                          <td key={b} className={a === b ? "text-slate-500" : v >= 0.75 ? "text-amber-300" : v <= -0.2 ? "text-sky-300" : "text-slate-300"}>
                            {v.toFixed(2)}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="rounded-lg border border-slate-800 bg-[#111722] p-4 space-y-2">
              <h3 className="text-xs font-semibold text-slate-200">Inverse-Volatility Risk Parity Target Weights</h3>
              {Object.entries(pr.riskParityWeights).map(([sym, w]) => (
                <div key={sym} className="space-y-1">
                  <div className="flex justify-between font-mono text-[11px]">
                    <span className="text-slate-200">{sym}</span>
                    <span className="text-sky-300">{(w * 100).toFixed(1)}%</span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-slate-800">
                    <div className="h-1.5 rounded-full bg-sky-500" style={{ width: `${Math.min(100, w * 100)}%` }} />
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
      return <div className="rounded-lg border border-slate-800 bg-[#111722] p-6 text-center text-xs text-slate-400">Loading Execution Analytics...</div>;
    }
    const es = execData.executionSummary;
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <div className="rounded-lg border border-slate-800 bg-[#111722] p-3">
            <div className="text-[11px] text-slate-400">Avg Shortfall / Slippage</div>
            <div className="mt-1 font-mono text-sm font-semibold text-amber-300">{(es?.avgShortfallBps ?? 0).toFixed(1)} / {(es?.avgSlippageBps ?? 0).toFixed(1)} bps</div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-[#111722] p-3">
            <div className="text-[11px] text-slate-400">Est. Spread / Sqrt Impact</div>
            <div className="mt-1 font-mono text-sm font-semibold text-slate-100">{(es?.avgSpreadBps ?? 0).toFixed(1)} / {(es?.lastImpactEstimateBps ?? 0).toFixed(1)} bps</div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-[#111722] p-3">
            <div className="text-[11px] text-slate-400">Fill / Rejection Rate</div>
            <div className="mt-1 font-mono text-sm font-semibold text-emerald-300">{(es?.fillRatePct ?? 100).toFixed(1)}% / {(es?.rejectionRatePct ?? 0).toFixed(1)}%</div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-[#111722] p-3">
            <div className="text-[11px] text-slate-400">Total Friction Costs</div>
            <div className="mt-1 font-mono text-sm font-semibold text-rose-300">{fmtUsd(es?.totalFrictionUsd ?? 0)}</div>
          </div>
        </div>

        <div className="rounded-lg border border-slate-800 bg-[#111722] p-4 space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-slate-200">Real Top-20 L2 Order Book Snapshots</h3>
            <span className="text-[10px] text-amber-300">{execData.volumeProfileNote}</span>
          </div>
          {execData.orderBooks.length === 0 ? (
            <p className="text-xs text-slate-500">No order book snapshot yet. Run a cycle to query public Binance depth API.</p>
          ) : (
            <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
              {execData.orderBooks.map((ob) => (
                <div key={ob.symbol} className="rounded border border-slate-800 bg-[#0B0F14] p-2.5 font-mono text-[11px] space-y-0.5">
                  <div className="flex justify-between">
                    <span className="font-semibold text-slate-100">{ob.symbol}</span>
                    <span className={ob.available ? "text-emerald-300" : "text-amber-300"}>{ob.available ? "LIVE L2" : "UNAVAILABLE"}</span>
                  </div>
                  {ob.available ? (
                    <>
                      <div className="text-slate-300">Bid {ob.bestBid} / Ask {ob.bestAsk}</div>
                      <div className="text-slate-400">Spread {ob.spreadBps?.toFixed(2)} bps · Imbal {ob.orderBookImbalance?.toFixed(3)}</div>
                      <div className="text-slate-400">Depth: {fmtUsd(ob.bidDepthUsd ?? 0)} / {fmtUsd(ob.askDepthUsd ?? 0)}</div>
                    </>
                  ) : (
                    <div className="font-sans text-[10px] text-slate-400">{ob.note}</div>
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
      return <div className="rounded-lg border border-slate-800 bg-[#111722] p-6 text-center text-xs text-slate-400">Loading Trade Journal...</div>;
    }
    return (
      <div className="rounded-lg border border-slate-800 bg-[#111722] p-4 space-y-3 overflow-x-auto">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold text-slate-200">Immutable Pre-Trade Thesis & Post-Trade Review ({journal.total})</h3>
          <span className="text-[10px] text-slate-400">Separates process quality from realized PnL outcome</span>
        </div>
        {journal.entries.length === 0 ? (
          <p className="text-xs text-slate-500">No simulated spot positions have been opened yet under v2.0 journal tracking.</p>
        ) : (
          <div className="space-y-2">
            {journal.entries.map((j) => (
              <div key={j.id} className="rounded border border-slate-800/80 bg-[#0B0F14] p-3 text-xs space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-mono">
                    <span className="font-semibold text-slate-100">{j.symbol}</span>
                    <span className={`rounded px-1.5 py-0.5 text-[10px] ${j.status === "OPEN" ? "bg-sky-500/20 text-sky-300" : (j.netPnlUsd ?? 0) >= 0 ? "bg-emerald-500/20 text-emerald-300" : "bg-rose-500/20 text-rose-300"}`}>
                      {j.status} {j.netPnlUsd !== null ? fmtUsd(j.netPnlUsd, true) : ""}
                    </span>
                    <span className="text-[10px] text-slate-400">{j.strategyId} · {j.detailedRegimeAtEntry}</span>
                  </div>
                  <div className="font-mono text-[10px] text-slate-400">
                    Process Score: <span className={j.processQualityScore >= 70 ? "text-emerald-300" : "text-amber-300"}>{j.processQualityScore}/100</span> · Meta P={Math.round(j.metaLabelProbAtEntry * 100)}%
                  </div>
                </div>
                <div className="text-[11px] text-slate-300">Thesis: {j.preTradeThesis}</div>
                {j.criticObjectionsAtEntry.length > 0 && (
                  <div className="text-[10px] text-amber-300">Critic objections at entry: {j.criticObjectionsAtEntry.join(" · ")}</div>
                )}
                {j.mistakeClass && (
                  <div className="pt-1 font-mono text-[10px] text-sky-300">
                    Post-Trade Class: {j.mistakeClass} — <span className="font-sans text-slate-300">{j.outcomeVsProcessNote}</span>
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
      return <div className="rounded-lg border border-slate-800 bg-[#111722] p-6 text-center text-xs text-slate-400">Loading 8-Agent Desk Council...</div>;
    }
    if (!activeEval) {
      return <div className="rounded-lg border border-slate-800 bg-[#111722] p-6 text-center text-xs text-slate-400">No desk council evaluation recorded yet. Run a cycle to convene the 8 deterministic agents.</div>;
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
                    ? "border-sky-500/50 bg-sky-500/20 text-sky-200"
                    : "border-slate-700 bg-[#111722] text-slate-400 hover:text-slate-200"
                }`}
              >
                {e.symbol} {e.croVetoed ? "· VETO" : ""}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2 font-mono text-[11px]">
            <Users className="h-3.5 w-3.5 text-sky-400" />
            <span className="text-slate-300">Proposed: {activeEval.proposedAction} → Final: {activeEval.finalAction}</span>
          </div>
        </div>

        {activeEval.croVetoed && (
          <div className="flex items-center gap-2 rounded-lg border border-rose-500/40 bg-rose-950/25 p-3 text-xs text-rose-200">
            <ShieldAlert className="h-4 w-4 shrink-0 text-rose-400" />
            <span>{activeEval.croVetoReason}</span>
          </div>
        )}

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4">
          {activeEval.agents.map((ag) => (
            <div key={ag.agentId} className="rounded-lg border border-slate-800 bg-[#111722] p-3 text-xs space-y-1.5">
              <div className="flex items-center justify-between gap-1">
                <span className="font-semibold text-slate-100">{ag.roleTitle}</span>
                <span className={`rounded border px-1.5 py-0.5 font-mono text-[9px] uppercase ${verdictBadge(ag.verdict)}`}>{ag.verdict}</span>
              </div>
              <p className="text-[11px] text-slate-300">{ag.summary}</p>
              <div className="space-y-0.5 pt-1 font-mono text-[10px] text-slate-400">
                {ag.keyMetrics.map((m, i) => <div key={i}>• {m}</div>)}
              </div>
            </div>
          ))}
        </div>

        {activeEval.missingDataDisclosures.length > 0 && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-[11px] text-amber-200">
            <span className="font-semibold">Missing Data Disclosures:</span> {activeEval.missingDataDisclosures.join(" | ")}
          </div>
        )}
      </div>
    );
  }

  // 7. RESEARCH LAB (Calibration, PSI, Monte Carlo, Independent Backtester)
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#111722] p-3">
        <div className="text-xs text-slate-300">
          <div className="font-semibold text-slate-100">Quantitative Validation & Stress-Test Lab</div>
          <div className="text-[11px] text-slate-400">Runs Monte Carlo bootstrap (250 paths), Deflated Sharpe haircut, and causal net-of-cost backtests across all 8 strategies.</div>
        </div>
        <button
          type="button"
          disabled={validating}
          onClick={() => void handleRunValidation()}
          className="flex items-center gap-1.5 rounded-md border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-500/25 disabled:opacity-50"
        >
          <FlaskConical className={`h-3.5 w-3.5 ${validating ? "animate-pulse" : ""}`} />
          {validating ? "Running Validation..." : "Run Validation Lab"}
        </button>
      </div>

      {notice && <div className="rounded border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs text-emerald-200">{notice}</div>}

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="rounded-lg border border-slate-800 bg-[#111722] p-4 text-xs space-y-2">
          <h3 className="font-semibold text-slate-200">Probability Calibration & Drift</h3>
          <div className="font-mono text-[11px] text-slate-300">
            Status: <span className="text-sky-300">{desk?.calibrationReport?.status ?? "INSUFFICIENT_DATA"}</span> · ECE:{" "}
            {desk?.calibrationReport?.ece !== null && desk?.calibrationReport?.ece !== undefined ? desk.calibrationReport.ece.toFixed(3) : "n/a"} · Brier:{" "}
            {desk?.calibrationReport?.brierScore !== null && desk?.calibrationReport?.brierScore !== undefined ? desk.calibrationReport.brierScore.toFixed(4) : "n/a"} · PSI:{" "}
            {(desk?.driftPsi ?? 0).toFixed(3)}
          </div>
          {desk?.calibrationReport && desk.calibrationReport.bins.length > 0 ? (
            <table className="w-full text-left font-mono text-[11px]">
              <thead className="border-b border-slate-800 text-[10px] text-slate-400">
                <tr><th className="py-1">Bucket</th><th>Count</th><th>Avg Conf</th><th>Empirical Acc</th></tr>
              </thead>
              <tbody>
                {desk.calibrationReport.bins.map((b) => (
                  <tr key={b.bucket} className="border-b border-slate-800/60">
                    <td className="py-1">{b.bucket}</td>
                    <td>{b.count}</td>
                    <td>{(b.avgConfidence * 100).toFixed(1)}%</td>
                    <td>{(b.empiricalAccuracy * 100).toFixed(1)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="text-[11px] text-slate-500">Awaiting at least 10 resolved horizon predictions for reliability bins.</p>
          )}
        </div>

        <div className="rounded-lg border border-slate-800 bg-[#111722] p-4 text-xs space-y-2">
          <h3 className="font-semibold text-slate-200">Monte Carlo Bootstrap Stress Test</h3>
          {desk?.validationReport ? (
            <div className="space-y-1 font-mono text-[11px] text-slate-300">
              <div>Runs: {desk.validationReport.runs} · Sample Trades: {desk.validationReport.sampleTrades}</div>
              <div>Median Return: {desk.validationReport.medianReturnPct.toFixed(2)}% · P5 Tail: {desk.validationReport.p5ReturnPct.toFixed(2)}%</div>
              <div>P95 Max DD: {desk.validationReport.p95MaxDrawdownPct.toFixed(2)}% · P(DD&gt;15%): {desk.validationReport.probDrawdownOver15Pct.toFixed(1)}%</div>
              <div>Deflated Sharpe Approx: {desk.validationReport.deflatedSharpeApprox !== null ? desk.validationReport.deflatedSharpeApprox.toFixed(2) : "n/a"}</div>
              <div className="pt-1 font-sans text-[11px] text-amber-300">{desk.validationReport.note}</div>
            </div>
          ) : (
            <p className="text-[11px] text-slate-500">Click "Run Validation Lab" to evaluate bootstrap drawdown distributions and Deflated Sharpe.</p>
          )}
        </div>
      </div>

      <div className="rounded-lg border border-slate-800 bg-[#111722] p-4 overflow-x-auto">
        <h3 className="mb-2 text-xs font-semibold text-slate-200">Independent Per-Strategy Causal Backtests (Net of Fees & Slippage)</h3>
        {!desk || desk.strategyBacktests.length === 0 ? (
          <p className="text-xs text-slate-500">Click "Run Validation Lab" to run chronological next-bar open backtests on real market candles.</p>
        ) : (
          <table className="w-full text-left font-mono text-xs tabular-nums">
            <thead className="border-b border-slate-800 text-[10px] uppercase text-slate-400">
              <tr><th className="py-1.5">Strategy</th><th>Trades</th><th>Win Rate</th><th>Net Return</th><th>Max DD</th><th>PF</th><th>Sharpe~</th></tr>
            </thead>
            <tbody>
              {desk.strategyBacktests.map((bt) => (
                <tr key={bt.strategyId} className="border-b border-slate-800/60">
                  <td className="py-1.5 font-semibold text-slate-100">{bt.strategyId}</td>
                  <td>{bt.trades}{!bt.sampleSufficient ? "*" : ""}</td>
                  <td>{bt.winRatePct.toFixed(1)}%</td>
                  <td className={bt.netReturnPct >= 0 ? "text-emerald-300" : "text-rose-300"}>{bt.netReturnPct >= 0 ? "+" : ""}{bt.netReturnPct.toFixed(2)}%</td>
                  <td className="text-slate-300">{bt.maxDrawdownPct.toFixed(2)}%</td>
                  <td>{bt.profitFactor !== null ? bt.profitFactor.toFixed(2) : "n/a"}</td>
                  <td>{bt.sharpeApprox !== null ? bt.sharpeApprox.toFixed(2) : "n/a"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="mt-2 text-[10px] text-slate-500">* Fewer than 8 trades — insufficient statistical sample. Past simulated backtests do not guarantee future performance.</p>
      </div>
    </div>
  );
};
