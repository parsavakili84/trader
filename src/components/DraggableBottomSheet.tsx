import React, { useEffect, useRef, useState } from "react";
import {
  computeSheetDragOffset,
  shouldDismissSheetDrag,
  triggerHaptic,
  useVisualViewportHeight,
} from "../lib/mobileExperience";

interface DraggableBottomSheetProps {
  open: boolean;
  onClose: () => void;
  ariaLabel: string;
  testId?: string;
  dir: "rtl" | "ltr";
  maxHeightRatio?: number;
  header?: React.ReactNode;
  footer?: React.ReactNode;
  children: React.ReactNode;
}

/**
 * Vaul-inspired native mobile bottom sheet with real thumb drag-to-dismiss physics,
 * velocity detection, upward rubber-band resistance, and VisualViewport keyboard awareness.
 */
export const DraggableBottomSheet: React.FC<DraggableBottomSheetProps> = ({
  open,
  onClose,
  ariaLabel,
  testId,
  dir,
  maxHeightRatio = 0.86,
  header,
  footer,
  children,
}) => {
  const [dragY, setDragY] = useState(0);
  const [dragging, setDragging] = useState(false);
  const viewportHeight = useVisualViewportHeight();

  const dragRef = useRef<{
    active: boolean;
    startY: number;
    startTime: number;
    lastY: number;
    lastTime: number;
  }>({
    active: false,
    startY: 0,
    startTime: 0,
    lastY: 0,
    lastTime: 0,
  });

  useEffect(() => {
    if (!open) {
      setDragY(0);
      setDragging(false);
      return;
    }

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);

    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  const handleDragStart = (clientY: number) => {
    const now = performance.now();
    dragRef.current = {
      active: true,
      startY: clientY,
      startTime: now,
      lastY: clientY,
      lastTime: now,
    };
    setDragging(true);
  };

  const handleDragMove = (clientY: number) => {
    if (!dragRef.current.active) return;
    const rawDelta = clientY - dragRef.current.startY;
    dragRef.current.lastY = clientY;
    dragRef.current.lastTime = performance.now();
    setDragY(computeSheetDragOffset(rawDelta));
  };

  const handleDragEnd = () => {
    if (!dragRef.current.active) return;
    const rawDelta = dragRef.current.lastY - dragRef.current.startY;
    const dt = Math.max(1, dragRef.current.lastTime - dragRef.current.startTime);
    const velocity = rawDelta / dt;
    dragRef.current.active = false;
    setDragging(false);

    if (shouldDismissSheetDrag(rawDelta, velocity)) {
      triggerHaptic("tap");
      setDragY(0);
      onClose();
      return;
    }
    setDragY(0);
  };

  const backdropAlpha = Math.max(0.15, 0.62 - Math.max(0, dragY) / 480);
  const maxSheetHeightPx = viewportHeight
    ? Math.max(280, Math.round(viewportHeight * maxHeightRatio))
    : undefined;

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col justify-end lg:hidden"
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
      data-testid={testId}
      data-no-pull-refresh="true"
    >
      {/* Dynamic Backdrop */}
      <button
        type="button"
        onClick={onClose}
        aria-label={dir === "rtl" ? "بستن پنجره" : "Close sheet"}
        className="fixed inset-0 backdrop-blur-[2px] transition-opacity"
        style={{ backgroundColor: `rgba(0, 0, 0, ${backdropAlpha.toFixed(2)})` }}
      />

      {/* Draggable Sheet Container */}
      <div
        dir={dir}
        className="relative z-10 w-full flex flex-col rounded-t-3xl border-t border-rm-border bg-rm-surface text-rm-ink shadow-2xl pb-safe will-change-transform"
        style={{
          maxHeight: maxSheetHeightPx ? `${maxSheetHeightPx}px` : "86dvh",
          transform: `translate3d(0, ${dragY}px, 0)`,
          transition: dragging
            ? "none"
            : "transform 220ms cubic-bezier(0.22, 1, 0.36, 1)",
        }}
      >
        {/* Drag Handle + Draggable Header Zone */}
        <div
          onTouchStart={(e) => {
            if (e.touches.length === 1) handleDragStart(e.touches[0].clientY);
          }}
          onTouchMove={(e) => {
            if (e.touches.length === 1) handleDragMove(e.touches[0].clientY);
          }}
          onTouchEnd={handleDragEnd}
          onTouchCancel={handleDragEnd}
          onPointerDown={(e) => {
            if (e.pointerType === "mouse") handleDragStart(e.clientY);
          }}
          onPointerMove={(e) => {
            if (e.pointerType === "mouse" && dragRef.current.active) {
              handleDragMove(e.clientY);
            }
          }}
          onPointerUp={handleDragEnd}
          style={{ touchAction: "none" }}
          className="cursor-grab active:cursor-grabbing select-none shrink-0"
        >
          <div className="pt-2.5 pb-1.5 flex justify-center">
            <span
              aria-hidden="true"
              className="h-1.5 w-11 rounded-full bg-rm-border-strong"
            />
          </div>
          {header}
        </div>

        {/* Scrollable Sheet Content */}
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
          {children}
        </div>

        {/* Optional Pinned Footer CTA */}
        {footer && (
          <div className="shrink-0 border-t border-rm-border bg-rm-surface">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
};
