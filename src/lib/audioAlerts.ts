/**
 * Web Audio Alert Chime Synthesizer & Local Preference Storage.
 * Strictly client-side (zero external audio files, zero backend writes).
 */

export type AlertToneKind = "BEARISH_WARNING" | "BULLISH_WATCH" | "MACRO_ALERT";

export type ChimePresetId =
  | "crystal_chime"
  | "double_pulse"
  | "sonar_ping"
  | "descending_warn"
  | "soft_bell"
  | "warm_chord"
  | "custom";

export type OscillatorWave = "sine" | "triangle" | "square" | "sawtooth";

export interface KindToneConfig {
  presetId: ChimePresetId;
  waveform: OscillatorWave;
  startFreqHz: number;
  endFreqHz: number;
}

export interface AudioAlertConfig {
  volumePct: number; // 10..100
  durationMs: number; // 180..900
  profiles: Record<AlertToneKind, KindToneConfig>;
}

export interface ChimePresetMeta {
  id: Exclude<ChimePresetId, "custom">;
  labelEn: string;
  labelFa: string;
  descEn: string;
  descFa: string;
  waveform: OscillatorWave;
  startFreqHz: number;
  endFreqHz: number;
}

export const CHIME_PRESETS: ChimePresetMeta[] = [
  {
    id: "crystal_chime",
    labelEn: "Crystal Chime",
    labelFa: "زنگ کریستالی",
    descEn: "Clean upward sine sweep",
    descFa: "زنگ شفاف صعودی",
    waveform: "sine",
    startFreqHz: 520,
    endFreqHz: 780,
  },
  {
    id: "descending_warn",
    labelEn: "Descending Warn",
    labelFa: "هشدار نزولی",
    descEn: "Sharp alert drop tone",
    descFa: "تن هشدار کاهشی",
    waveform: "triangle",
    startFreqHz: 620,
    endFreqHz: 340,
  },
  {
    id: "double_pulse",
    labelEn: "Double Pulse",
    labelFa: "پالس دوتایی",
    descEn: "Two crisp confirmation pips",
    descFa: "دو بوق کوتاه تاییدی",
    waveform: "sine",
    startFreqHz: 660,
    endFreqHz: 880,
  },
  {
    id: "sonar_ping",
    labelEn: "Sonar Ping",
    labelFa: "پینگ سونار",
    descEn: "Deep resonant radar ping",
    descFa: "پینگ رادار عمیق",
    waveform: "sine",
    startFreqHz: 940,
    endFreqHz: 920,
  },
  {
    id: "soft_bell",
    labelEn: "Soft Bell",
    labelFa: "زنگوله نرم",
    descEn: "Gentle harmonic chime",
    descFa: "صدای ملایم و هارمونیک",
    waveform: "triangle",
    startFreqHz: 440,
    endFreqHz: 660,
  },
  {
    id: "warm_chord",
    labelEn: "Warm Chord",
    labelFa: "آکورد گرم",
    descEn: "Dual-note triad bloom",
    descFa: "آکورد دو نتی آرام",
    waveform: "sine",
    startFreqHz: 392,
    endFreqHz: 587,
  },
];

export const AUDIO_CONFIG_STORAGE_KEY = "market_radar_audio_config_v1";

export const DEFAULT_AUDIO_ALERT_CONFIG: AudioAlertConfig = {
  volumePct: 55,
  durationMs: 320,
  profiles: {
    BULLISH_WATCH: {
      presetId: "crystal_chime",
      waveform: "sine",
      startFreqHz: 520,
      endFreqHz: 780,
    },
    BEARISH_WARNING: {
      presetId: "descending_warn",
      waveform: "triangle",
      startFreqHz: 620,
      endFreqHz: 340,
    },
    MACRO_ALERT: {
      presetId: "double_pulse",
      waveform: "sine",
      startFreqHz: 660,
      endFreqHz: 880,
    },
  },
};

const VALID_WAVEFORMS = new Set<OscillatorWave>(["sine", "triangle", "square", "sawtooth"]);
const VALID_PRESETS = new Set<ChimePresetId>([
  "crystal_chime",
  "double_pulse",
  "sonar_ping",
  "descending_warn",
  "soft_bell",
  "warm_chord",
  "custom",
]);

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function sanitizeKindProfile(raw: unknown, fallback: KindToneConfig): KindToneConfig {
  if (!raw || typeof raw !== "object") return { ...fallback };
  const obj = raw as Partial<KindToneConfig>;
  return {
    presetId: VALID_PRESETS.has(obj.presetId as ChimePresetId)
      ? (obj.presetId as ChimePresetId)
      : fallback.presetId,
    waveform: VALID_WAVEFORMS.has(obj.waveform as OscillatorWave)
      ? (obj.waveform as OscillatorWave)
      : fallback.waveform,
    startFreqHz: Math.round(clampNum(obj.startFreqHz, 180, 1600, fallback.startFreqHz)),
    endFreqHz: Math.round(clampNum(obj.endFreqHz, 140, 1800, fallback.endFreqHz)),
  };
}

