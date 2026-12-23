# Implementation Plan - Server File Persistence for RL Memory

Persist trained reinforcement learning policy and model memory (Q-tables, training episodes, Brier EMAs) to local server file storage (`/.data/rl_memory.json` or `data/rl_memory.json`) via robust Express API endpoints, ensuring data is preserved across application restarts and container power cycles.

## User Requirements Addressed
- "دیتا هایی که لرن کرده رو توی دیتا بیس ذخیره کن تا با باز و بسته شدن از بین نرن" (Store learned data in database/server file so it persists across restarts).
- User selected: **Local server file storage**.

## Proposed Changes

### 1. Server-Side Persistence (`server.ts`)
- Add Express API routes:
  - `GET /api/rl-memory`: Reads the persisted RL memory JSON file from disk (`data/rl_memory.json`). If the file does not exist or is malformed, returns default empty memory.
  - `POST /api/rl-memory`: Receives and validates RL memory payload from the client and atomically writes it to disk (`data/rl_memory.json`).
- Ensure the `data/` directory is created automatically on server startup if missing.

### 2. Client-Side API Sync (`src/quant/deepRlModel.ts`)
- Update `loadRlMemory` and `saveRlMemory`:
  - When running in web / local server mode (`hasApiBackend()`), fetch initial RL memory from `GET /api/rl-memory` and asynchronously sync memory updates to `POST /api/rl-memory`.
  - Maintain robust in-memory and `localStorage` fallback so offline or static tests never break.

### 3. Verification & Testing
- Add unit tests in `src/quant/quant.test.ts` verifying server file persistence round-trip.
- Run `npm run build`, `compile_applet`, `lint_applet`, and Playwright verification.
