/**
 * Resolves API endpoint URLs cleanly across:
 * - Web preview / standalone server (same-origin relative `/api/...`)
 * - Packaged Electron desktop app (`file://.../dist/index.html` calling
 *   the local loopback Express server `http://127.0.0.1:<port>/api/...`).
 */

export interface MarketRadarDesktopBridge {
  isDesktop: boolean;
  readOnly: boolean;
  platform: string;
  apiBaseUrl?: string | null;
}

declare global {
  interface Window {
    marketRadarDesktop?: MarketRadarDesktopBridge;
  }
}

export function getElectronApiBaseUrl(): string | null {
  if (typeof window === "undefined") return null;
  const raw = window.marketRadarDesktop?.apiBaseUrl;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (/^http:\/\/127\.0\.0\.1:\d+$/.test(trimmed)) {
    return trimmed;
  }
  return null;
}

export function hasApiBackend(): boolean {
  if (typeof window === "undefined") return false;
  if (getElectronApiBaseUrl() !== null) return true;
  return window.location.protocol === "http:" || window.location.protocol === "https:";
}

export function getApiUrl(path: string): string {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  const base = getElectronApiBaseUrl();
  return base ? `${base}${normalized}` : normalized;
}
