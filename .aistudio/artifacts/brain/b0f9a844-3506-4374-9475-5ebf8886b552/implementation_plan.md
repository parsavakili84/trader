# Persistent Cloud SQL Model Memory & Multi-Year Historical Learning

Connect Market Radar to a managed PostgreSQL database (Cloud SQL) with Google Sign-In so every learned Reinforcement Learning policy, Deep Neural Network calibration weight, and training run persists permanently across sessions and devices, while introducing a multi-year historical backfill engine that trains the AI chronologically from the oldest available Gold history up to the present candle.

---

## User Review & Critical Decisions

> [!IMPORTANT]
> Your choices from our setup questions are locked in below. Approving this plan will trigger a one-time Cloud SQL PostgreSQL provisioning prompt and automatic Google Sign-In configuration before any database code is written.

- **Confirmed Decision 1 — Database Engine**: Managed **Cloud SQL for PostgreSQL** (via Drizzle ORM), paired with Google Sign-In authentication to protect and isolate each user's saved model memory and training history.
- **Confirmed Decision 2 — Historical Learning Depth**: **Maximum available Gold (XAUUSD) history** spanning multi-year Daily candles (up to 20+ years of COMEX Gold `GC=F` regimes) combined with multi-year Hourly and 4-Hour candles (COMEX `GC=F` up to 2 years + paginated 24/7 `PAXGUSDT` history back to 2020 when needed).
- **Confirmed Decision 3 — Training Trigger Mode**: **Automatic initial full-history training** on first signed-in session when no prior historical run exists, plus a **manual re-train button** with a live multi-stage progress bar and cancel/status feedback.
- **Confirmed Boundary — Strictly Read-Only**: Zero order execution, zero private exchange API keys, and the probabilistic research disclaimer remain unchanged. Offline standalone Windows `.exe` packaging remains intact with automatic local fallback when cloud credentials are absent.

---

## 1. Overview & Core Concept

- **What It Does**: Replaces ephemeral browser-only model memory with durable relational storage in PostgreSQL and upgrades the quant engine from learning only on the active ~260-candle window to learning across **thousands of historical Gold candles spanning multiple decades and macro regimes** (bull super-cycles, crashes, inflation shocks, and low-liquidity chop).
- **Target Audience / Persona**: Gold (XAUUSD) researchers and quantitative analysts who want their Reinforcement Learning agent and Deep Learning ensemble to retain cumulative experience across sessions—and to build real statistical intuition from decades of historical Gold behavior rather than a single recent month.
- **Key Value**:
  - **Permanent Model Memory**: Closing the browser, switching devices, or restarting the app never erases learned Q-values, inverse-Brier meta-learner weights, or calibrated Deep MLP parameters.
  - **Decades-Deep Causal Learning**: Walks strictly forward in time from the earliest available Gold candles to the latest closed bar—with zero look-ahead bias—so the RL agent experiences full macro cycles while shaping rewards with risk-adjusted R-multiples and Max Adverse Excursion (MAE) penalties.
  - **Incremental Speed**: Clean historical candles are cached in PostgreSQL so future re-training fetches only newly closed bars instead of re-downloading decades of history.

---

## 2. User Experience & Visual Design

### Key User Flows

1. **Returning / Signed-In Session (Zero-Friction Hydration)**:
   - On page load, if the user is signed in with Google, Market Radar automatically loads their saved RL policy memory, ensemble meta-weights, and last historical training summary from Cloud SQL and feeds them directly into the Executive Decision Banner and Gold AI Engine.
   - If the user is signed in for the first time and has no completed historical training run yet, the **Deep Historical Learning** workflow starts automatically in staged chunks with a live progress bar so the dashboard remains responsive while training progresses from oldest macro history to today.
