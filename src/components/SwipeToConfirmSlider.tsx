import React, { useRef, useState } from "react";
import { Check, ChevronLeft, ChevronRight } from "lucide-react";
import { triggerHaptic } from "../lib/mobileExperience";

interface SwipeToConfirmSliderProps {
  label: string;
  confirmedLabel: string;
  tone: "buy" | "sell";
  dir: "rtl" | "ltr";
  disabled?: boolean;
  onConfirm: () => void;
  testId?: string;
}

/**
 * Fintech-grade slide-to-confirm execution slider (RTL & LTR aware).
 * Prevents accidental fat-finger taps during volatile market swings while
 * providing crisp haptic detents at 50% and on confirmation.
 */
export const SwipeToConfirmSlider: React.FC<SwipeToConfirmSliderProps> = ({
  label,
  confirmedLabel,
  tone,
  dir,
  disabled = false,
  onConfirm,
  testId,
}) => {
  const isRtl = dir === "rtl";
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [progress, setProgress] = useState(0); // 0..1
  const [dragging, setDragging] = useState(false);
  const [confirmed, setConfirmed] = useState(false);

  const dragMetaRef = useRef<{
    active: boolean;
    startX: number;
    maxTravel: number;
    halfTicked: boolean;
  }>({
    active: false,
    startX: 0,
    maxTravel: 1,
    halfTicked: false,
  });

  const handleSizePx = 44;

  const beginSlide = (clientX: number) => {
    if (disabled || confirmed) return;
    const track = trackRef.current;
    if (!track) return;
    const maxTravel = Math.max(1, track.clientWidth - handleSizePx - 8);
    dragMetaRef.current = {
      active: true,
      startX: clientX,
      maxTravel,
      halfTicked: false,
    };
    setDragging(true);
    triggerHaptic("tap");
  };

  const updateSlide = (clientX: number) => {
    if (!dragMetaRef.current.active) return;
    const rawDelta = isRtl
      ? dragMetaRef.current.startX - clientX
      : clientX - dragMetaRef.current.startX;
    const ratio = Math.max(0, Math.min(1, rawDelta / dragMetaRef.current.maxTravel));
    if (ratio >= 0.5 && !dragMetaRef.current.halfTicked) {
      dragMetaRef.current.halfTicked = true;
      triggerHaptic("tap");
    }
    setProgress(ratio);
  };

  const finishSlide = () => {
    if (!dragMetaRef.current.active) return;
    dragMetaRef.current.active = false;
    setDragging(false);

    if (progress >= 0.82) {
      setProgress(1);
      setConfirmed(true);
      triggerHaptic("success");
      onConfirm();
    } else {
      setProgress(0);
    }
  };

  const trackBg =
    tone === "buy"
      ? "border-rm-jade/55 bg-rm-jade/12"
      : "border-rm-crimson/55 bg-rm-crimson/12";
  const fillBg = tone === "buy" ? "bg-rm-jade/30" : "bg-rm-crimson/30";
  const thumbBg =
    tone === "buy"
      ? "bg-rm-jade text-rm-accent-contrast"
      : "bg-rm-crimson text-white";
  const textTone = tone === "buy" ? "text-rm-jade" : "text-rm-crimson";

  const travelPct = Math.round(progress * 100);
  const trackWidth = trackRef.current?.clientWidth ?? 280;
  const maxTravelPx = Math.max(0, trackWidth - handleSizePx - 8);
  const translateX = (isRtl ? -1 : 1) * Math.round(progress * maxTravelPx);

  return (
    <div
      ref={trackRef}
      dir={dir}
      data-testid={testId}
      className={`relative h-[52px] w-full rounded-2xl border overflow-hidden select-none ${trackBg} ${
        disabled ? "opacity-55" : ""
      }`}
      style={{ touchAction: "none" }}
      onTouchStart={(e) => {
        if (e.touches.length === 1) beginSlide(e.touches[0].clientX);
      }}
      onTouchMove={(e) => {
        if (e.touches.length === 1) updateSlide(e.touches[0].clientX);
      }}
      onTouchEnd={finishSlide}
      onTouchCancel={finishSlide}
      onPointerDown={(e) => {
        if (e.pointerType === "mouse") {
          (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
          beginSlide(e.clientX);
        }
      }}
      onPointerMove={(e) => {
        if (e.pointerType === "mouse" && dragMetaRef.current.active) {
          updateSlide(e.clientX);
        }
      }}
      onPointerUp={finishSlide}
    >
      {/* Dynamic Progress Fill */}
      <div
        aria-hidden="true"
        className={`absolute inset-y-0 start-0 ${fillBg}`}
        style={{
          width: confirmed ? "100%" : `calc(${travelPct}% + 26px)`,
          transition: dragging ? "none" : "width 200ms ease-out",
        }}
      />

      {/* Centered Label */}
      <div
        className={`relative z-10 h-full w-full flex items-center justify-center px-14 text-xs font-semibold pointer-events-none ${textTone}`}
        style={{ opacity: confirmed ? 1 : Math.max(0.25, 1 - progress * 0.8) }}
      >
        <span className="truncate">{confirmed ? confirmedLabel : label}</span>
      </div>

      {/* Draggable Thumb Knob */}
      <div
        aria-hidden="true"
        className={`absolute top-1 start-1 z-20 flex h-[44px] w-[44px] items-center justify-center rounded-xl shadow-md ${thumbBg}`}
        style={{
          transform: `translate3d(${translateX}px, 0, 0)`,
          transition: dragging
            ? "none"
            : "transform 220ms cubic-bezier(0.22, 1, 0.36, 1)",
        }}
      >
        {confirmed ? (
          <Check className="h-5 w-5" />
        ) : isRtl ? (
          <ChevronLeft className="h-5 w-5" />
        ) : (
          <ChevronRight className="h-5 w-5" />
        )}
      </div>
    </div>
  );
};
