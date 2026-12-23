# Market Radar — Encrypted Dual-Layer Access Gate & Direct Google OAuth (Zero Firebase Auth)

Lock down the entire Market Radar terminal behind a mandatory two-stage server-enforced security gate—first an environment-seeded or Firestore-stored site passcode check, followed by **Direct Google OAuth 2.0** sign-in—and **completely remove Firebase Authentication from every part of the site**, including header login, workspace sync, and **AI model memory / training runs** (`حتی برای داده های هوش مصنوعی`).

---

## User Review & Critical Decisions

> [!IMPORTANT]
> **Updated Per Your Revision Request**: Firebase Authentication (`signInWithPopup`, `onAuthStateChanged`, and `firebase/auth`) will be **completely removed from 100% of the application**, including the AI History & RL/ML Model Training panel. Every login, session check, workspace sync, and AI data sync will rely exclusively on **Direct Server-Side Google OAuth 2.0** paired with the **Site Passcode Gate** via `HttpOnly` server cookies.

### Confirmed Decisions
- **Zero Firebase Login Anywhere**: Neither the site access gate, nor the top bar, nor the AI Training & Model Memory panel will touch Firebase Authentication. Signing in once via Stage 1 (Passcode) + Stage 2 (Direct Google OAuth 2.0) unlocks both the live dashboard and cloud persistence for AI model memory, training runs, preferences, audio chimes, drawings, and paper trades.
- **Passcode Provisioning & Admin Console**: An initial master passcode is set via `APP_MASTER_PASSCODE` in server environment secrets. Admins manage additional passcodes (create, pause/activate, revoke) from an in-app **Admin Passcodes** tab inside Settings.
- **Session Persistence Across Refresh**: Both authentication stages (`passcodeVerified` + verified Google profile) are stored inside a server-signed `HttpOnly` session cookie so refreshing the page keeps authorized users signed in while blocking unauthenticated access.
- **Brute-Force & Hash Security**: Additional passcodes are hashed with salted `scrypt` (`crypto.scryptSync` + constant-time `timingSafeEqual`) and protected with IP/session rate limiting and timed lockouts after repeated failed guesses.

### Critical Question Before Implementation: Backend Firestore Access Without Firebase Auth
Because Firebase Authentication is completely removed from the browser, browser clients can no longer hold a Firebase Auth token—so **all** Firestore reads/writes (for hashed passcodes and for AI/workspace data) must run securely through the **Express backend via the Firebase Admin SDK** (with client-side `firestore.rules` remaining locked down to `allow read, write: if false;` against direct browser access).

In AI Studio, whether the Express server can read and write Firestore via the Admin SDK depends on who owns Firebase project `secure-garden-429908-a1` (database `ai-studio-trader-008b8fd6-c787-487e-b333-35c030bd12c2`):
1. **Path A — User-Owned Firebase Project (Recommended if you own this project)**: We initialize the Firebase Admin SDK on the Express server using Application Default Credentials (no service account JSON files). After implementation, we provide the exact runtime service account email so you can grant `roles/datastore.user` in Google Cloud IAM. Both hashed passcodes and your AI/workspace cloud data will persist in Firestore under your Google OAuth `sub` ID.
2. **Path B — Google-Hosted Starter Tier Project**: If AI Studio created this project on the free Starter Tier without Cloud Billing, the runtime server cannot be granted IAM permissions to access Firestore via Admin SDK. You can either:
   - **Upgrade the project** to pay-as-you-go Cloud Billing in the Google Cloud console (`https://console.cloud.google.com/welcome`) so it becomes user-owned (enabling Path A), **or**
   - Let us persist passcodes and AI/workspace data in a **server-side encrypted local store** (seeded by `APP_MASTER_PASSCODE`) with zero Firestore dependency until you choose to attach a user-owned database.

> [!NOTE]
> **Google OAuth & Environment Secrets Required (`Settings > Secrets`)**
> - **Secrets**: `APP_MASTER_PASSCODE`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and optional `SESSION_SECRET`.
> - **Authorized Redirect URIs to add in Google Cloud Console**:
>   - `https://ais-dev-x2yxs3o4g3f3tmhbuu2aj2-214726175116.europe-west2.run.app/auth/callback`
>   - `https://ais-pre-x2yxs3o4g3f3tmhbuu2aj2-214726175116.europe-west2.run.app/auth/callback`

---

## 1. Overview & Core Concept