2. **Guest / Unauthenticated Session**:
   - The full read-only Market Radar dashboard continues to work immediately without blocking charts or live signals.
   - Inside the top workspace toolbar and inside the Gold AI Engine panel, a clean **"Sign in with Google to Save Memory"** action lets the user connect their account via popup sign-in at any time, immediately syncing their learned policy to PostgreSQL.
3. **Manual Deep Re-Training & History Review**:
   - Inside the Gold AI Engine section, a dedicated **Historical Learning & Saved Memory** area displays:
     - Clean unboxed summary metrics (`Date Span: 2000–2026 · 14,200+ Bars · 3,480 Episodes · Saved`).
     - A primary **"Train Full History"** action button (`آموزش تاریخچه کامل`) that streams staged progress across phases: *1. Fetching Multi-Year History → 2. Daily Macro Walk-Forward → 3. 4H & 1H Tactical Walk-Forward → 4. Saving Learned Model*.
     - A compact, single-elevation table of recent historical training runs (date range covered, bars processed, RL Net Return in R, Max Drawdown, OOS Accuracy, and Brier Score) with clean empty, loading skeleton, and localized error states.
     - A two-click confirmation **"Reset Saved Memory"** action that cleanly wipes both cloud and local memory for a fresh start.

### Visual Identity & Theme

- **Aesthetic Direction**: Institutional Dark Financial Terminal — extending the existing Market Radar visual system without introducing competing styles or visual noise.
- **Color Palette & Mood** *(60-30-10 distribution)*:
  - **60% Dominant Neutral Canvas**: Deep obsidian slate (`#0B0F14`).
  - **30% Structural Surfaces**: Flat dark slate panels (`#111722`) and recessed data strips (`#0D131D`) separated strictly by hairline `1px` borders (`#1E293B`), preserving single-elevation depth with zero nested card-inside-card clutter.
  - **10% Accent & Semantic Signaling**: High-intent sky blue (`#38BDF8` / `#0EA5E9`) for primary actions and active progress bars; semantic emerald (`#10B981`), amber (`#F59E0B`), and crimson (`#F43F5E`) always paired with explicit text labels (never color alone).
- **Typography & Hierarchy**:
  - Preserves the app's crisp sans-serif UI typography with full English (`LTR`) and Persian (`RTL`) bilingual switching.
  - Enforces strict monospace tabular numerals (`tabular-nums`) for all date ranges, candle counts, episode tallies, R-multiples, accuracy percentages, and Brier scores so columns align cleanly without layout jitter.
- **Anti-Clutter & UI Isolation Discipline**:
  - Metadata uses quiet unboxed inline text separated by `·` rather than pill badge clusters.
  - Zero decorative pulsing dots, zero thick left accent stripes, and zero exposed database internals (no raw SQL logs, connection hostnames, or low-level database status banners in the UI).

### Interactive Feedback & Motion

- Smooth `150ms–200ms` button hover/active transitions and compositor-friendly progress bar transitions (`transform` / `opacity`).
- Skeleton row placeholders during initial history load, inline Persian/English error recovery banners with a retry button if an upstream market-data provider or network call times out, and non-blocking progress updates so users can keep inspecting charts while deep training runs.

---

## 3. Key Product Decisions & Trade-Offs

- **Decision 1 — Server-Orchestrated Chunked Walk-Forward Training vs. Browser-Only Training**
  - *Chosen Approach*: Run multi-year historical fetching, Data Hygiene cleaning, candle caching, and chronological walk-forward training on the backend server via chunked stage endpoints (e.g., Daily macro pass → 4H swing pass → 1H tactical pass) driven by the client progress controller.
  - *Why*: Fetching 10–20+ years of historical Gold candles from public COMEX/exchange feeds and simulating thousands of causal RL episodes would freeze the browser main thread and hit CORS/rate limits if executed purely client-side. Staged server chunks keep every HTTP request fast, show real percentage progress, and persist checkpoints to PostgreSQL after each completed stage.
  - *Alternatives Considered*: Single monolithic long-running HTTP request (risks proxy timeouts on multi-year downloads) or pure client-side training (blocks UI rendering and cannot fetch COMEX Yahoo Finance directly due to browser CORS).

