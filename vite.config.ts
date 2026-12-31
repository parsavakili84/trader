import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";

const APP_BUILT_AT_UTC = new Date().toISOString();
const APP_BUILD_ID =
  process.env.APP_BUILD_ID ||
  process.env.MARKET_RADAR_DEV_BUILD_ID ||
  `v${APP_BUILT_AT_UTC.replace(/[-:.TZ]/g, "").slice(0, 14)}`;

function emitAppVersionPlugin(): Plugin {
  return {
    name: "emit-app-version-json",
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "app-version.json",
        source: JSON.stringify(
          {
            buildId: APP_BUILD_ID,
            builtAtUtc: APP_BUILT_AT_UTC,
          },
          null,
          2
        ),
      });
    },
  };
}

export default defineConfig({
  base: "./",
  define: {
    __APP_BUILD_ID__: JSON.stringify(APP_BUILD_ID),
    __APP_BUILT_AT_UTC__: JSON.stringify(APP_BUILT_AT_UTC),
  },
  plugins: [
    react(),
    tailwindcss(),
    emitAppVersionPlugin(),
    VitePWA({
      registerType: "prompt",
      injectRegister: null,
      includeAssets: [
        "icon.svg",
        "apple-touch-icon.png",
        "pwa-192x192.png",
        "pwa-512x512.png",
        "pwa-maskable-512x512.png",
      ],
      manifest: {
        id: "/",
        name: "رادار مارکت — Radar Market",
        short_name: "رادار مارکت",
        description:
          "رادار مارکت — تحلیل هوشمند بازار، آرنای ربات‌های معاملاتی و شبیه‌سازی یادگیری ماشین.",
        theme_color: "#0B0F17",
        background_color: "#0B0F17",
        display: "standalone",
        display_override: ["standalone", "minimal-ui"],
        orientation: "any",
        start_url: "/",
        scope: "/",
        dir: "rtl",
        lang: "fa",
        categories: ["finance", "utilities"],
        shortcuts: [
          {
            name: "نمای کلی بازار",
            short_name: "نمای کلی",
            description: "مشاهده تصمیم یکپارچه و نمودار زنده",
            url: "/?tab=overview",
            icons: [{ src: "pwa-192x192.png", sizes: "192x192", type: "image/png" }],
          },
          {
            name: "آرنای ربات‌ها",
            short_name: "آرنا",
            description: "رقابت زنده ۸ بات هوشمند بازار",
            url: "/?tab=arena",
            icons: [{ src: "pwa-192x192.png", sizes: "192x192", type: "image/png" }],
          },
          {
            name: "ربات FVG / شکار نقدینگی",
            short_name: "FVG",
            description: "سیگنال‌های دقیق شکار نقدینگی و iFVG",
            url: "/?tab=fvg",
            icons: [{ src: "pwa-192x192.png", sizes: "192x192", type: "image/png" }],
          },
          {
            name: "پژوهش و آزمایشگاه کوانت",
            short_name: "پژوهش",
            description: "ماتریس همبستگی، مونت‌کارلو و بررسی ریسک",
            url: "/?tab=research",
            icons: [{ src: "pwa-192x192.png", sizes: "192x192", type: "image/png" }],
          },
        ],
        icons: [
          {
            src: "pwa-192x192.png",
            sizes: "192x192",
            type: "image/png",
            purpose: "any",
          },
          {
            src: "pwa-512x512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "any",
          },
          {
            src: "pwa-maskable-512x512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
      workbox: {
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
        // Intentionally omit index.html & app-version.json from precache so
        // navigations always hit the network first and never get stuck on stale HTML.
        globPatterns: ["**/*.{js,css,ico,png,svg,woff2}"],
        globIgnores: ["**/app-version.json"],
        navigateFallback: null,
        runtimeCaching: [
          {
            urlPattern: ({ request }) => request.mode === "navigate",
            handler: "NetworkFirst",
            options: {
              cacheName: "rm-html-navigation",
              networkTimeoutSeconds: 4,
              expiration: {
                maxEntries: 8,
                maxAgeSeconds: 60 * 60 * 24,
              },
            },
          },
          {
            urlPattern: /^https:\/\/fonts\.(googleapis|gstatic)\.com\/.*/i,
            handler: "CacheFirst",
            options: {
              cacheName: "rm-google-fonts",
              expiration: {
                maxEntries: 20,
                maxAgeSeconds: 60 * 60 * 24 * 365,
              },
            },
          },
        ],
      },
      devOptions: {
        enabled: true,
        type: "module",
      },
    }),
  ],
  server: {
    host: "0.0.0.0",
    port: 3000,
    hmr: false,
    ws: false,
  },
  build: {
    outDir: "dist",
    assetsDir: "assets",
    emptyOutDir: true,
    sourcemap: false,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "react-vendor",
              test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/,
              priority: 30,
            },
            {
              name: "icons-vendor",
              test: /[\\/]node_modules[\\/]lucide-react[\\/]/,
              priority: 20,
            },
            {
              name: "chart-ui",
              test: /[\\/]src[\\/]components[\\/](CandlestickChart\.tsx|chart[\\/])/,
              priority: 18,
            },
            {
              name: "quant-engine",
              test: /[\\/]src[\\/]quant[\\/]/,
              maxSize: 400_000,
              priority: 15,
            },
            {
              name: "vendor",
              test: /[\\/]node_modules[\\/]/,
              maxSize: 400_000,
              priority: 10,
            },
          ],
        },
      },
    },
  },
});
