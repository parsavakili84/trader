import React, { useState, useEffect } from "react";
import { Sparkles, FileText, AlertCircle, CheckSquare, Loader2 } from "lucide-react";
import { getApiUrl, hasApiBackend } from "../quant/apiBase";
import { buildDeterministicBriefing } from "../quant/engine";
import type { AnalysisSnapshot, BriefingResult } from "../quant/types";

interface BriefingPanelProps {
  snapshot: AnalysisSnapshot;
  sharedContradictions?: string[];
}

export const BriefingPanel: React.FC<BriefingPanelProps> = ({
  snapshot,
  sharedContradictions,
}) => {
  const [briefing, setBriefing] = useState<BriefingResult>(() =>
    buildDeterministicBriefing(snapshot, sharedContradictions)
  );
  const [loading, setLoading] = useState(false);

  // Refresh deterministic template whenever snapshot or shared contradictions change
  useEffect(() => {
    setBriefing(buildDeterministicBriefing(snapshot, sharedContradictions));
  }, [snapshot, sharedContradictions]);

  const handleRunGeminiCheck = async () => {
    setLoading(true);
    const topAlert = snapshot.alerts[0] ?? null;
    const h12 = snapshot.research.horizonStats.find((h) => h.horizonBars === 12);

    const compactPayload = {
      symbol: snapshot.symbol,
      timeframe: snapshot.timeframe,
      dataSource: snapshot.dataSource,
      venueUsed: snapshot.venueUsed,
      hygiene: {
        status: snapshot.hygiene.status,
        cleanCount: snapshot.hygiene.cleanCount,
        gapsDetected: snapshot.hygiene.gapsDetected,
        passRatePct: snapshot.hygiene.passRatePct,
      },
      regime: {
        current: snapshot.regime.current,
        lowLiqChop: snapshot.regime.lowLiqChop,
        barsInRegime: snapshot.regime.barsInRegime,
        adx: snapshot.regime.adx,
        rvol: snapshot.regime.rvol,
        atrZScore: snapshot.regime.atrZScore,
      },
      volumeProfile: {
        poc: snapshot.volumeProfile.poc,
        vah: snapshot.volumeProfile.vah,
        val: snapshot.volumeProfile.val,
      },
      primaryAlert: topAlert
        ? {
            direction: topAlert.direction,
            setupName: topAlert.setupName,
            entryPrice: topAlert.entryPrice,
            invalidationLevel: topAlert.invalidationLevel,
            invalidationCondition: topAlert.invalidationCondition,
            target1R: topAlert.target1R,
            target2R: topAlert.target2R,
            confidencePct: topAlert.confidencePct,
          }
        : null,
      researchSummary: {
        uniqueAlertsCount: snapshot.research.uniqueAlertsCount,
        horizon12Wilson: h12?.wilson ?? null,
        brierScore: snapshot.research.brierScore,
        ece: snapshot.research.ece,
        maxPsi: snapshot.research.maxPsi,
        controlLiftPctPoints: snapshot.research.controlLift.liftPctPoints,
      },
    };

    if (!hasApiBackend()) {
      const fallback = buildDeterministicBriefing(snapshot, sharedContradictions);
      setBriefing({
        ...fallback,
        notice:
          "Offline desktop mode detected: using deterministic template briefing (no external AI call made).",
      });
      setLoading(false);
      return;
    }

    try {
      const res = await fetch(getApiUrl("/api/briefing"), {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          snapshotSummary: {
            ...compactPayload,
            sharedContradictions: sharedContradictions ?? [],
          },
        }),
      });

      const data = (await res.json().catch(() => null)) as
        | { ok?: boolean; briefing?: BriefingResult; error?: string }
        | null;

      if (res.ok && data?.ok && data.briefing) {
        const mergedContradictions = Array.from(
          new Set([...(sharedContradictions ?? []), ...(data.briefing.contradictions ?? [])])
        );
        setBriefing({
          ...data.briefing,
          contradictions:
            mergedContradictions.length > 0
              ? mergedContradictions
              : ["No major cross-pillar conflicts or macro event warnings detected."],
        });
      } else {
        const fallback = buildDeterministicBriefing(snapshot, sharedContradictions);
        setBriefing({
          ...fallback,
          notice:
            data?.error ??
            "Gemini briefing service is unavailable; showing deterministic template briefing.",
        });
      }
    } catch {
      const fallback = buildDeterministicBriefing(snapshot, sharedContradictions);
      setBriefing({
        ...fallback,
        notice:
          "Unable to reach briefing endpoint; showing deterministic template briefing.",
      });
    } finally {
      setLoading(false);
    }
  };

  return (
    <section className="rounded-xl border border-rm-border bg-rm-surface p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-rm-border">
        <div className="flex items-center gap-2">
          {briefing.source === "gemini" ? (
            <Sparkles className="h-4 w-4 text-rm-accent" />
          ) : (
            <FileText className="h-4 w-4 text-rm-subtle" />
          )}
          <h3 className="text-sm font-semibold text-rm-ink">
            Research Briefing &amp; Contradiction Check
          </h3>
          <span className="text-xs text-rm-subtle">
            · {briefing.source === "gemini" ? `Gemini (${briefing.model})` : "Deterministic Template"}
          </span>
        </div>

        <button
          type="button"
          onClick={handleRunGeminiCheck}
          disabled={loading}
          data-testid="run-briefing-btn"
          className="inline-flex items-center gap-1.5 rounded-md border border-rm-border bg-rm-header px-3 py-1.5 text-xs font-medium text-rm-ink hover:border-rm-accent/60 hover:text-rm-accent-hover disabled:opacity-50 transition-colors"
        >
          {loading ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Sparkles className="h-3.5 w-3.5 text-rm-accent" />
          )}
          {loading ? "Checking Snapshot..." : "Run Gemini Contradiction Check"}
        </button>
      </div>

      {briefing.notice && (
        <div className="flex items-start gap-2 rounded-md border border-rm-amber/35 bg-rm-amber/10 px-3 py-2 text-xs text-rm-amber-ink">
          <AlertCircle className="h-3.5 w-3.5 mt-0.5 shrink-0 text-rm-amber" />
          <span>{briefing.notice}</span>
        </div>
      )}

      <p className="text-xs leading-relaxed text-rm-body">{briefing.summary}</p>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1 text-xs">
        <div>
          <h4 className="font-semibold text-rm-accent-hover mb-1.5">Contradiction Audit</h4>
          <ul className="space-y-1 text-rm-muted list-disc pl-4">
            {briefing.contradictions.map((c, idx) => (
              <li key={idx}>{c}</li>
            ))}
          </ul>
        </div>
        <div>
          <h4 className="font-semibold text-rm-ink mb-1.5 flex items-center gap-1.5">
            <CheckSquare className="h-3.5 w-3.5 text-rm-jade" />
            Read-Only Research Checklist
          </h4>
          <ul className="space-y-1 text-rm-muted list-disc pl-4">
            {briefing.checklist.map((item, idx) => (
              <li key={idx}>{item}</li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
};