- **Decision 2 — Relational Cloud SQL (PostgreSQL) Schema with Historical Candle Caching**
  - *Chosen Approach*: Store normalized relational tables for users, per-symbol RL policy memory, persisted Deep MLP + Logistic calibration weights, historical training run audits, and a deduplicated multi-year OHLCV historical candle cache.
  - *Why*: Separating learned state from raw historical candles allows instant hydration on startup (tiny payload) while caching clean historical candles so subsequent re-trains only download incremental new bars since the last stored timestamp.
  - *Alternatives Considered*: Saving a single opaque JSON blob (prevents querying training history runs, blocks incremental candle caching, and risks overwriting concurrent updates).

- **Decision 3 — Strictly Chronological Multi-Timeframe Curriculum (Oldest → Present)**
  - *Chosen Approach*: Train strictly in chronological order from the oldest available Daily candles forward to today, then progress through 4H and 1H historical windows up to the latest closed bar—enforcing purged walk-forward splits, `adverse_first` stop simulation, and Risk-Adjusted R / MAE reward shaping on every episode.
  - *Why*: Guarantees zero future data leakage across multi-year spans while teaching the Q-table how Gold behaves across secular bull markets, sharp liquidity crashes, and sideways chop before refining tactical intraday behavior.
  - *Alternatives Considered*: Random shuffling of historical bars (destroys temporal causality and leaks future volatility regimes into past training steps).

---

## 4. Technical Architecture & Data Strategy *(Technical Reference)*

### Architecture & Component Diagram

```text
┌────────────────────────────────────────────────────────────────────────────┐
│                        Browser / Electron Client                           │
│                                                                            │
│  ┌──────────────────────┐   ┌───────────────────────────────────────────┐  │
│  │ Auth Bar & Sign-In   │   │ Gold AI Engine & Historical Training UI   │  │
│  │ (Google Popup Auth)  │   │  • Saved Span, Bars & Episodes Strip      │  │
│  └──────────┬───────────┘   │  • Live Staged Progress Bar & Trigger Btn │  │
│             │ Bearer ID     │  • Training Runs History Table & Reset    │  │
│             │ Token         └─────────────────────┬─────────────────────┘  │
│             └──────────────────┬──────────────────┘                        │
│                                │ Authenticated API Requests                │
└────────────────────────────────┼───────────────────────────────────────────┘
                                 ▼
┌────────────────────────────────────────────────────────────────────────────┐
│                   Read-Only Express Server (Port 3000)                     │
│                                                                            │
│  ┌─────────────────────────┐    ┌───────────────────────────────────────┐  │
│  │ Firebase Admin Verifier │───▶│ Protected Model & Training API Routes │  │
│  │ (Cryptographic JWT)     │    │  • GET/PUT Model Memory & ML Weights  │  │
│  └─────────────────────────┘    │  • POST Staged Historical Backfill    │  │
│                                 │  • GET Training Runs / DELETE Reset   │  │
│                                 └──────────┬─────────────────┬──────────┘  │
│                                            │                 │             │
│               ┌────────────────────────────▼───┐       ┌─────▼──────────┐  │
│               │ Multi-Year History Fetcher     │       │ Causal Quant & │  │
│               │ • COMEX Gold (GC=F) Max 1D/1H  │──────▶│ Deep RL Engine │  │
│               │ • Binance PAXGUSDT Paginated   │       │ (Walk-Forward, │  │
│               │ • Data Hygiene & Deduplication │       │  MAE Shaping)  │  │
│               └────────────────────────────┬───┘       └─────┬──────────┘  │
│                                            ▼                 ▼             │
│                                 ┌───────────────────────────────────────┐  │
│                                 │ Drizzle ORM + Lazy pg.Pool (SQL_*)    │  │
│                                 └──────────────────┬────────────────────┘  │
└────────────────────────────────────────────────────┼───────────────────────┘
                                                     ▼
┌────────────────────────────────────────────────────────────────────────────┐
│                     Cloud SQL for PostgreSQL (Managed)                     │
│                                                                            │
│  [ users ] ──1:N──▶ [ rl_policy_states ]  (Q-table, visits, Brier EMAs)   │
│     │        1:N──▶ [ trained_ml_models ] (Deep MLP + Logistic weights)   │
│     └─────── 1:N──▶ [ historical_training_runs ] (Date span, Net R, Acc)  │
│                                                                            │
│  [ historical_candles ] (Shared clean multi-year OHLCV cache by symbol/tf) │
└────────────────────────────────────────────────────────────────────────────┘
```

