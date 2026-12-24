import React from "react";
import ReactDOM from "react-dom/client";
import "./index.css";
import { App } from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { applyThemeToDocument, loadStoredThemeState, resolveThemeTokens } from "./lib/theme";

const initialTheme = loadStoredThemeState();
applyThemeToDocument(resolveThemeTokens(initialTheme.themeId, initialTheme.customPalette));

const rootEl = document.getElementById("root");
if (rootEl) {
  ReactDOM.createRoot(rootEl).render(
    <React.StrictMode>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </React.StrictMode>
  );
}