- **What It Does**: Replaces the previous broken Firebase Auth popup flow with a unified, server-enforced two-step Access Gate and backend data sync layer. Until a visitor passes both the **Site Passcode Gate** and **Direct Google OAuth 2.0**, the application renders only the Access Gate shell and every protected API endpoint returns HTTP `401` / `403`. Once authenticated, the exact same Google OAuth session seamlessly powers AI model memory persistence, historical training run history, paper trades, chart drawings, audio chimes, and preferences.
- **Target Audience / Persona**: The terminal owner (`admin`) using the environment master passcode, plus trusted analysts (`member`) issued individual revocable passcodes—all authenticating with standard Google accounts without relying on Firebase Auth.
- **Key Value**: Fixes all Firebase Auth failures completely, eliminates split/conflicting login buttons across the header and AI panels, protects market and Gemini AI endpoints against unauthorized usage, and gives the admin granular control over active passcodes.

---

## 2. User Experience & Visual Design

### Key User Flows
1. **Startup Session Check**:
   - On page load or refresh, the client calls `GET /api/auth/session` while rendering a clean, dark-slate verification placeholder (zero restricted dashboard elements or market prices leak beforehand).
   - If the `HttpOnly` cookie holds a valid dual-authenticated session whose passcode is still active, the full Market Radar workspace unlocks immediately.
2. **Stage 1 — Site Passcode Gate**:
   - Displays a centered Access Vault card with an English (LTR) / Persian (RTL) switch and clear two-step progress indicator (`1. Site Passcode` → `2. Google Account`).
   - Submitting the environment `APP_MASTER_PASSCODE` authenticates Stage 1 with `role: 'admin'`; submitting an active Firestore passcode authenticates Stage 1 with `role: 'member'`.
   - Repeated invalid attempts trigger rate-limiting and show a crisp `tabular-nums` cooldown countdown timer (`04:55`) while disabling submissions until unlocked.
3. **Stage 2 — Direct Google OAuth 2.0 Popup (Site & AI Data Unified)**:
   - Immediately after Stage 1 passes (and remembered across page refreshes), Stage 2 displays a **"Continue with Google"** button backed directly by Express OAuth 2.0—zero Firebase Auth popups.
   - Consent completes inside a centered `500×600` popup window; the callback route exchanges the authorization code server-side, binds the Google profile (`sub`, `email`, `name`, `picture`) to the `HttpOnly` session cookie, notifies the opener via origin-checked `postMessage`, and closes the popup.
   - Both the main workspace and the **AI History / RL Training** panel immediately recognize the active Google account (`Cloud Sync Active: email`) without any separate AI-tab sign-in prompt or Firebase login button.
4. **Admin Passcode Management Console**:
   - Accessible exclusively when `role === 'admin'` via a dedicated **Passcodes** tab inside the Settings modal.
   - Allows creating a passcode (custom passphrase ≥ 8 chars or auto-generated cryptographically secure code shown **once** in a one-click copy banner), pausing/reactivating existing passcodes, revoking/deleting passcodes (which immediately invalidates active sessions tied to that passcode), and viewing prefix masks, labels, usage counts, and last-used timestamps.

### Visual Identity & Theme
- **Aesthetic Direction**: Calm Precision Trading Terminal—restraint, tabular discipline, high contrast, zero decorative clutter.
- **Color Palette & Mood**: Obsidian canvas (`--bg-canvas: #0B0F17`), elevated slate surface (`--bg-surface: #131A26`) with subtle borders (`rgba(148, 163, 184, 0.14)`), emerald active/verified indicators (`#10B981`), amber focus accents (`#F59E0B`), and crimson lockout alerts (`#EF4444`).
- **Typography & Hierarchy**: Clean sans-serif for English and Persian RTL parity, paired with monospace `tabular-nums` for lockout timers, masked passcode hints, and audit timestamps.
- **Component Styling & Layout**: Single-elevation centered card (`max-w-md`) for the two-stage Access Gate; unified Google profile pill + **Lock / Sign Out** control in the header; seamless status badge in the AI Training panel confirming Google Cloud Sync is active (with zero legacy Firebase login UI).

---

## 3. Key Product Decisions & Trade-Offs

- **Decision 1: Complete Removal of `firebase/auth` & Client-Side Firebase SDK Calls**
  - *Chosen Approach*: Remove all client `firebase/auth` and direct browser `firebase/firestore` calls from the frontend, replacing both auth and cloud data sync (including AI RL model memory and historical training runs) with authenticated Express API endpoints backed by the Direct Google OAuth 2.0 session.
  - *Why*: Directly resolves the user's issue where Firebase Auth fails to sign in anywhere in the app and eliminates dual authentication states between site access and AI data sync.
  - *Alternatives Considered*: Keeping Firebase Auth solely for AI data while using Direct Google OAuth for the site gate (explicitly rejected by user feedback).

