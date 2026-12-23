# Market Radar — Strictly Read-Only Market Structure & Regime Monitor

Market Radar is a **strictly read-only** desktop-ready web application for researching crypto market structure (`BOS` / `CHoCH`), `FVG` & Order Block zones, Volume Profile (`POC` / `VAH` / `VAL`), 5-regime classification with hysteresis (`LOW_LIQ_CHOP`), and conservative `MFE` / `MAE` outcome analytics.

> **Read-Only Safety:** Market Radar never places trades, never connects to brokerage accounts, and never asks for private exchange API keys. All metrics are hypothetical read-only research outputs — not financial advice or guaranteed profit.

---

## How to Build the Real Windows `.exe` via GitHub Actions

Because cloud Linux environments cannot natively compile signed or unsigned Windows `.exe` binaries, this repository includes a complete Electron packaging setup (`electron/main.cjs`, `electron/preload.cjs`, `build/icon.png`, and `package.json`) plus a Windows GitHub Actions workflow (`.github/workflows/build-windows-exe.yml`).

### Step-by-Step Instructions

1. **Push this repository to GitHub**
   ```bash
   git init
   git add .
   git commit -m "Initial Market Radar release"
   git branch -M main
   git remote add origin https://github.com/<your-username>/<your-repo>.git
   git push -u origin main
   ```

2. **Trigger the Windows `.exe` Build**
   - **Option A (Manual one-click):** Open your repository on GitHub → click the **Actions** tab → select **Build Windows Desktop Executable** → click **Run workflow** → **Run workflow**.
   - **Option B (Release tag):** Push a version tag such as `v1.0.0`:
     ```bash
     git tag v1.0.0
     git push origin v1.0.0
     ```

3. **Download Your Windows `.exe` Files**
   - Wait ~3–5 minutes for the `windows-latest` job to complete.
   - Click the finished workflow run → scroll down to **Artifacts** → download **`market-radar-windows-exe`**.
   - Unzip the download to find both:
     - **`Market Radar Setup 1.0.0.exe`** — Per-user Windows installer (no administrator prompt required).
     - **`MarketRadar-Portable.exe`** — Single-file portable app you can run directly without installing.

### Note on Windows SmartScreen ("Unknown publisher")

Because this workflow produces an **unsigned** personal build (`CSC_IDENTITY_AUTO_DISCOVERY: false`) without a paid EV Code Signing Certificate, Windows Defender SmartScreen will display *"Windows protected your PC — Unknown publisher"* the first time you run the `.exe`.

If you built the file yourself from your own GitHub repository:
1. Click **More info**.
2. Click **Run anyway**.

---

## Local Development

```bash
npm install
npm run dev
```

- Web preview runs on `http://localhost:3000`.
- To run unit tests: `npm test`
- To build the static web bundle: `npm run build`
- To build the Windows `.exe` locally on a Windows machine with Node 20: `npm run dist:win`
