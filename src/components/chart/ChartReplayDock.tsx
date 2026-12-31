import React from "react";
import { Pause, Play, SkipBack, SkipForward, X } from "lucide-react";
import { OPENTICK_REPLAY_SPEEDS, type ReplaySpeed } from "../../quant/openTickEngine";
import { triggerHaptic } from "../../lib/mobileExperience";

export interface ChartReplayDockProps {
  isFa: boolean;
  replayState: "off" | "paused" | "playing";
  replayCursor: number;
  totalSnapshotBars: number;
  replaySpeed: ReplaySpeed;
  onTogglePlay: () => void;
  onStepBack: () => void;
  onStepForward: () => void;
  onChangeSpeed: (speed: ReplaySpeed) => void;
  onScrubCursor: (cursor: number) => void;
  onPickBar: () => void;
  onExit: () => void;
}

export const ChartReplayDock: React.FC<ChartReplayDockProps> = ({
  isFa,
  replayState,
  replayCursor,
  totalSnapshotBars,
  replaySpeed,
  onTogglePlay,
  onStepBack,
  onStepForward,
  onChangeSpeed,
  onScrubCursor,
  onPickBar,
  onExit,
}) => {
  return (
    <div
      data-testid="chart-replay-dock"
      data-no-pull-refresh="true"
      dir="ltr"
      className="absolute bottom-7 left-1/2 -translate-x-1/2 z-20 flex flex-wrap items-center justify-center gap-1 sm:gap-1.5 max-w-[96%] rounded-xl border border-rm-accent/55 bg-rm-header/95 backdrop-blur-md px-2.5 py-1.5 text-xs shadow-xl"
    >
      <button
        type="button"
        onClick={() => {
          triggerHaptic("tap");
          onTogglePlay();
        }}
        aria-label={replayState === "playing" ? "Pause replay" : "Play replay"}
        className="inline-flex items-center justify-center min-h-[34px] min-w-[34px] rounded-lg bg-rm-accent text-rm-accent-contrast hover:bg-rm-accent-hover active:scale-95"
      >
        {replayState === "playing" ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
      </button>

      <button
        type="button"
        onClick={() => {
          triggerHaptic("tap");
          onStepBack();
        }}
        aria-label="Step back 1 bar"
        className="inline-flex items-center justify-center min-h-[34px] min-w-[34px] rounded-lg border border-rm-border bg-rm-canvas text-rm-body hover:text-rm-ink active:scale-95"
      >
        <SkipBack className="h-3.5 w-3.5" />
      </button>

      <button
        type="button"
        onClick={() => {
          triggerHaptic("tap");
          onStepForward();
        }}
        aria-label="Step forward 1 bar"
        className="inline-flex items-center justify-center min-h-[34px] min-w-[34px] rounded-lg border border-rm-border bg-rm-canvas text-rm-body hover:text-rm-ink active:scale-95"
      >
        <SkipForward className="h-3.5 w-3.5" />
      </button>

      <div className="flex items-center gap-0.5 rounded-lg border border-rm-border bg-rm-canvas p-0.5">
        {OPENTICK_REPLAY_SPEEDS.map((sp) => (
          <button
            key={sp}
            type="button"
            onClick={() => {
              triggerHaptic("tap");
              onChangeSpeed(sp);
            }}
            className={`min-h-[28px] px-1.5 rounded-md font-mono text-[10.5px] font-semibold transition-colors ${
              replaySpeed === sp
                ? "bg-rm-accent/20 text-rm-accent"
                : "text-rm-muted hover:text-rm-ink"
            }`}
          >
            {sp}x
          </button>
        ))}
      </div>

      <input
        type="range"
        min={15}
        max={Math.max(15, totalSnapshotBars - 1)}
        value={replayCursor}
        onChange={(e) => onScrubCursor(Number(e.target.value))}
        aria-label="Replay bar position"
        className="w-20 sm:w-28 accent-amber-400 cursor-pointer"
      />

      <button
        type="button"
        onClick={onPickBar}
        className="hidden sm:inline-flex items-center rounded-lg border border-rm-border bg-rm-canvas px-2 min-h-[32px] text-[10.5px] text-rm-body hover:text-rm-ink"
      >
        {isFa ? "انتخاب کندل" : "Pick Bar"}
      </button>

      <span className="font-mono text-[10.5px] tabular-nums text-rm-muted px-1">
        {replayCursor + 1}/{totalSnapshotBars}
      </span>

      <button
        type="button"
        onClick={() => {
          triggerHaptic("tap");
          onExit();
        }}
        aria-label={isFa ? "خروج از بازپخش" : "Exit replay"}
        className="inline-flex items-center justify-center min-h-[32px] min-w-[32px] rounded-lg text-rm-muted hover:bg-rm-elevated hover:text-rm-ink"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
};