export function sanitizeAudioAlertConfig(raw: unknown): AudioAlertConfig {
  if (!raw || typeof raw !== "object") {
    return {
      volumePct: DEFAULT_AUDIO_ALERT_CONFIG.volumePct,
      durationMs: DEFAULT_AUDIO_ALERT_CONFIG.durationMs,
      profiles: {
        BULLISH_WATCH: { ...DEFAULT_AUDIO_ALERT_CONFIG.profiles.BULLISH_WATCH },
        BEARISH_WARNING: { ...DEFAULT_AUDIO_ALERT_CONFIG.profiles.BEARISH_WARNING },
        MACRO_ALERT: { ...DEFAULT_AUDIO_ALERT_CONFIG.profiles.MACRO_ALERT },
      },
    };
  }
  const obj = raw as Partial<AudioAlertConfig>;
  const profiles = obj.profiles as Partial<Record<AlertToneKind, unknown>> | undefined;
  return {
    volumePct: Math.round(clampNum(obj.volumePct, 10, 100, DEFAULT_AUDIO_ALERT_CONFIG.volumePct)),
    durationMs: Math.round(clampNum(obj.durationMs, 180, 900, DEFAULT_AUDIO_ALERT_CONFIG.durationMs)),
    profiles: {
      BULLISH_WATCH: sanitizeKindProfile(
        profiles?.BULLISH_WATCH,
        DEFAULT_AUDIO_ALERT_CONFIG.profiles.BULLISH_WATCH
      ),
      BEARISH_WARNING: sanitizeKindProfile(
        profiles?.BEARISH_WARNING,
        DEFAULT_AUDIO_ALERT_CONFIG.profiles.BEARISH_WARNING
      ),
      MACRO_ALERT: sanitizeKindProfile(
        profiles?.MACRO_ALERT,
        DEFAULT_AUDIO_ALERT_CONFIG.profiles.MACRO_ALERT
      ),
    },
  };
}

export function loadAudioAlertConfig(): AudioAlertConfig {
  try {
    if (typeof window === "undefined") return sanitizeAudioAlertConfig(null);
    const raw = window.localStorage.getItem(AUDIO_CONFIG_STORAGE_KEY);
    if (!raw) return sanitizeAudioAlertConfig(null);
    return sanitizeAudioAlertConfig(JSON.parse(raw));
  } catch {
    return sanitizeAudioAlertConfig(null);
  }
}

export function saveAudioAlertConfig(config: AudioAlertConfig): void {
  try {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(
      AUDIO_CONFIG_STORAGE_KEY,
      JSON.stringify(sanitizeAudioAlertConfig(config))
    );
  } catch {
    // ignore storage errors
  }
}

export function playCustomAlertTone(
  kind: AlertToneKind,
  configOverride?: AudioAlertConfig
): void {
  try {
    if (typeof window === "undefined") return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const cfg = sanitizeAudioAlertConfig(configOverride ?? loadAudioAlertConfig());
    const profile = cfg.profiles[kind] ?? DEFAULT_AUDIO_ALERT_CONFIG.profiles[kind];
    const peakGain = Math.max(0.015, Math.min(0.24, (cfg.volumePct / 100) * 0.22));
    const durSec = cfg.durationMs / 1000;

    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const triggerTone = (
      offsetSec: number,
      lengthSec: number,
      fStart: number,
      fEnd: number,
      gainScale = 1,
      wave: OscillatorWave = profile.waveform
    ) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = wave;
      const t0 = now + offsetSec;
      const t1 = t0 + lengthSec;

      osc.frequency.setValueAtTime(Math.max(80, fStart), t0);
      if (Math.abs(fEnd - fStart) > 2) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(80, fEnd), t0 + lengthSec * 0.8);
      }

      // Slightly soften square/sawtooth waves so they remain comfortable
      const waveAtten = wave === "square" || wave === "sawtooth" ? 0.55 : 1.0;
      const vol = peakGain * gainScale * waveAtten;

      gain.gain.setValueAtTime(0.001, t0);
      gain.gain.exponentialRampToValueAtTime(vol, t0 + Math.min(0.03, lengthSec * 0.18));
      gain.gain.exponentialRampToValueAtTime(0.001, t1);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t1 + 0.02);
    };

    let closeAfterMs = Math.round(cfg.durationMs + 180);

    if (profile.presetId === "double_pulse") {
      const pulseLen = Math.max(0.09, durSec * 0.42);
      const gap = Math.max(0.05, durSec * 0.16);
      triggerTone(0, pulseLen, profile.startFreqHz, profile.startFreqHz * 1.03, 0.95);
      triggerTone(pulseLen + gap, pulseLen, profile.endFreqHz, profile.endFreqHz * 1.02, 1.0);
      closeAfterMs = Math.round((pulseLen * 2 + gap) * 1000 + 200);
    } else if (profile.presetId === "warm_chord") {
      triggerTone(0, durSec * 1.15, profile.startFreqHz, profile.startFreqHz, 0.72);
      triggerTone(0.03, durSec * 1.15, profile.startFreqHz * 1.25, profile.startFreqHz * 1.25, 0.58);
      triggerTone(0.06, durSec * 1.2, profile.endFreqHz, profile.endFreqHz, 0.65);
      closeAfterMs = Math.round((durSec * 1.2 + 0.12) * 1000 + 180);
    } else if (profile.presetId === "soft_bell") {
      triggerTone(0, durSec * 1.2, profile.startFreqHz, profile.endFreqHz, 0.9, "triangle");
      triggerTone(0, durSec * 0.85, profile.startFreqHz * 2, profile.endFreqHz * 2, 0.28, "sine");
      closeAfterMs = Math.round(durSec * 1200 + 220);
    } else if (profile.presetId === "sonar_ping") {
      triggerTone(0, durSec * 1.35, profile.startFreqHz, profile.endFreqHz, 0.95, "sine");
      closeAfterMs = Math.round(durSec * 1350 + 220);
    } else {
      triggerTone(0, durSec, profile.startFreqHz, profile.endFreqHz, 1.0);
    }

    window.setTimeout(() => void ctx.close(), closeAfterMs);
  } catch {
    // Ignore audio context autoplay restrictions gracefully
  }
}