### Data Model & State

- **Users**: Links each verified Google account (`uid`, `email`, `created_at`) via atomic upsert on authenticated requests.
- **RL Policy States**: Per-user, per-symbol persistent memory storing cumulative `episodes_learned`, `scans_count`, inverse-Brier meta-learner EMAs (`log_brier_ema`, `dl_brier_ema`), state-action `q_table`, `visits` counts, earliest/latest trained bar timestamps, and total historical bars processed.
- **Trained ML Models**: Per-user, per-symbol, per-timeframe serialized Deep Residual MLP parameters (`w1`, `b1`, `w2`, `b2`, `wOut`, `wSkip`, Platt temperature parameters, feature `means`/`stds`), calibrated Logistic weights, OOS accuracy/Brier metrics, and training date range.
- **Historical Training Runs**: Chronological ledger of every completed or partial deep-training session with symbol, timeframes covered, start/end historical dates, total bars processed, episodes learned, cumulative RL Net R, Max Drawdown R, and OOS validation metrics.
- **Historical Candles Cache**: Deduplicated clean OHLCV bars indexed by `(symbol, timeframe, bar_time_sec)` so multi-year backfills only fetch incremental missing ranges on repeat runs.

### Interactive Component & State Mapping

- **Account Sign-In / Sign-Out Control**: Invokes Google popup sign-in, obtains short-lived Firebase ID tokens on demand (never stored in `localStorage`), hydrates persisted model memory and training history from the backend, and automatically kicks off the initial multi-year historical training flow if no completed run exists yet.
- **Historical Training Controller & Progress Bar**: Drives sequential stage calls (*Daily multi-year fetch & walk-forward → 4H fetch & walk-forward → 1H fetch & walk-forward → Finalize & persist*), updating live progress percentage, current historical year/timeframe being learned, bars processed, and refreshing the active dashboard snapshot (`ExecutiveDecisionBanner`, `MlForecastPanel`) immediately upon completion.
- **Live Scan Synchronization**: Every routine live scan starts from the hydrated persistent memory and saves incremental episode updates back to PostgreSQL when signed in (or falls back cleanly to local storage when browsing as a guest or offline in Electron).
- **Two-Step Memory Reset**: Requires explicit confirmation before clearing persisted RL/ML state for the active symbol and re-running a clean scan.

### Key Safeguards & Security Boundaries

- **Verified User Isolation & Credential Safety**: Every database read/write route verifies the caller's Firebase ID token cryptographically on the server and scopes all saved model memory and training runs strictly to that authenticated user's record; database credentials stay strictly in server-side `SQL_*` environment variables with lazy connection pooling.
- **Parameterized Queries & Safe Input Validation**: All PostgreSQL reads and writes use Drizzle ORM's parameterized queries, while market-data fetch routes validate symbol/timeframe allowlists and only contact fixed public read-only market-data hosts.
- **Graceful Degradation & Clean Error Handling**: Raw database errors are caught and logged server-side while returning sanitized error messages to the UI; if a user is unsigned or offline, the read-only dashboard continues operating cleanly without crashing or exposing internal server details.
