import React, { useState } from "react";
import { X, Volume2, VolumeX, Play, RotateCcw, Sliders, Music2 } from "lucide-react";
import {
  CHIME_PRESETS,
  DEFAULT_AUDIO_ALERT_CONFIG,
  playCustomAlertTone,
  type AlertToneKind,
  type AudioAlertConfig,
  type ChimePresetMeta,
  type OscillatorWave,
} from "../lib/audioAlerts";

interface AudioAlertModalProps {
  open: boolean;
  onClose: () => void;
  lang: "en" | "fa";
  soundEnabled: boolean;
  onToggleSound: () => void;
  config: AudioAlertConfig;
  onChangeConfig: (next: AudioAlertConfig) => void;
}

const ALERT_KINDS: Array<{
  id: AlertToneKind;
  labelEn: string;
  labelFa: string;
  accent: string;
}> = [
  {
    id: "BULLISH_WATCH",
    labelEn: "Bullish Watch",
    labelFa: "هشدار صعودی",
    accent: "text-emerald-300 border-emerald-500/50 bg-emerald-500/15",
  },
  {
    id: "BEARISH_WARNING",
    labelEn: "Bearish Warning",
    labelFa: "هشدار نزولی",
    accent: "text-rose-300 border-rose-500/50 bg-rose-500/15",
  },
  {
    id: "MACRO_ALERT",
    labelEn: "Macro / News",
    labelFa: "خبر / کلان",
    accent: "text-amber-200 border-amber-500/50 bg-amber-500/15",
  },
];

const WAVEFORMS: Array<{ id: OscillatorWave; labelEn: string; labelFa: string }> = [
  { id: "sine", labelEn: "Sine", labelFa: "سینوسی" },
  { id: "triangle", labelEn: "Triangle", labelFa: "مثلثی" },
  { id: "sawtooth", labelEn: "Sawtooth", labelFa: "دندانه اره‌ای" },
  { id: "square", labelEn: "Square", labelFa: "مربعی" },
];

