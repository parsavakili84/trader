import React, { useState, useRef, useEffect } from "react";
import { JARGON_GLOSSARY } from "../quant/engine";

interface GlossaryTermProps {
  term: string;
  label?: string;
  className?: string;
}

export const GlossaryTerm: React.FC<GlossaryTermProps> = ({
  term,
  label,
  className = "",
}) => {
  const [open, setOpen] = useState(false);
  const wrapperRef = useRef<HTMLSpanElement | null>(null);
  const definition = JARGON_GLOSSARY[term] ?? `${term} — deterministic technical market metric.`;

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <span
      ref={wrapperRef}
      className={`relative inline-flex items-center ${className}`}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        aria-expanded={open}
        className="cursor-help border-b border-dotted border-rm-border-strong text-rm-body hover:border-rm-accent hover:text-rm-accent-hover focus:outline-none focus-visible:ring-1 focus-visible:ring-rm-accent rounded-xs transition-colors"
      >
        {label ?? term}
      </button>
      {open && (
        <span
          role="tooltip"
          className="pointer-events-none absolute bottom-full left-1/2 z-50 mb-2 w-64 -translate-x-1/2 rounded-md border border-rm-border-strong bg-rm-header p-2.5 text-left text-xs leading-relaxed text-rm-body shadow-xl"
        >
          <span className="block font-semibold text-rm-accent mb-0.5">{term}</span>
          <span className="block text-rm-muted font-normal">{definition}</span>
        </span>
      )}
    </span>
  );
};
