/**
 * Centralized plain-language Persian & English labels and UI mode helpers.
 * Keeps raw snake_case engine enums out of the default Simple mode while
 * preserving exact technical terms for the Advanced Technical Drawer.
 */

export type UiMode = "simple" | "advanced";

const UI_MODE_STORAGE_KEY = "market_radar_ui_mode_v1";
const WELCOME_DISMISSED_KEY = "market_radar_welcome_dismissed_v1";

export function loadInitialUiMode(): UiMode {
  if (typeof window === "undefined") return "simple";
  try {
    const saved = window.localStorage.getItem(UI_MODE_STORAGE_KEY);
    if (saved === "simple" || saved === "advanced") return saved;
  } catch {
    // ignore storage failures
  }
  return "simple";
}

export function saveUiMode(mode: UiMode): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(UI_MODE_STORAGE_KEY, mode);
  } catch {
    // ignore storage failures
  }
}

export function loadWelcomeDismissed(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(WELCOME_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveWelcomeDismissed(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(WELCOME_DISMISSED_KEY, "1");
  } catch {
    // ignore
  }
}

const REGIME_MAP: Record<string, { fa: string; en: string; tone: "bull" | "bear" | "warn" | "neutral" }> = {
  TRENDING_BULL: { fa: "روند صعودی", en: "Bullish trend", tone: "bull" },
  STRONG_BULL_TREND: { fa: "روند صعودی قوی", en: "Strong bullish trend", tone: "bull" },
  WEAK_BULL_TREND: { fa: "روند صعودی ملایم", en: "Mild bullish trend", tone: "bull" },
  TRENDING_BEAR: { fa: "روند نزولی", en: "Bearish trend", tone: "bear" },
  STRONG_BEAR_TREND: { fa: "روند نزولی قوی", en: "Strong bearish trend", tone: "bear" },
  WEAK_BEAR_TREND: { fa: "روند نزولی ملایم", en: "Mild bearish trend", tone: "bear" },
  RANGING: { fa: "خنثی و رنج", en: "Sideways range", tone: "neutral" },
  SIDEWAYS: { fa: "خنثی و بدون جهت", en: "Sideways", tone: "neutral" },
  MEAN_REVERTING: { fa: "نوسان برگشتی", en: "Mean reverting", tone: "neutral" },
  LOW_LIQ_CHOP: { fa: "نقدینگی پایین و نوسانی", en: "Low liquidity chop", tone: "warn" },
  HIGH_VOL_CHOP: { fa: "نوسان شدید و بی‌جهت", en: "High volatility chop", tone: "warn" },
  VOLATILE: { fa: "پر‌نوسان", en: "Volatile", tone: "warn" },
  VOLATILE_EXPANSION: { fa: "جهش نوسان", en: "Volatility expansion", tone: "warn" },
  LOW_VOL_SQUEEZE: { fa: "فشردگی قبل از حرکت", en: "Low volatility squeeze", tone: "neutral" },
  LOW_VOLATILITY: { fa: "نوسان آرام", en: "Low volatility", tone: "neutral" },
  UNCERTAIN: { fa: "نامشخص", en: "Uncertain", tone: "warn" },
  INSUFFICIENT_DATA: { fa: "داده ناکافی", en: "Insufficient data", tone: "warn" },
};

export function labelRegime(raw: string | null | undefined, lang: "fa" | "en"): { text: string; tone: "bull" | "bear" | "warn" | "neutral" } {
  if (!raw) {
    return { text: lang === "fa" ? "نامشخص" : "Unknown", tone: "neutral" };
  }
  const key = raw.toUpperCase().trim();
  const hit = REGIME_MAP[key];
  if (hit) return { text: lang === "fa" ? hit.fa : hit.en, tone: hit.tone };
  if (key.includes("BULL")) return { text: lang === "fa" ? "متمایل به صعود" : "Bullish bias", tone: "bull" };
  if (key.includes("BEAR")) return { text: lang === "fa" ? "متمایل به نزول" : "Bearish bias", tone: "bear" };
  if (key.includes("CHOP") || key.includes("VOLAT")) return { text: lang === "fa" ? "نوسانی و بی‌ثبات" : "Choppy / volatile", tone: "warn" };
  if (key.includes("RANG") || key.includes("SIDE")) return { text: lang === "fa" ? "خنثی و رنج" : "Sideways", tone: "neutral" };
  return { text: lang === "fa" ? "در حال بررسی" : raw.replace(/_/g, " ").toLowerCase(), tone: "neutral" };
}

export function labelHygiene(status: string | null | undefined, lang: "fa" | "en"): { text: string; tone: "ok" | "warn" | "err" } {
  const s = (status ?? "").toUpperCase();
  if (s === "HEALTHY" || s === "FRESH") {
    return { text: lang === "fa" ? "داده سالم" : "Healthy feed", tone: "ok" };
  }
  if (s === "DEGRADED" || s === "STALE") {
    return { text: lang === "fa" ? "داده با تأخیر" : "Delayed feed", tone: "warn" };
  }
  return { text: lang === "fa" ? "نیاز به بررسی داده" : "Feed issue", tone: "err" };
}

export function labelMaturity(state: string | null | undefined, lang: "fa" | "en"): { text: string; hint: string; tone: "ok" | "info" | "warn" | "err" } {
  switch ((state ?? "").toUpperCase()) {
    case "MATURE_RESEARCH_AGENT":
      return {
        text: lang === "fa" ? "پخته و ارزیابی‌شده" : "Mature & validated",
        hint: lang === "fa" ? "تعداد معاملات و دوره‌های ارزیابی کامل شده است." : "All evidence gates passed.",
        tone: "ok",
      };
    case "PROVISIONALLY_VALIDATED":
      return {
        text: lang === "fa" ? "تأیید اولیه" : "Provisionally validated",
        hint: lang === "fa" ? "نتایج اولیه امیدوارکننده اما هنوز در حال آزمون است." : "Promising early results.",
        tone: "ok",
      };
    case "EVALUATING":
      return {
        text: lang === "fa" ? "در حال ارزیابی" : "Evaluating",
        hint: lang === "fa" ? "ربات عملکرد خودش را در بازار واقعی می‌سنجد." : "Scoring performance on live bars.",
        tone: "info",
      };
    case "EXPERIMENTING":
      return {
        text: lang === "fa" ? "در حال آزمایش" : "Experimenting",
        hint: lang === "fa" ? "در حال مقایسه استراتژی‌های مختلف است." : "Testing strategy mix.",
        tone: "info",
      };
    case "LEARNING":
      return {
        text: lang === "fa" ? "در حال یادگیری" : "Learning",
        hint: lang === "fa" ? "مدل از نتایج معاملات گذشته یاد می‌گیرد." : "Updating from resolved outcomes.",
        tone: "info",
      };
    case "DATA_COLLECTION":
      return {
        text: lang === "fa" ? "جمع‌آوری اطلاعات اولیه" : "Collecting initial data",
        hint: lang === "fa" ? "برای تصمیم‌گیری مطمئن‌تر هنوز در حال گردآوری سابقه بازار است." : "Gathering baseline market history.",
        tone: "info",
      };
    case "PAUSED":
      return {
        text: lang === "fa" ? "متوقف شده" : "Paused",
        hint: lang === "fa" ? "اجرای خودکار توسط کاربر متوقف شده است." : "Paused by user.",
        tone: "warn",
      };
    case "DEGRADED":
    case "ERROR":
      return {
        text: lang === "fa" ? "نیاز به بررسی" : "Needs attention",
        hint: lang === "fa" ? "کیفیت یادگیری یا ارتباط نیاز به بررسی دارد." : "Check technical details.",
        tone: "err",
      };
    default:
      return {
        text: lang === "fa" ? "آماده شروع" : "Ready",
        hint: "",
        tone: "info",
      };
  }
}

export function labelRecovery(state: string | null | undefined, lang: "fa" | "en"): { text: string; tone: "ok" | "err" } {
  if (!state || state === "READY") {
    return { text: lang === "fa" ? "آماده و سالم" : "Ready", tone: "ok" };
  }
  return {
    text: lang === "fa" ? "حالت ایمن فعال (در انتظار بازیابی)" : "Safe mode (recovery required)",
    tone: "err",
  };
}

export function labelAction(action: string | null | undefined, lang: "fa" | "en"): { text: string; tone: "buy" | "sell" | "hold" } {
  switch ((action ?? "").toUpperCase()) {
    case "BUY":
    case "LONG":
      return { text: lang === "fa" ? "خرید" : "Buy", tone: "buy" };
    case "SELL":
    case "SHORT":
      return { text: lang === "fa" ? "فروش" : "Sell", tone: "sell" };
    case "NO_TRADE":
    case "HOLD":
    default:
      return { text: lang === "fa" ? "بدون معامله (صبر)" : "Wait / Hold", tone: "hold" };
  }
}

export function labelStrategy(id: string | null | undefined, lang: "fa" | "en"): string {
  const key = (id ?? "").toUpperCase();
  if (key.includes("TREND")) return lang === "fa" ? "همراهی با روند" : "Trend Following";
  if (key.includes("MEAN") || key.includes("REVERT")) return lang === "fa" ? "بازگشت به میانگین" : "Mean Reversion";
  if (key.includes("BREAKOUT")) return lang === "fa" ? "شکست سقف/کف" : "Breakout";
  if (key.includes("MOMENTUM")) return lang === "fa" ? "شتاب حرکت (مومنتوم)" : "Momentum";
  if (key.includes("DEFENS") || key.includes("CASH")) return lang === "fa" ? "حالت دفاعی (نقد)" : "Defensive Cash";
  if (key.includes("VOLAT")) return lang === "fa" ? "نوسان‌گیری کنترل‌شده" : "Volatility Capture";
  if (key.includes("SCALP")) return lang === "fa" ? "معامله کوتاه‌مدت" : "Short-Term Scalp";
  if (!id) return lang === "fa" ? "ترکیبی" : "Combined";
  return id.replace(/_/g, " ");
}

export function labelDataClass(cls: string | null | undefined, lang: "fa" | "en"): string {
  switch ((cls ?? "").toUpperCase()) {
    case "LIVE":
      return lang === "fa" ? "زنده" : "Live";
    case "HISTORICAL":
      return lang === "fa" ? "تاریخی واقعی" : "Historical";
    case "DEMO":
    case "SYNTHETIC":
      return lang === "fa" ? "آزمایشی" : "Demo";
    default:
      return lang === "fa" ? "نامشخص" : "Unknown";
  }
}

export function labelArenaAgentStatus(status: string | null | undefined, circuitBreaker: string | null | undefined, lang: "fa" | "en"): { text: string; tone: "ok" | "warn" | "err" } {
  if (status === "BANKRUPT") return { text: lang === "fa" ? "ورشکسته" : "Bankrupt", tone: "err" };
  if (status === "DEFENSIVE") return { text: lang === "fa" ? "دفاعی" : "Defensive", tone: "warn" };
  if (circuitBreaker === "HALF_SIZE") return { text: lang === "fa" ? "ریسک نصف‌شده" : "Half-size", tone: "warn" };
  return { text: lang === "fa" ? "فعال" : "Active", tone: "ok" };
}
