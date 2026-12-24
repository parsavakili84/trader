import React, { useState } from "react";
import { Layers, CheckCircle2, Clock, Shield, ArrowUpRight, ArrowDownRight } from "lucide-react";
import type { SmcPlaybookSnapshot } from "../quant/types";

interface SmcPlaybookPanelProps {
  symbol: string;
  playbook: SmcPlaybookSnapshot;
  lang: "en" | "fa";
}

function fmtUsd(v: number): string {
  const d = v >= 1000 ? 2 : v >= 10 ? 3 : 4;
  return `$${v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`;
}

export const SmcPlaybookPanel: React.FC<SmcPlaybookPanelProps> = ({
  symbol,
  playbook,
  lang,
}) => {
  const isFa = lang === "fa";
  const [tab, setTab] = useState<"mirza" | "ifvg">("mirza");
  const { session, mirzaOb, ifvgZones } = playbook;

  const sessionColor =
    session.priority === "PRIORITY_1"
      ? "text-[#2F9E7F]"
      : session.priority === "PRIORITY_2"
        ? "text-[#E2B862]"
        : "text-[#E5B87A]";

  return (
    <section
      className="rounded-lg border border-[#2F2A24] bg-[#1A1816] p-4 space-y-3.5"
      data-testid="smc-playbook-panel"
    >
      {/* Header + Sub-tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[#2F2A24]/80">
        <div className="flex items-center gap-2">
          <Layers className="h-4 w-4 text-[#D4A44A]" />
          <h3 className="text-sm font-semibold text-[#F2ECE1]">
            {isFa
              ? `موتور اسمارت‌مانی 1H OB و IFVG (${symbol})`
              : `1H OB SMC (3-Step) & IFVG V2 Playbook (${symbol})`}
          </h3>
        </div>

        <div className="flex items-center gap-1" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "mirza"}
            onClick={() => setTab("mirza")}
            data-testid="smc-tab-mirza"
            className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
              tab === "mirza"
                ? "border-[#D18A3B]/70 bg-[#D18A3B]/15 text-[#E5B87A]"
                : "border-[#2F2A24] bg-[#141210] text-[#A69B8A] hover:text-[#E7E0D3]"
            }`}
          >
            {isFa ? "اوردربلاک 1H (۳ مرحله‌ای)" : "1H OB · 3-Step SMC"}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "ifvg"}
            onClick={() => setTab("ifvg")}
            data-testid="smc-tab-ifvg"
            className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
              tab === "ifvg"
                ? "border-[#D4A44A]/70 bg-[#D4A44A]/15 text-[#E2B862]"
                : "border-[#2F2A24] bg-[#141210] text-[#A69B8A] hover:text-[#E7E0D3]"
            }`}
          >
            {isFa ? `ناحیه IFVG (${ifvgZones.length})` : `IFVG V2 (${ifvgZones.length})`}
          </button>
        </div>
      </div>

      {/* Gold Session Priority Strip (from Mirza PDF Section 1) */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#2F2A24] bg-[#141210] px-3 py-2 text-xs">
        <div className="flex items-center gap-2">
          <span className={`font-semibold font-mono ${sessionColor}`}>
            {session.session.replace(/_/g, " ")}
          </span>
          <span className="text-[#847A6C] font-mono">({String(session.utcHour).padStart(2, "0")}:00 UTC)</span>
        </div>
        <span className="text-[11px] text-[#E7E0D3]">
          {isFa ? session.noteFa : session.noteEn}
        </span>
      </div>

      {/* TAB 1: MIRZA 1H ORDER BLOCK 3-STEP SMC */}
      {tab === "mirza" && (
        <div className="space-y-3">
          {/* Top Bias & Coordinates */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pb-3 border-b border-[#2F2A24]/80 text-xs font-mono tabular-nums">
            <div>
              <span className="block font-sans text-[11px] text-[#A69B8A]">
                {isFa ? "جهت OB / سوگیری" : "OB Bias & Mode"}
              </span>
              <span
                className={`mt-0.5 inline-flex items-center gap-1 font-semibold ${
                  mirzaOb.direction === "BULLISH" ? "text-[#2F9E7F]" : "text-[#C85A4E]"
                }`}
              >
                {mirzaOb.direction === "BULLISH" ? (
                  <ArrowUpRight className="h-3.5 w-3.5" />
                ) : (
                  <ArrowDownRight className="h-3.5 w-3.5" />
                )}
                {mirzaOb.direction}
              </span>
              <span className="block text-[10px] text-[#A69B8A] font-sans">
                {mirzaOb.mode === "X_CHOCH_SWEEP" ? "X-CHoCH Wick Sweep" : "Standard CHoCH + IDM"}
              </span>
            </div>

            <div>
              <span className="block font-sans text-[11px] text-[#A69B8A]">
                {isFa ? "محدوده POI و نقطه C" : "OB Zone & Point C"}
              </span>
              <span className="mt-0.5 block font-semibold text-[#F2ECE1]">
                {fmtUsd(mirzaOb.poiLower)}–{fmtUsd(mirzaOb.poiUpper)}
              </span>
              <span className="block text-[10px] text-[#E5B87A]">
                C: {fmtUsd(mirzaOb.pointC)}
              </span>
            </div>

            <div>
              <span className="block font-sans text-[11px] text-[#A69B8A]">
                {isFa ? "نقطه ورود و استاپ ۲مرحله‌ای" : "Entry & 2-Stage Safe SL"}
              </span>
              <span className="mt-0.5 block font-semibold text-[#E2B862]">
                {fmtUsd(mirzaOb.entryLevel)}
              </span>
              <span className="block text-[10px] text-[#E59288]">
                SL: {fmtUsd(mirzaOb.stage2SafeStopLoss)}{" "}
                {mirzaOb.stopAdjustedByHalfRule ? "(Half-Rule → C)" : "(OB+Spread)"}
              </span>
            </div>

            <div>
              <span className="block font-sans text-[11px] text-[#A69B8A]">
                {isFa ? "تارگت‌های خروج پله‌ای" : "Partial Close Targets"}
              </span>
              <span className="mt-0.5 block font-semibold text-[#6FD4B8]">
                1.5R {fmtUsd(mirzaOb.target1_5R)}
              </span>
              <span className="block text-[10px] text-[#2F9E7F]/90">
                2R {fmtUsd(mirzaOb.target2R)} · 3R {fmtUsd(mirzaOb.target3R)}
              </span>
            </div>
          </div>

          {/* 3-Step Checklist (Rule of 3rd Candle -> CHoCH -> IDM/X-CHoCH -> Single Candle) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
            {mirzaOb.checklistSteps.map((st) => (
              <div
                key={st.step}
                className={`flex items-start gap-2 rounded-md border px-3 py-2 ${
                  st.passed
                    ? "border-[#2F9E7F]/35 bg-[#2F9E7F]/12 text-[#E7E0D3]"
                    : "border-[#2F2A24] bg-[#141210] text-[#E7E0D3]"
                }`}
              >
                {st.passed ? (
                  <CheckCircle2 className="h-3.5 w-3.5 mt-0.5 shrink-0 text-[#2F9E7F]" />
                ) : (
                  <Clock className="h-3.5 w-3.5 mt-0.5 shrink-0 text-[#D4A44A]" />
                )}
                <span>{isFa ? st.labelFa : st.labelEn}</span>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#A69B8A] pt-1">
            <span>
              {isFa
                ? `فیلتر Gann Box (۰–۱.۵): ${mirzaOb.gannBoxFilteredOutCount} ناحیه پرریسک حذف شد · قانون حداکثر ۲ استاپ در یک ناحیه بزرگ.`
                : `Gann Box 0–1.5x filter pruned ${mirzaOb.gannBoxFilteredOutCount} extended OBs · Max 2 stops per big HTF zone.`}
            </span>
            <span className="font-mono text-[#847A6C]">
              Stage-1 SL {fmtUsd(mirzaOb.stage1StopLoss)} → Stage-2 {fmtUsd(mirzaOb.stage2SafeStopLoss)}
            </span>
          </div>
        </div>
      )}

      {/* TAB 2: INVERSION FVG (IFVG V1/V2) */}
      {tab === "ifvg" && (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#A69B8A]">
            <span className="inline-flex items-center gap-1.5">
              <Shield className="h-3.5 w-3.5 text-[#2F9E7F]" />
              {isFa
                ? "منطق IFVG_V1 / IFVG_V2 (ابطال با کلوز کندل + هم‌جهتی ساختار + ریتست · بدون ترید خودکار)"
                : "Matches IFVG_V1 / IFVG_V2 closed-candle invalidation & HTF swing filter (Read-Only · AutoTrade = false)"}
            </span>
          </div>

          {ifvgZones.length === 0 ? (
            <div className="rounded-md border border-[#2F2A24] bg-[#141210] px-3 py-3 text-xs text-[#A69B8A]">
              {isFa
                ? "در بازه اخیر هنوز هیچ ناحیه FVG ابطال‌شده (IFVG) ثبت نشده است."
                : "No inverted Fair Value Gaps (IFVG) detected inside the trailing 120 closed bars."}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs font-mono tabular-nums">
                <thead>
                  <tr className="border-b border-[#2F2A24] text-[#A69B8A] font-sans">
                    <th className="py-1.5 pr-3 font-medium">Direction</th>
                    <th className="py-1.5 pr-3 font-medium">IFVG Zone</th>
                    <th className="py-1.5 pr-3 font-medium">Structural SL</th>
                    <th className="py-1.5 pr-3 font-medium">1.5R / 2R</th>
                    <th className="py-1.5 pr-3 font-medium">HTF Bias</th>
                    <th className="py-1.5 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#2F2A24]/70">
                  {ifvgZones.map((z) => {
                    const isBull = z.invertedDirection === "BULLISH";
                    return (
                      <tr key={z.id} className="text-[#E7E0D3]">
                        <td className={`py-2 pr-3 font-semibold ${isBull ? "text-[#2F9E7F]" : "text-[#C85A4E]"}`}>
                          {z.invertedDirection} IFVG
                        </td>
                        <td className="py-2 pr-3">
                          {fmtUsd(z.lower)} – {fmtUsd(z.upper)}
                        </td>
                        <td className="py-2 pr-3 text-[#E59288]">{fmtUsd(z.structuralSl)}</td>
                        <td className="py-2 pr-3 text-[#6FD4B8]">
                          {fmtUsd(z.target1_5R)} / {fmtUsd(z.target2R)}
                        </td>
                        <td className="py-2 pr-3 font-sans">
                          <span className={z.htfContextAligned ? "text-[#2F9E7F]" : "text-[#E5B87A]"}>
                            {z.htfContextAligned ? "Aligned" : "Counter-HTF"}
                          </span>
                        </td>
                        <td className="py-2 font-sans">
                          <span
                            className={
                              z.status === "RETEST_SIGNAL"
                                ? "text-[#E2B862] font-semibold"
                                : z.status === "EXPIRED"
                                  ? "text-[#847A6C]"
                                  : "text-[#E5B87A]"
                            }
                          >
                            {z.status === "RETEST_SIGNAL"
                              ? "Retest Signal"
                              : z.status === "EXPIRED"
                                ? "Expired"
                                : "Awaiting Retest"}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
