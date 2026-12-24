import React from "react";

interface RadarBrandMarkProps {
  lang: "fa" | "en";
  size?: "sm" | "md" | "lg";
  showSubtitle?: boolean;
  centered?: boolean;
}

export const RadarBrandMark: React.FC<RadarBrandMarkProps> = ({
  lang,
  size = "md",
  showSubtitle = true,
  centered = false,
}) => {
  const isFa = lang === "fa";
  const iconBox =
    size === "lg" ? "h-12 w-12" : size === "sm" ? "h-8 w-8" : "h-9 w-9";
  const titleClass =
    size === "lg"
      ? "text-2xl sm:text-[26px] leading-none"
      : size === "sm"
        ? "text-lg leading-none"
        : "text-[22px] leading-none";

  return (
    <div
      className={`flex items-center gap-3 ${
        centered ? "flex-col text-center gap-2.5" : ""
      }`}
    >
      <div
        className={`${iconBox} shrink-0 flex items-center justify-center rounded-lg border border-rm-accent/40 bg-rm-elevated`}
        aria-hidden="true"
      >
        <svg
          viewBox="0 0 36 36"
          fill="none"
          className={size === "lg" ? "h-7 w-7" : "h-5 w-5"}
        >
          <circle
            cx="18"
            cy="18"
            r="14"
            stroke="var(--accent-primary)"
            strokeOpacity="0.32"
            strokeWidth="1.25"
          />
          <circle
            cx="18"
            cy="18"
            r="9"
            stroke="var(--accent-primary)"
            strokeOpacity="0.58"
            strokeWidth="1.25"
          />
          <path
            d="M18 4V32M4 18H32"
            stroke="var(--text-muted)"
            strokeOpacity="0.28"
            strokeWidth="1"
          />
          <path
            d="M18 18L27.5 8.5"
            stroke="var(--accent-primary)"
            strokeWidth="1.9"
            strokeLinecap="round"
          />
          <circle cx="25.2" cy="10.8" r="2.1" fill="var(--accent-jade)" />
          <circle cx="18" cy="18" r="2" fill="var(--accent-primary)" />
        </svg>
      </div>

      <div className="min-w-0">
        <div className={`font-display text-rm-ink tracking-normal ${titleClass}`}>
          {isFa ? "رادار مارکت" : "Radar Market"}
        </div>
        {showSubtitle && (
          <div className="mt-1 text-[11px] font-medium text-rm-muted truncate">
            {isFa ? "اتاق تحلیل و ربات معاملاتی" : "Quantitative Trading Desk"}
          </div>
        )}
      </div>
    </div>
  );
};
