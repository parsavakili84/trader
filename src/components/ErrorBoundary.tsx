import React from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";

interface ErrorBoundaryProps {
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, message: "" };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const raw = error instanceof Error ? error.message : String(error);
    let friendly = "An unexpected application error occurred.";
    try {
      const parsed = JSON.parse(raw) as { error?: string; operationType?: string };
      if (parsed && typeof parsed.error === "string") {
        friendly = parsed.error.includes("permission")
          ? "Cloud memory sync requires an active verified sign-in session."
          : parsed.error;
      }
    } catch {
      if (raw && raw.length < 240) friendly = raw;
    }
    return { hasError: true, message: friendly };
  }

  componentDidCatch(error: unknown): void {
    console.error("Market Radar ErrorBoundary caught:", error);
  }

  handleRecover = (): void => {
    this.setState({ hasError: false, message: "" });
  };

  render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-rm-canvas text-rm-ink flex items-center justify-center p-6">
          <div className="max-w-md w-full rounded-xl border border-rm-border bg-rm-surface p-6 space-y-4">
            <div className="flex items-center gap-2 text-rm-amber">
              <AlertTriangle className="h-5 w-5 shrink-0" />
              <h1 className="font-display text-lg font-bold">بازیابی رادار مارکت · Recovery</h1>
            </div>
            <p className="text-sm text-rm-muted leading-relaxed">{this.state.message}</p>
            <div className="flex items-center gap-3 pt-1">
              <button
                type="button"
                onClick={this.handleRecover}
                className="inline-flex items-center gap-1.5 rounded-md bg-rm-accent px-4 py-2 text-xs font-semibold text-rm-accent-contrast hover:bg-rm-accent-hover transition-colors"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Resume Dashboard
              </button>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="rounded-md border border-rm-border bg-rm-header px-4 py-2 text-xs font-medium text-rm-ink hover:border-rm-border-strong transition-colors"
              >
                Reload Page
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