- **Decision 2: Salted `scrypt` Passcodes + Admin-Only One-Time Reveal**
  - *Chosen Approach*: Hash passcodes on the Express server with 16-byte random salts and `scrypt`, storing only `{ salt, hash, prefixHint, label, active, expiresAt }` in Firestore (or server store if Starter Tier).
  - *Why*: Protects stored passcodes against leakage even if database records are inspected; admins revoke and issue replacements instead of retrieving plaintext secrets.
  - *Alternatives Considered*: Storing encrypted reversible passcodes (weaker security posture).

- **Decision 3: Stateful Two-Stage Session Binding**
  - *Chosen Approach*: The `HttpOnly` session cookie must record `passcodeVerified: true` before `/api/auth/google/url` will generate an OAuth authorization URL.
  - *Why*: Guarantees nobody can skip Stage 1 by invoking the Google OAuth endpoint directly.
  - *Alternatives Considered*: Checking the passcode only after Google OAuth completes (creates unnecessary OAuth traffic from unauthorized visitors).

- **Decision 4: AI Studio Iframe & Local Electron Cookie Adaptation**
  - *Chosen Approach*: Issue `HttpOnly; Secure; SameSite=None` (never `Partitioned`) cookies whenever served over HTTPS (`APP_URL` / AI Studio Nginx `trust proxy`), automatically adapting to `HttpOnly; SameSite=Lax` when bound strictly to `http://127.0.0.1` in local Electron `.exe` builds.
  - *Why*: Works reliably inside cross-origin AI Studio preview iframes without breaking standalone Windows desktop packaging.

---

## 4. Technical Architecture & Data Strategy *(Technical Reference)*

### Architecture & Component Diagram
```text
┌──────────────────────────────────────────────────────────────────────────────┐
│                  Browser / Electron Client (Zero Firebase SDK)               │
│                                                                              │
│  ┌──────────────────────────────┐        ┌────────────────────────────────┐  │
│  │     Unified Auth Gate UI     │        │   Unlocked Market Radar SPA    │  │
│  │  • Stage 1: Passcode Input   │───────▶│  • Live Charts, Radar & Alerts │  │
│  │    + Lockout Countdown       │ unlock │  • AI History & RL Model Sync  │  │
│  │  • Stage 2: Direct Google    │        │    (via Google OAuth Session)  │  │
│  │    OAuth Popup Button        │        │  • Admin Passcodes Settings Tab│  │
│  └──────────────┬───────────────┘        └───────────────┬────────────────┘  │
└─────────────────┼────────────────────────────────────────┼───────────────────┘
                  │ credentials: 'include' (HttpOnly Cookie + Origin Guard)
                  ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│                    Express Server Security & Data Gateway                    │
│                                                                              │
│  ┌────────────────────────────────────────────────────────────────────────┐  │
│  │ Trust Proxy + Signed HttpOnly Session Middleware + Origin CSRF Guard   │  │
│  └──────┬───────────────────────┬────────────────────────┬────────────────┘  │
│         │                       │                        │                   │
│         ▼                       ▼                        ▼                   │
│  ┌──────────────────┐  ┌─────────────────────┐  ┌─────────────────────────┐  │
│  │ Auth & OAuth API │  │ Admin Passcodes API │  │ Protected Market, AI &  │  │
│  │ • passcode check │  │  (Admin role only)  │  │ Workspace Sync APIs     │  │
│  │   scrypt+lockout │  │ • list / create     │  │ • /api/ohlcv & macro    │  │
│  │ • google/url     │  │ • toggle / revoke   │  │ • /api/briefing (Gemini)│  │
│  │ • /auth/callback │  └──────────┬──────────┘  │ • /api/sync/ai-memory   │  │
│  │ • session/logout │             │             │ • /api/sync/workspace   │  │
│  └──────┬───────────┘             │             └────────────┬────────────┘  │
└─────────┼─────────────────────────┼──────────────────────────┼───────────────┘
          │                         │                          │
          ▼                         ▼                          ▼
┌─────────────────────┐   ┌────────────────────────────────────────────────────┐
│  Google OAuth 2.0   │   │  Server Storage (Firestore via Admin SDK OR        │
│  • Code Exchange    │   │  Encrypted Local Store if Starter Tier w/o IAM)    │
│    (server-side)    │   │  • accessPasscodes/{codeId} (salted scrypt hashes) │
│  • OIDC UserInfo    │   │  • authLockouts/{ipHash} (failed attempt tracking) │
│    (sub, email)     │   │  • users/{googleSub}/aiMemory, trainingRuns,       │
└─────────────────────┘   │    preferences, drawings, journal, audio, trades   │
                          └────────────────────────────────────────────────────┘
```

