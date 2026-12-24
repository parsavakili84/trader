import React, { useState } from "react";
import { CheckCircle2, XCircle, AlertTriangle, Shield } from "lucide-react";
import type { AnalysisSnapshot, MarketRegime } from "../quant/types";
import { GlossaryTerm } from "./GlossaryTerm";

interface AdvancedResearchViewProps {
  snapshot: AnalysisSnapshot;
}

type ResearchSubTab = "outcomes" | "regime" | "governance";

const REGIMES: MarketRegime[] = [
  "TRENDING_BULL",
  "TRENDING_BEAR",
  "RANGING",
  "SQUEEZE",
  "HIGH_VOL_SHOCK",
];

function fmtPct(v: number, digits = 1): string {
  return `${(v * 100).toFixed(digits)}%`;
}

function fmtUtcShort(sec: number): string {
  const d = new Date(sec * 1000);
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mi = String(d.getUTCMinutes()).padStart(2, "0");
  return `${mm}-${dd} ${hh}:${mi}`;
}

export const AdvancedResearchView: React.FC<AdvancedResearchViewProps> = ({ snapshot }) => {
  const [subTab, setSubTab] = useState<ResearchSubTab>("outcomes");
  const { research, regime, hygiene } = snapshot;

  return (
    <div className="space-y-4" data-testid="advanced-research-view">
      {/* Sub-navigation bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#2F2A24] pb-3">
        <div className="flex flex-wrap items-center gap-1.5" role="tablist">
          {[
            { id: "outcomes" as const, label: "Outcomes & Calibration" },
            { id: "regime" as const, label: "Regime Matrix & Drift (PSI)" },
            { id: "governance" as const, label: "Champion vs. Shadow & Hygiene Log" },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={subTab === tab.id}
              onClick={() => setSubTab(tab.id)}
              data-testid={`research-tab-${tab.id}`}
              className={`rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
                subTab === tab.id
                  ? "border-[#D4A44A] bg-[#D4A44A]/15 text-[#E2B862]"
                  : "border-[#2F2A24] bg-[#1A1816] text-[#A69B8A] hover:border-[#3D362E] hover:text-[#F2ECE1]"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="text-xs font-mono tabular-nums text-[#A69B8A]">
          Unique Alerts: <span className="text-[#F2ECE1]">{research.uniqueAlertsCount}</span>
          <span className="mx-2 text-[#5A5045]">·</span>
          Horizon Rows: <span className="text-[#F2ECE1]">{research.horizonRowsCount}</span>
          <span className="mx-2 text-[#5A5045]">·</span>
          Excluded (Pending/Gap):{" "}
          <span className="text-[#E5B87A]">{research.excludedPendingOrGapCount}</span>
        </div>
      </div>

      {/* TAB 1: OUTCOMES & CALIBRATION */}
      {subTab === "outcomes" && (
        <div className="space-y-4">
          {/* Top KPI Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-lg border border-[#2F2A24] bg-[#1A1816] p-4">
              <div className="text-xs text-[#A69B8A]">Unique Historical Alerts</div>
              <div className="mt-1 text-2xl font-semibold font-mono tabular-nums text-[#F2ECE1]">
                {research.uniqueAlertsCount}
              </div>
              <div className="mt-1 text-[11px] text-[#A69B8A]">
                Separated from {research.horizonRowsCount} total horizon rows (4/12/24 bars)
              </div>
            </div>

            <div className="rounded-lg border border-[#2F2A24] bg-[#1A1816] p-4">
              <div className="text-xs text-[#A69B8A]">Control Group Lift (12-bar)</div>
              <div
                className={`mt-1 text-2xl font-semibold font-mono tabular-nums ${
                  research.controlLift.liftPctPoints >= 0 ? "text-[#2F9E7F]" : "text-[#C85A4E]"
                }`}
              >
                {research.controlLift.liftPctPoints >= 0 ? "+" : ""}
                {research.controlLift.liftPctPoints.toFixed(1)} pp
              </div>
              <div className="mt-1 text-[11px] text-[#A69B8A] font-mono tabular-nums">
                Alerts {fmtPct(research.controlLift.alertWilson.rate)} vs NO_ALERT{" "}
                {fmtPct(research.controlLift.controlWilson.rate)} (N={research.controlLift.controlSamples})
              </div>
            </div>

            <div className="rounded-lg border border-[#2F2A24] bg-[#1A1816] p-4">
              <div className="text-xs text-[#A69B8A]">Brier Score / ECE</div>
              <div className="mt-1 text-2xl font-semibold font-mono tabular-nums text-[#F2ECE1]">
                {research.brierScore.toFixed(3)}{" "}
                <span className="text-sm font-normal text-[#A69B8A]">
                  / {research.ece.toFixed(3)}
                </span>
              </div>
              <div className="mt-1 text-[11px] text-[#A69B8A]">
                Lower is better · 0.25 = uninformative coin-flip baseline
              </div>
            </div>

            <div className="rounded-lg border border-[#2F2A24] bg-[#1A1816] p-4">
              <div className="text-xs text-[#A69B8A]">Expectancy vs Control (R)</div>
              <div className="mt-1 text-2xl font-semibold font-mono tabular-nums text-[#F2ECE1]">
                {research.controlLift.alertAvgExpectancyR >= 0 ? "+" : ""}
                {research.controlLift.alertAvgExpectancyR.toFixed(2)}R
              </div>
              <div className="mt-1 text-[11px] text-[#A69B8A] font-mono tabular-nums">
                NO_ALERT baseline:{" "}
                {research.controlLift.controlAvgExpectancyR >= 0 ? "+" : ""}
                {research.controlLift.controlAvgExpectancyR.toFixed(2)}R · adverse_first
              </div>
            </div>
          </div>

          {/* MFE / MAE Horizon Table + Calibration Reliability Diagram */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Horizon MFE / MAE + Wilson CI Table */}
            <section className="lg:col-span-7 rounded-lg border border-[#2F2A24] bg-[#1A1816] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-[#F2ECE1]">
                    Outcome Tracker (<GlossaryTerm term="MFE / MAE" /> &amp; Wilson 95% CI)
                  </h3>
                  <p className="text-xs text-[#A69B8A] mt-0.5">
                    Conservative <code className="font-mono text-[#E7E0D3]">adverse_first</code>{" "}
                    tie-breaking. PENDING and INCOMPLETE_GAP rows are excluded from precision denominators.
                  </p>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs font-mono tabular-nums">
                  <thead>
                    <tr className="border-b border-[#2F2A24] text-[#A69B8A] font-sans">
                      <th className="py-2 pr-3 font-medium">Horizon</th>
                      <th className="py-2 pr-3 font-medium">Resolved N</th>
                      <th className="py-2 pr-3 font-medium">1R Hit Rate</th>
                      <th className="py-2 pr-3 font-medium">Wilson 95% CI</th>
                      <th className="py-2 pr-3 font-medium">2R Hit Rate</th>
                      <th className="py-2 pr-3 font-medium">Median MFE</th>
                      <th className="py-2 font-medium">Median MAE</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#2F2A24]/70">
                    {research.horizonStats.map((h) => (
                      <tr key={h.horizonBars} className="text-[#E7E0D3]">
                        <td className="py-2.5 pr-3 font-semibold text-[#E2B862]">
                          {h.horizonBars} bars
                        </td>
                        <td className="py-2.5 pr-3">{h.wilson.n}</td>
                        <td className="py-2.5 pr-3 text-[#6FD4B8]">
                          {fmtPct(h.wilson.rate)}
                        </td>
                        <td className="py-2.5 pr-3 text-[#E7E0D3]">
                          [{fmtPct(h.wilson.low)}, {fmtPct(h.wilson.high)}]
                        </td>
                        <td className="py-2.5 pr-3">{fmtPct(h.win2RRate)}</td>
                        <td className="py-2.5 pr-3 text-[#2F9E7F]">
                          +{h.medianMfeR.toFixed(2)}R
                        </td>
                        <td className="py-2.5 text-[#C85A4E]">-{h.medianMaeR.toFixed(2)}R</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Recent Horizon Outcomes Table */}
              <div className="pt-2 border-t border-[#2F2A24]/80">
                <h4 className="text-xs font-semibold text-[#E7E0D3] mb-2">
                  Recent Horizon Rows (Latest 12 Evaluated)
                </h4>
                <div className="max-h-52 overflow-y-auto">
                  <table className="w-full text-left text-[11px] font-mono tabular-nums">
                    <thead className="sticky top-0 bg-[#1A1816] border-b border-[#2F2A24] text-[#A69B8A] font-sans">
                      <tr>
                        <th className="py-1.5 pr-2 font-medium">Alert UTC</th>
                        <th className="py-1.5 pr-2 font-medium">Dir</th>
                        <th className="py-1.5 pr-2 font-medium">Horizon</th>
                        <th className="py-1.5 pr-2 font-medium">MFE</th>
                        <th className="py-1.5 pr-2 font-medium">MAE</th>
                        <th className="py-1.5 font-medium">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#2F2A24]/50">
                      {research.outcomes.slice(-12).reverse().map((row, idx) => (
                        <tr key={`${row.alertId}-${row.horizonBars}-${idx}`} className="text-[#E7E0D3]">
                          <td className="py-1.5 pr-2">{fmtUtcShort(row.alertTime)}</td>
                          <td
                            className={`py-1.5 pr-2 ${
                              row.direction === "BULLISH" ? "text-[#2F9E7F]" : "text-[#C85A4E]"
                            }`}
                          >
                            {row.direction}
                          </td>
                          <td className="py-1.5 pr-2">{row.horizonBars}b</td>
                          <td className="py-1.5 pr-2 text-[#6FD4B8]">+{row.mfeR.toFixed(2)}R</td>
                          <td className="py-1.5 pr-2 text-[#E59288]">-{row.maeR.toFixed(2)}R</td>
                          <td className="py-1.5">
                            <span
                              className={
                                row.status.startsWith("WIN")
                                  ? "text-[#2F9E7F]"
                                  : row.status === "LOSS_INVALIDATED"
                                    ? "text-[#C85A4E]"
                                    : row.status === "PENDING" || row.status === "INCOMPLETE_GAP"
                                      ? "text-[#E5B87A]"
                                      : "text-[#A69B8A]"
                              }
                            >
                              {row.status}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </section>

            {/* SVG Calibration Reliability Diagram */}
            <section className="lg:col-span-5 rounded-lg border border-[#2F2A24] bg-[#1A1816] p-4 space-y-3">
              <div>
                <h3 className="text-sm font-semibold text-[#F2ECE1]">
                  Calibration Reliability Diagram
                </h3>
                <p className="text-xs text-[#A69B8A] mt-0.5">
                  Predicted confidence vs observed 12-bar hit rate with Wilson 95% error bars.
                </p>
              </div>

              <div className="rounded-md border border-[#2F2A24] bg-[#121110] p-3">
                <svg
                  viewBox="0 0 320 230"
                  className="w-full h-56"
                  role="img"
                  aria-label="Calibration reliability diagram showing predicted vs observed hit rates"
                >
                  {/* Plot frame */}
                  <rect
                    x="42"
                    y="14"
                    width="260"
                    height="180"
                    fill="none"
                    stroke="#2F2A24"
                    strokeWidth="1"
                  />
                  {/* Grid + labels */}
                  {[0, 0.25, 0.5, 0.75, 1].map((t) => {
                    const y = 194 - t * 180;
                    const x = 42 + t * 260;
                    return (
                      <g key={t}>
                        <line
                          x1="42"
                          y1={y}
                          x2="302"
                          y2={y}
                          stroke="#221F1C"
                          strokeWidth="1"
                        />
                        <text
                          x="36"
                          y={y + 3}
                          textAnchor="end"
                          fill="#847A6C"
                          fontSize="9"
                          fontFamily="IBM Plex Mono, monospace"
                        >
                          {Math.round(t * 100)}%
                        </text>
                        <text
                          x={x}
                          y="208"
                          textAnchor="middle"
                          fill="#847A6C"
                          fontSize="9"
                          fontFamily="IBM Plex Mono, monospace"
                        >
                          {Math.round(t * 100)}%
                        </text>
                      </g>
                    );
                  })}

                  {/* Perfect calibration diagonal */}
                  <line
                    x1="42"
                    y1="194"
                    x2="302"
                    y2="14"
                    stroke="#5A5045"
                    strokeWidth="1.2"
                    strokeDasharray="4 4"
                  />

                  {/* Points + Wilson error bars */}
                  {research.calibrationBins
                    .filter((b) => b.n > 0)
                    .map((b) => {
                      const cx = 42 + b.meanPredicted * 260;
                      const cy = 194 - b.observedHitRate * 180;
                      const yLow = 194 - b.wilsonLow * 180;
                      const yHigh = 194 - b.wilsonHigh * 180;
                      return (
                        <g key={b.label}>
                          <line
                            x1={cx}
                            y1={yHigh}
                            x2={cx}
                            y2={yLow}
                            stroke="#D4A44A"
                            strokeWidth="1.5"
                            opacity="0.7"
                          />
                          <line
                            x1={cx - 4}
                            y1={yHigh}
                            x2={cx + 4}
                            y2={yHigh}
                            stroke="#D4A44A"
                            strokeWidth="1.2"
                          />
                          <line
                            x1={cx - 4}
                            y1={yLow}
                            x2={cx + 4}
                            y2={yLow}
                            stroke="#D4A44A"
                            strokeWidth="1.2"
                          />
                          <circle cx={cx} cy={cy} r="4" fill="#D4A44A" stroke="#121110" strokeWidth="1.5" />
                        </g>
                      );
                    })}

                  <text
                    x="172"
                    y="224"
                    textAnchor="middle"
                    fill="#A69B8A"
                    fontSize="10"
                  >
                    Predicted Probability Bin
                  </text>
                </svg>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-[11px] font-mono tabular-nums">
                  <thead>
                    <tr className="border-b border-[#2F2A24] text-[#A69B8A] font-sans">
                      <th className="py-1.5 pr-2 font-medium">Bin</th>
                      <th className="py-1.5 pr-2 font-medium">N</th>
                      <th className="py-1.5 pr-2 font-medium">Pred</th>
                      <th className="py-1.5 font-medium">Observed (95% CI)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#2F2A24]/60">
                    {research.calibrationBins.map((b) => (
                      <tr key={b.label} className="text-[#E7E0D3]">
                        <td className="py-1.5 pr-2">{b.label}</td>
                        <td className="py-1.5 pr-2">{b.n}</td>
                        <td className="py-1.5 pr-2">
                          {b.n > 0 ? fmtPct(b.meanPredicted) : "—"}
                        </td>
                        <td className="py-1.5">
                          {b.n > 0
                            ? `${fmtPct(b.observedHitRate)} [${fmtPct(b.wilsonLow)}–${fmtPct(b.wilsonHigh)}]`
                            : "No samples"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        </div>
      )}

      {/* TAB 2: REGIME MATRIX & FEATURE DRIFT (PSI) */}
      {subTab === "regime" && (
        <div className="space-y-4">
          {/* Active Regime Summary */}
          <section className="rounded-lg border border-[#2F2A24] bg-[#1A1816] p-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <div className="text-xs text-[#A69B8A]">Active Hysteresis Regime</div>
                <div className="mt-1 flex flex-wrap items-center gap-2.5">
                  <span className="text-lg font-semibold font-mono text-[#E2B862]">
                    {regime.current}
                  </span>
                  {regime.lowLiqChop && (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#E5B87A]">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      LOW_LIQ_CHOP ACTIVE
                    </span>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs font-mono tabular-nums text-[#E7E0D3]">
                <div>
                  <span className="text-[#A69B8A] font-sans block text-[11px]">Hysteresis Streak</span>
                  {regime.barsInRegime} bars (min {regime.hysteresisThreshold})
                </div>
                <div>
                  <span className="text-[#A69B8A] font-sans block text-[11px]">ADX(14)</span>
                  {regime.adx.toFixed(1)}
                </div>
                <div>
                  <span className="text-[#A69B8A] font-sans block text-[11px]">RVOL(20)</span>
                  {regime.rvol.toFixed(2)}x
                </div>
                <div>
                  <span className="text-[#A69B8A] font-sans block text-[11px]">ATR Z-Score</span>
                  {regime.atrZScore.toFixed(2)}σ
                </div>
                <div>
                  <span className="text-[#A69B8A] font-sans block text-[11px]">BB/KC Squeeze</span>
                  {regime.squeezeActive ? "Active" : "Inactive"}
                </div>
              </div>
            </div>
          </section>

          {/* Regime Compatibility Matrix */}
          <section className="rounded-lg border border-[#2F2A24] bg-[#1A1816] p-4 space-y-3">
            <div>
              <h3 className="text-sm font-semibold text-[#F2ECE1]">
                Regime Compatibility Matrix
              </h3>
              <p className="text-xs text-[#A69B8A] mt-0.5">
                Active regime column (<span className="font-mono text-[#E2B862]">{regime.current}</span>) is
                highlighted. Avoid classes historically produce higher adverse excursion in mismatched regimes.
              </p>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[#2F2A24] text-[#A69B8A]">
                    <th className="py-2 pr-3 font-medium">Strategy Archetype</th>
                    {REGIMES.map((r) => (
                      <th
                        key={r}
                        className={`py-2 px-2.5 font-mono text-[11px] font-medium ${
                          r === regime.current ? "text-[#E2B862] bg-[#D4A44A]/10" : ""
                        }`}
                      >
                        {r}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#2F2A24]/70">
                  {regime.compatibilityMatrix.map((row) => (
                    <tr key={row.strategy}>
                      <td className="py-2.5 pr-3 font-medium text-[#E7E0D3]">{row.strategy}</td>
                      {REGIMES.map((r) => {
                        const fit = row.scores[r];
                        const color =
                          fit === "Aligned"
                            ? "text-[#2F9E7F]"
                            : fit === "Caution"
                              ? "text-[#E5B87A]"
                              : "text-[#C85A4E]";
                        return (
                          <td
                            key={r}
                            className={`py-2.5 px-2.5 font-medium ${color} ${
                              r === regime.current ? "bg-[#D4A44A]/10 font-semibold" : ""
                            }`}
                          >
                            {fit}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Feature Drift Monitor (PSI) */}
          <section className="rounded-lg border border-[#2F2A24] bg-[#1A1816] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-[#F2ECE1]">
                  Feature Drift Monitor (<GlossaryTerm term="PSI" />)
                </h3>
                <p className="text-xs text-[#A69B8A] mt-0.5">
                  Compares baseline historical window vs recent 60-bar distribution (&lt;0.10 Stable · 0.10–0.25 Moderate · ≥0.25 Drift Warning).
                </p>
              </div>
              <span className="text-xs font-mono tabular-nums text-[#E7E0D3]">
                Max PSI: <strong className="text-[#F2ECE1]">{research.maxPsi.toFixed(3)}</strong>
              </span>
            </div>

            <div className="space-y-3">
              {research.driftFeatures.map((df) => {
                const widthPct = Math.min(100, Math.max(4, (df.psi / 0.4) * 100));
                const barColor =
                  df.status === "DRIFT"
                    ? "bg-[#C85A4E]"
                    : df.status === "MODERATE"
                      ? "bg-[#D18A3B]"
                      : "bg-[#2F9E7F]";
                const textColor =
                  df.status === "DRIFT"
                    ? "text-[#C85A4E]"
                    : df.status === "MODERATE"
                      ? "text-[#E5B87A]"
                      : "text-[#2F9E7F]";
                return (
                  <div key={df.feature} className="space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-[#E7E0D3]">{df.feature}</span>
                      <span className="font-mono tabular-nums text-[#A69B8A]">
                        Base {df.baselineMean.toFixed(3)} → Recent {df.recentMean.toFixed(3)} ·{" "}
                        <span className={`font-semibold ${textColor}`}>
                          PSI {df.psi.toFixed(3)} ({df.status})
                        </span>
                      </span>
                    </div>
                    <div className="h-2 w-full rounded-xs bg-[#221F1C] overflow-hidden">
                      <div
                        className={`h-full ${barColor} transition-all`}
                        style={{ width: `${widthPct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      )}

      {/* TAB 3: CHAMPION VS SHADOW & HYGIENE LOG */}
      {subTab === "governance" && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Champion vs Shadow Conjunctive Gate Checklist */}
          <section className="lg:col-span-7 rounded-lg border border-[#2F2A24] bg-[#1A1816] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-[#F2ECE1] flex items-center gap-1.5">
                  <Shield className="h-4 w-4 text-[#D4A44A]" />
                  Champion vs. Shadow Conjunctive Gate Checklist
                </h3>
                <p className="text-xs text-[#A69B8A] mt-0.5">
                  Read-only governance audit: all gates must pass conjunctively before any manual review. Auto-promotion is permanently disabled.
                </p>
              </div>
              <span
                className={`text-xs font-semibold ${
                  research.allGatesPassed ? "text-[#2F9E7F]" : "text-[#E5B87A]"
                }`}
              >
                {research.allGatesPassed ? "All Gates Passed (Manual Review)" : "Hold Champion"}
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[#2F2A24] text-[#A69B8A]">
                    <th className="py-2 pr-3 font-medium">Gate</th>
                    <th className="py-2 pr-3 font-medium">Champion</th>
                    <th className="py-2 pr-3 font-medium">Shadow</th>
                    <th className="py-2 pr-3 font-medium">Threshold</th>
                    <th className="py-2 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#2F2A24]/70">
                  {research.championVsShadowGates.map((g) => (
                    <tr key={g.id} className="text-[#E7E0D3]">
                      <td className="py-2.5 pr-3 font-medium">{g.label}</td>
                      <td className="py-2.5 pr-3 font-mono tabular-nums text-[#A69B8A]">
                        {g.championValue}
                      </td>
                      <td className="py-2.5 pr-3 font-mono tabular-nums text-[#E2B862]">
                        {g.shadowValue}
                      </td>
                      <td className="py-2.5 pr-3 font-mono tabular-nums text-[#A69B8A]">
                        {g.threshold}
                      </td>
                      <td className="py-2.5">
                        {g.passed ? (
                          <span className="inline-flex items-center gap-1 text-[#2F9E7F] font-medium">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            Pass
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[#C85A4E] font-medium">
                            <XCircle className="h-3.5 w-3.5" />
                            Fail
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Data Hygiene Gate & Read-Only Event Log */}
          <section className="lg:col-span-5 rounded-lg border border-[#2F2A24] bg-[#1A1816] p-4 space-y-3">
            <div>
              <h3 className="text-sm font-semibold text-[#F2ECE1]">
                Data Hygiene Gate &amp; Read-Only Audit Log
              </h3>
              <p className="text-xs text-[#A69B8A] mt-0.5">
                Closed candles only · bad-tick filtering · gap detection · feed freshness check.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2.5 text-xs font-mono tabular-nums border-y border-[#2F2A24]/80 py-3">
              <div>
                <span className="text-[#A69B8A] font-sans block text-[11px]">Gate Status</span>
                <span
                  className={
                    hygiene.status === "HEALTHY"
                      ? "text-[#2F9E7F] font-semibold"
                      : hygiene.status === "DEGRADED"
                        ? "text-[#E5B87A] font-semibold"
                        : "text-[#C85A4E] font-semibold"
                  }
                >
                  {hygiene.status} ({hygiene.passRatePct.toFixed(1)}%)
                </span>
              </div>
              <div>
                <span className="text-[#A69B8A] font-sans block text-[11px]">Clean / Raw Bars</span>
                <span className="text-[#F2ECE1]">
                  {hygiene.cleanCount} / {hygiene.rawCount}
                </span>
              </div>
              <div>
                <span className="text-[#A69B8A] font-sans block text-[11px]">Unclosed / Bad Ticks</span>
                <span className="text-[#E7E0D3]">
                  {hygiene.unclosedDropped} / {hygiene.badTicksRejected}
                </span>
              </div>
              <div>
                <span className="text-[#A69B8A] font-sans block text-[11px]">Missing-Bar Gaps</span>
                <span className={hygiene.gapsDetected > 0 ? "text-[#E5B87A]" : "text-[#2F9E7F]"}>
                  {hygiene.gapsDetected}
                </span>
              </div>
            </div>

            <div className="space-y-1.5 max-h-56 overflow-y-auto text-xs">
              {hygiene.issues.length === 0 ? (
                <div className="rounded-md border border-[#2F9E7F]/30 bg-[#2F9E7F]/12 px-3 py-2 text-[#6FD4B8]">
                  All closed candles passed integrity checks with zero missing-bar gaps or anomalous ticks.
                </div>
              ) : (
                hygiene.issues.map((issue, idx) => (
                  <div
                    key={idx}
                    className="rounded-md border border-[#2F2A24] bg-[#141210] px-3 py-2"
                  >
                    <div className="flex items-center justify-between font-mono text-[11px]">
                      <span
                        className={
                          issue.severity === "error"
                            ? "text-[#C85A4E]"
                            : issue.severity === "warn"
                              ? "text-[#E5B87A]"
                              : "text-[#E2B862]"
                        }
                      >
                        {issue.code}
                      </span>
                      {issue.barTime && (
                        <span className="text-[#847A6C]">{fmtUtcShort(issue.barTime)}</span>
                      )}
                    </div>
                    <p className="mt-0.5 text-[#E7E0D3]">{issue.message}</p>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  );
};
