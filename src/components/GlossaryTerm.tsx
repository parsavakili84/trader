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
        className="cursor-help border-b border-dotted border-slate-500 text-slate-200 hover:border-sky-400 hover:text-sky-300 focus:outline-none focus-visible:ring-1 focus-visible:ring-sky-400 rounded-xs transition-colors"
      >
        {label ?? term}
      </button>
      {open && (
        <span
          role="tooltip"
          className="pointer-events-none absolute bottom-full left-1/2 z-50 mb-2 w-64 -translate-x-1/2 rounded-md border border-slate-700 bg-[#0D131D] p-2.5 text-left text-xs leading-relaxed text-slate-200 shadow-xl"
        >
          <span className="block font-semibold text-sky-300 mb-0.5">{term}</span>
          <span className="block text-slate-300 font-normal">{definition}</span>
        </span>
      )}
    </span>
  );
};