export const AudioAlertModal: React.FC<AudioAlertModalProps> = ({
  open,
  onClose,
  lang,
  soundEnabled,
  onToggleSound,
  config,
  onChangeConfig,
}) => {
  const [selectedKind, setSelectedKind] = useState<AlertToneKind>("BULLISH_WATCH");

  if (!open) return null;

  const isFa = lang === "fa";
  const activeProfile = config.profiles[selectedKind];

  const updateActiveProfile = (patch: Partial<typeof activeProfile>) => {
    const next: AudioAlertConfig = {
      ...config,
      profiles: {
        ...config.profiles,
        [selectedKind]: {
          ...activeProfile,
          ...patch,
        },
      },
    };
    onChangeConfig(next);
    return next;
  };

  const handleSelectPreset = (preset: ChimePresetMeta) => {
    const next = updateActiveProfile({
      presetId: preset.id,
      waveform: preset.waveform,
      startFreqHz: preset.startFreqHz,
      endFreqHz: preset.endFreqHz,
    });
    playCustomAlertTone(selectedKind, next);
  };

  const handlePreview = () => {
    playCustomAlertTone(selectedKind, config);
  };

  const handleReset = () => {
    const next: AudioAlertConfig = {
      volumePct: DEFAULT_AUDIO_ALERT_CONFIG.volumePct,
      durationMs: DEFAULT_AUDIO_ALERT_CONFIG.durationMs,
      profiles: {
        BULLISH_WATCH: { ...DEFAULT_AUDIO_ALERT_CONFIG.profiles.BULLISH_WATCH },
        BEARISH_WARNING: { ...DEFAULT_AUDIO_ALERT_CONFIG.profiles.BEARISH_WARNING },
        MACRO_ALERT: { ...DEFAULT_AUDIO_ALERT_CONFIG.profiles.MACRO_ALERT },
      },
    };
    onChangeConfig(next);
    playCustomAlertTone(selectedKind, next);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="audio-alert-modal-title"
      data-testid="audio-alert-modal"
    >
      <div
        dir={isFa ? "rtl" : "ltr"}
        className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-lg border border-slate-700 bg-[#111722] p-5 shadow-2xl space-y-4 text-xs text-slate-200"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <div className="flex items-center gap-2">
            <Music2 className="h-4 w-4 text-sky-400 shrink-0" />
            <div>
              <h2 id="audio-alert-modal-title" className="text-sm font-semibold text-slate-100">
                {isFa ? "شخصی‌سازی صدای هشدار و فرکانس" : "Audio Alert Chime Customizer"}
              </h2>
              <p className="text-[11px] text-slate-400">
                {isFa
                  ? "انتخاب زنگ آماده یا تنظیم دستی موج، فرکانس، مدت و حجم صدا"
                  : "Pick a chime preset or dial custom waveform, frequency, duration, and volume"}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            data-testid="close-audio-customizer-btn"
            aria-label={isFa ? "بستن" : "Close"}
            className="rounded-md border border-slate-700 bg-[#0D131D] p-1 text-slate-400 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Master Sound Switch & Quick Preview */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-800 bg-[#0D131D] px-3 py-2.5">
          <button
            type="button"
            onClick={onToggleSound}
            data-testid="audio-modal-master-toggle"
            className={`inline-flex items-center gap-2 rounded-md border px-3 py-1.5 font-medium transition-colors ${
              soundEnabled
                ? "border-sky-500/50 bg-sky-500/15 text-sky-200"
                : "border-slate-700 bg-[#111722] text-slate-400 hover:text-slate-200"
            }`}
          >
            {soundEnabled ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
            <span>
              {soundEnabled
                ? isFa
                  ? "پخش صدا فعال است"
                  : "Sound Alerts Enabled"
                : isFa
                  ? "پخش صدا خاموش است"
                  : "Sound Alerts Muted"}
            </span>
          </button>

          <button
            type="button"
            onClick={handlePreview}
            data-testid="audio-preview-btn"
            className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/50 bg-emerald-500/15 px-3 py-1.5 font-semibold text-emerald-200 hover:bg-emerald-500/25 transition-colors"
          >
            <Play className="h-3.5 w-3.5" />
            <span>{isFa ? "پخش نمونه" : "Preview Chime"}</span>
          </button>
        </div>

        {/* Alert Kind Tabs */}
        <div className="space-y-1.5">
          <div className="text-[11px] font-medium text-slate-400">
            {isFa ? "نوع هشدار را انتخاب کنید:" : "Customize Alert Type:"}
          </div>
          <div className="grid grid-cols-3 gap-2">
            {ALERT_KINDS.map((k) => {
              const active = selectedKind === k.id;
              return (
                <button
                  key={k.id}
                  type="button"
                  onClick={() => setSelectedKind(k.id)}
                  data-testid={`audio-kind-tab-${k.id}`}
                  className={`rounded-md border px-2.5 py-2 text-center font-medium transition-colors ${
                    active
                      ? k.accent
                      : "border-slate-800 bg-[#0D131D] text-slate-400 hover:border-slate-700 hover:text-slate-200"
                  }`}
                >
                  {isFa ? k.labelFa : k.labelEn}
                </button>
              );
            })}
          </div>
        </div>

        {/* Preset Tone Grid */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <span>{isFa ? "زنگ‌های آماده (با کلیک پخش می‌شود):" : "Chime Presets (click to preview):"}</span>
            {activeProfile.presetId === "custom" && (
              <span className="font-mono text-[10px] text-amber-300">
                {isFa ? "حالت سفارشی" : "CUSTOM"}
              </span>
            )}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {CHIME_PRESETS.map((preset) => {
              const selected = activeProfile.presetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => handleSelectPreset(preset)}
                  data-testid={`audio-preset-${preset.id}`}
                  className={`rounded-md border p-2.5 text-start transition-colors ${
                    selected
                      ? "border-sky-500/70 bg-sky-500/15 text-sky-100"
                      : "border-slate-800 bg-[#0D131D] text-slate-300 hover:border-slate-700"
                  }`}
                >
                  <div className="font-semibold text-[11.5px]">
                    {isFa ? preset.labelFa : preset.labelEn}
                  </div>
                  <div className="mt-0.5 text-[10px] text-slate-400">
                    {isFa ? preset.descFa : preset.descEn}
                  </div>
                  <div dir="ltr" className="mt-1 font-mono text-[9.5px] text-slate-500 tabular-nums">
                    {preset.startFreqHz}→{preset.endFreqHz} Hz · {preset.waveform}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Custom Frequency, Waveform, Duration & Volume Controls */}
        <div className="rounded-md border border-slate-800 bg-[#0D131D] p-3.5 space-y-3">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-200">
            <Sliders className="h-3.5 w-3.5 text-amber-400" />
            <span>{isFa ? "تنظیمات دقیق موج و فرکانس:" : "Fine-Tune Frequency & Envelope:"}</span>
          </div>

          {/* Waveform */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] text-slate-400">
              {isFa ? "شکل موج:" : "Waveform:"}
            </span>
            <div className="flex flex-wrap gap-1.5">
              {WAVEFORMS.map((w) => {
                const active = activeProfile.waveform === w.id;
                return (
                  <button
                    key={w.id}
                    type="button"
                    onClick={() => updateActiveProfile({ presetId: "custom", waveform: w.id })}
                    data-testid={`audio-wave-${w.id}`}
                    className={`rounded border px-2 py-1 font-mono text-[10.5px] transition-colors ${
                      active
                        ? "border-amber-400/70 bg-amber-500/15 text-amber-200"
                        : "border-slate-700 bg-[#111722] text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {isFa ? w.labelFa : w.labelEn}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Start & End Frequencies */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-slate-400">{isFa ? "فرکانس شروع" : "Start Frequency"}</span>
                <span dir="ltr" className="font-mono tabular-nums text-sky-300">
                  {activeProfile.startFreqHz} Hz
                </span>
              </div>
              <input
                type="range"
                min={180}
                max={1600}
                step={10}
                value={activeProfile.startFreqHz}
                onChange={(e) =>
                  updateActiveProfile({
                    presetId: "custom",
                    startFreqHz: Number(e.target.value),
                  })
                }
                data-testid="audio-start-freq-slider"
                className="w-full accent-sky-400"
              />
            </label>

            <label className="space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-slate-400">{isFa ? "فرکانس پایان" : "End Frequency"}</span>
                <span dir="ltr" className="font-mono tabular-nums text-sky-300">
                  {activeProfile.endFreqHz} Hz
                </span>
              </div>
              <input
                type="range"
                min={140}
                max={1800}
                step={10}
                value={activeProfile.endFreqHz}
                onChange={(e) =>
                  updateActiveProfile({
                    presetId: "custom",
                    endFreqHz: Number(e.target.value),
                  })
                }
                data-testid="audio-end-freq-slider"
                className="w-full accent-sky-400"
              />
            </label>
          </div>

          {/* Volume & Duration (shared global) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 border-t border-slate-800/70">
            <label className="space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-slate-400">{isFa ? "حجم صدا (عمومی)" : "Volume (Global)"}</span>
                <span dir="ltr" className="font-mono tabular-nums text-emerald-300">
                  {config.volumePct}%
                </span>
              </div>
              <input
                type="range"
                min={10}
                max={100}
                step={5}
                value={config.volumePct}
                onChange={(e) =>
                  onChangeConfig({ ...config, volumePct: Number(e.target.value) })
                }
                data-testid="audio-volume-slider"
                className="w-full accent-emerald-400"
              />
            </label>

            <label className="space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-slate-400">{isFa ? "مدت صدا (عمومی)" : "Duration (Global)"}</span>
                <span dir="ltr" className="font-mono tabular-nums text-amber-300">
                  {config.durationMs} ms
                </span>
              </div>
              <input
                type="range"
                min={180}
                max={900}
                step={20}
                value={config.durationMs}
                onChange={(e) =>
                  onChangeConfig({ ...config, durationMs: Number(e.target.value) })
                }
                data-testid="audio-duration-slider"
                className="w-full accent-amber-400"
              />
            </label>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between pt-1">
          <button
            type="button"
            onClick={handleReset}
            data-testid="audio-reset-btn"
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-[#0D131D] px-3 py-1.5 text-xs text-slate-300 hover:border-slate-500 hover:text-white transition-colors"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>{isFa ? "بازگشت به پیش‌فرض" : "Reset Defaults"}</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            data-testid="audio-done-btn"
            className="rounded-md bg-amber-500 px-4 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400 transition-colors"
          >
            {isFa ? "ذخیره و بستن" : "Done"}
          </button>
        </div>
      </div>
    </div>
  );
};
