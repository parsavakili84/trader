# Experience-Gated AI Authority & Clear Executive Decision Engine

Replace the perpetual **HOLD / WAIT** lock with a decisive final verdict powered by an **Experience-Gated AI Authority** rule: ML and RL models must *earn* their voice through real training experience before they are allowed to influence or trim the final decision, and the system always surfaces a clear directional conclusion (Strong, Cautious, or Lean **BUY / SELL**) with real entry and stop-loss levels.

## User Review & Critical Decisions

> [!IMPORTANT]
> Revised to reflect your latest feedback alongside earlier confirmed preferences:
> - **Earn Your Voice (Experience-Gated ML & RL)**: Just like an inexperienced trader should not overrule seasoned structure analysis, ML and RL models start as silent observers (`0%` authority) with **zero veto power and zero conflict penalties**. Their influence ramps up progressively as real persisted training experience (`episodesLearned`, `totalBarsTrained`, multi-year history, and validated out-of-sample accuracy) grows.
> - **Clear Final Verdict — No Perpetual HOLD**: Stop defaulting to "HOLD and stay flat." Even in mixed conditions, the Executive Verdict delivers an explicit final call (**Strong Buy / Sell**, **Cautious Buy / Sell**, or **Lean Buy / Sell**) anchored to the dominant structural pillar with exact Entry POI, Invalidation SL, and R-targets. Strict **HOLD** is reserved exclusively for genuine external hazards (high-impact USD news blackout, Forex weekend market closure, or stale/degraded feed).
> - **Soft Risk Scaling Only**: Once experienced models earn influence—or when feature drift (PSI) rises during normal Gold trends—they apply measured score and position-size adjustments (`0.35x–1.25x`) rather than locking the system out.

## 1. Overview & Core Concept

- **What Went Wrong**: Previously, an under-trained ML check (`OOS 50.0%`) triggered a triple hard lock: it added a conflict penalty, forced RL to `WAIT_PRESERVE (0.00x)`, combined with an inflated trend-window drift reading (`PSI = 3.092`), and forced the entire banner to read `HOLD_CONFLICT` with clipped placeholder text (`Wait for Pullbac...`, `No active risk e...`).
- **Core Solution — The 4-Tier Experience Maturity Model**:

  | Maturity Tier | Persisted Training Experience | Voting & Risk Authority | Effect When Unvalidated |
  | :--- | :--- | :--- | :--- |
  | **Novice (Observer)** | `< 150` RL episodes or `< 500` bars trained | **0%** (Silent learner) | Zero veto, zero penalty, zero conflict line |
  | **Apprentice** | `150–599` episodes & `>= 500` bars | **15–40%** (Light advisory) | Cannot veto or block SMC/Macro setups |
  | **Experienced** | `600–1,999` episodes & `>= 2,500` bars + multi-year prior | **45–75%** (Active peer) | Smoothly scales conviction & position size |
  | **Veteran** | `>= 2,000` episodes & `>= 6,000` multi-year bars + validated OOS | **75–100%** (Full weight) | Full calibrated voting & trailing-risk control |

- **Key Value**: Users immediately get an honest, decisive final answer on Gold (`XAUUSD` / `PAXGUSDT`) backed by proven SMC/IFVG/Macro rules on day one—while clearly seeing the AI engine earn greater influence as multi-year historical learning accumulates in the database.

## 2. User Experience & Visual Design

- **Decisive Executive Verdict States**:
  1. **Strong Buy / Strong Sell**: High alignment across active pillars with full calibrated sizing (`0.85x–1.25x`), clear POI entry zone, invalidation SL, and trailing-stop triggers.
  2. **Cautious Buy / Cautious Sell**: Valid directional setup (`Mirza OB`, `IFVG`, or `Structure-Linked FVG`) with moderate alignment or soft cautions (`PSI` drift, mild chop, or apprentice AI); uses reduced sizing (`0.40x–0.75x`) with a brief bilingual note explaining the sizing adjustment.
  3. **Lean Buy / Lean Sell (Mixed Market)**: When opposing pillars are nearly balanced, the banner still delivers the **clearer final lean** (never hiding behind a vague "HOLD and stay flat") at starter/defensive sizing (`0.25x–0.40x`) alongside the dominant pillar's real entry zone, invalidation level, and confirmation trigger.
  4. **Hard Safety HOLD (Strict Exceptions Only)**: Reserved strictly for USD news blackouts, Forex weekend gap closures, and stale/degraded data feeds.
- **Visible Experience Meter (Clean Unboxed Metadata)**:
  - Inside the **Executive Decision Banner** (`ML/DL` and `RL` pillar slots) and the **ML Forecast Panel**, display each model's maturity tier and exact earned authority as quiet inline text separated by `·` (e.g., `Novice · 0% weight · Learning` or `Veteran · 85% weight · 4,210 bars · 1,850 episodes`).
  - No noisy pill stacks or fake telemetry; exact numbers use tabular monospace numerals (`font-mono tabular-nums`, `dir="ltr"`).
- **Zero Text Clipping in RTL & LTR**:
  - Replace truncated prose inside the 4 narrow metric cards with compact price ranges (`$4,712.40 – $4,728.10`), clean SL values, and concise 2–3 word Persian/English labels so nothing clips with `...` at `1440px` or narrower viewports.

## 3. Key Product Decisions & Trade-Offs