### Data Model & State
- **Server Session Record (Signed `HttpOnly` Cookie + Server Session Map)**:
  - `sid`: 32-byte random session ID.
  - `passcodeVerified`: Boolean (`false` until Stage 1 passes).
  - `role`: `'admin' | 'member' | null`.
  - `passcodeId`: `'master-env'` or Firestore `codeId` (validated dynamically against active status so revoked passcodes terminate active member sessions immediately).
  - `googleUser`: `{ sub, email, name, picture } | null`.
- **Passcode Record (`accessPasscodes/{codeId}`)**:
  - `codeId`, `label`, `prefixHint`, `salt`, `hash` (`scrypt`), `active`, `expiresAt`, `useCount`, `lastUsedAt`, `createdAt`, `createdByEmail`.
- **Unified User & AI Data (`users/{googleSub}/...`)**:
  - `modelMemories/{symbol}`, `trainingRuns/{runId}`, `settings/preferences`, `settings/audioPreferences`, `chartDrawings/{scopeKey}`, `journalEntries/{entryId}`, `paperTrades/{tradeId}` — all persisted via authenticated Express sync routes keyed strictly by the verified Google OAuth `sub` ID (zero Firebase Auth dependency).

### Interactive Component & State Mapping
- **Auth Session Provider**: Hydrates from `GET /api/auth/session`, exposes `verifyPasscode`, `launchGoogleOAuth`, `logout`, and handles global `401`/`403` responses by immediately returning the app to the Access Gate.
- **Stage 1 Passcode Form**: Disables submit while busy or locked out, tracks live `retryAfterSec` countdowns per second, and resets cleanly when the timer expires.
- **Stage 2 Google OAuth Trigger**: Requests `/api/auth/google/url`, opens the centered popup, enforces strict origin checks (`isTrustedOAuthOrigin(event.origin)` and `event.source === popup`) on `postMessage`, and polls `popup.closed` to clean up cancelled attempts.
- **AI Training & Cloud Sync Panels**: Replaced legacy `firebase/auth` sign-in calls with unified Google OAuth session status—automatically loading and saving AI model memory and training runs through `/api/sync/ai-memory` and `/api/sync/training-runs` as soon as the user enters the app.
- **Admin Passcodes Panel**: Mounted only when `role === 'admin'`; supports creating custom or random passcodes with a one-time copyable reveal box, toggling active status, and deleting codes with confirmation.

### Key Security & OAuth Sequences
1. **Passcode Verification & Lockout Sequence**:
   - Reads `APP_MASTER_PASSCODE` from server environment secrets first (constant-time SHA-256 comparison). If unmatched, queries active non-expired `accessPasscodes` records and verifies via `scrypt` + `timingSafeEqual`.
   - Failed attempts increment the caller's lockout counter; reaching 5 failures triggers a temporary cooldown (e.g., 5 minutes, escalating on repeated lockouts) returning HTTP `429` with `retryAfterSec`.
2. **Direct Google OAuth 2.0 Popup Sequence**:
   - Server generates a cryptographic `state` + browser-bound `oauth_state_nonce` `HttpOnly` cookie, redirects Google consent back to `/auth/callback` (and `/auth/callback/`), exchanges the authorization code server-side using `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET`, verifies Google profile via OIDC `userinfo`, attaches `googleUser` to the session cookie, and renders minimal self-closing callback HTML posting `{ type: 'OAUTH_AUTH_SUCCESS' }` to `window.location.origin`.
3. **Strict Route Enforcement**:
   - Unauthenticated requests can ONLY reach `/api/health`, `/api/auth/session`, `/api/auth/passcode`, `/api/auth/logout`, and static frontend shell assets.
   - `/api/auth/google/url` and `/auth/callback*` require `passcodeVerified === true`.
   - All market feeds, Gemini AI briefings, and AI/workspace cloud sync endpoints require BOTH `passcodeVerified === true` AND `googleUser !== null`.
   - `/api/admin/passcodes/*` requires BOTH stages AND `role === 'admin'`.