- **Decision 1 — Experience Precedes Authority**:
  - *Chosen Approach*: Compute a deterministic `ModelExperienceProfile` (`tier`, `authorityFactor 0..1`, `episodesLearned`, `totalBarsTrained`, `hasMultiYearPrior`, `canVeto`, `canVote`) directly from persisted symbol memory. Gate **every** ML/RL vote, conflict message, and RL `WAIT_PRESERVE` penalty by `authorityFactor`.
  - *Why*: Eliminates the absurd bug where an inexperienced model with `OOS 50%` overrules proven price-action structure and mutes the entire dashboard.
  - *Alternatives Considered*: Simply deleting the ML skill check (rejected—would allow an untrained coin-flip model to push bad signals).
- **Decision 2 — Always Deliver a Final Call Outside Hard Hazards**:
  - *Chosen Approach*: Remove the stacked hard lock in the verdict synthesizer. Rank `BUY` vs `SELL` cleanly across experienced active pillars (`Mirza 1H OB`, `IFVG V2`, `Macro`, `Structure-Linked FVG`, plus experience-weighted `ML/RL`) and use **Strong → Cautious → Lean** tiers with proportional risk sizing instead of collapsing to `HOLD_CONFLICT`.
  - *Why*: Directly delivers the user's request for a real final conclusion rather than a constant "hold and keep flat" message.
  - *Alternatives Considered*: Making the verdict blindly emit `STRONG BUY/SELL` on weak setups (rejected—`Lean` with `0.25x–0.40x` sizing preserves honesty and risk discipline).
- **Decision 3 — Stationary PSI Calibration (Soft Signal Only)**:
  - *Chosen Approach*: Compute feature drift on stationary/bounded distributions and cap its effect to a gentle soft penalty (`max -4` score, light sizing trim) instead of a full tier downgrade.
  - *Why*: Eliminates inflated `PSI = 3.092` false alarms caused by short-window `EMA 20/50 spread` shifts during normal Gold rallies.
- **Decision 4 — Complete Pending Workspace Sync & Type Fixes Together**:
  - *Chosen Approach*: While executing the approved plan, also fix the 3 pending TypeScript alignment mismatches in cloud preferences/journal sync and the vector-clamping unit test assertion so the full multi-year ML weights, cloud sync, focused tabs, persisted language, and rebalanced verdict ship cleanly as one verified build.

## 4. Technical Architecture & Data Strategy

```
┌───────────────────────────────────────────────────────────────────────────┐
│                Persisted Model Memory (Local + Firestore)                 │
│     episodesLearned · totalBarsTrained · multiYearMl · OOS accuracy       │
└────────────────────────────────────┬──────────────────────────────────────┘
                                     ▼
                  ┌──────────────────────────────────────┐
                  │   Experience Maturity Calculator     │
                  │  • Novice (0%) -> Apprentice (15–40%)│
                  │  • Experienced (45–75%) -> Veteran   │
                  │  • Gates ML/RL votes, penalties, veto│
                  └──────────────────┬───────────────────┘
                                     │
         ┌───────────────────────────┼───────────────────────────┐
         ▼                           ▼                           ▼
┌─────────────────┐         ┌─────────────────┐         ┌─────────────────┐
│ SMC / Mirza OB  │         │ Soft Stationary │         │ Gated ML & RL   │
│ IFVG + Macro    │         │ PSI Drift Check │         │ (Scaled by      │
│ (Full Authority)│         │ (Max -4, Soft)  │         │  Experience)    │
└────────┬────────┘         └────────┬────────┘         └────────┬────────┘
         └───────────────────────────┼───────────────────────────┘
                                     ▼
                  ┌──────────────────────────────────────┐
                  │  Decisive Executive Verdict Engine   │
                  │  • Hard Safety HOLD: News/Wknd/Stale │
                  │  • Strong / Cautious / Lean BUY|SELL │
                  │  • Always shows real Entry, SL & TP  │
                  └──────────────────┬───────────────────┘
                                     ▼
                  ┌──────────────────────────────────────┐
                  │     Executive Decision Banner (UI)   │
                  │  • Unclipped 4-metric price grid     │
                  │  • Shows AI Maturity & Earned Weight │
                  │  • Full EN (LTR) & FA (RTL) parity   │
                  └──────────────────────────────────────┘
```

- **State & Persistence Contract**:
  - Purely deterministic calculation built on top of already-persisted fields (`episodesLearned`, `totalBarsTrained`, `deepTrainingCompleted`, `multiYearMl`)—no new Firestore collections or schema migrations required for experience gating.
  - Existing cloud sync continues storing `modelMemories` (including `multiYearMl`), `trainingRuns`, `settings/preferences`, `chartDrawings`, and `journalEntries`.
- **Verification Strategy**:
  - Automated unit tests covering:
    1. **Novice AI Gate**: `0` episodes / unvalidated ML has `0%` authority, injects **zero** conflict penalties, and never forces `HOLD` when SMC/IFVG show direction.
    2. **Experience Ramp**: Increasing `episodesLearned` + `totalBarsTrained` + validated `multiYearMl` progressively unlocks `Apprentice → Experienced → Veteran` authority (`0 → 1.0`).
    3. **Decisive Verdict & Hard Vetoes**: Mixed markets produce `Lean BUY / SELL` with real Entry/SL (never clipped placeholders), while news blackout, weekend closure, and stale/degraded feeds still strictly force `HOLD`.
    4. **Multi-Year ML Suite**: Previously added multi-year pooling, sanitization, and live-blending tests pass cleanly alongside the 31+ existing checks.
  - Live browser check (EN LTR + FA RTL) confirming unclipped metric cards, visible AI experience maturity readout, decisive verdict output on `XAUUSD`/`PAXGUSDT`, focused workspace tabs, and persisted language across reload.
