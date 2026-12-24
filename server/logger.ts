/**
 * Structured Backend Logger for Render Logs.
 * Formats every log line with an ISO timestamp and standardized searchable tags:
 * [boot], [storage], [storage:error], [sync:flush], [sync:skip], [sync:error],
 * [scheduler:init], [learn:cycle], [learn:error], [health], [api:error], [process:fatal]
 */

export type LogTag =
  | "[boot]"
  | "[storage]"
  | "[storage:error]"
  | "[sync:flush]"
  | "[sync:skip]"
  | "[sync:error]"
  | "[scheduler:init]"
  | "[learn:cycle]"
  | "[learn:error]"
  | "[health]"
  | "[api]"
  | "[api:error]"
  | "[process:fatal]";

function formatLine(tag: LogTag, msg: string, meta?: Record<string, unknown>): string {
  const ts = new Date().toISOString();
  if (!meta || Object.keys(meta).length === 0) {
    return `${ts} ${tag} ${msg}`;
  }
  return `${ts} ${tag} ${msg} ${JSON.stringify(meta)}`;
}

export const logger = {
  boot(msg: string, meta?: Record<string, unknown>): void {
    console.log(formatLine("[boot]", msg, meta));
  },

  storage(msg: string, meta?: Record<string, unknown>): void {
    console.log(formatLine("[storage]", msg, meta));
  },

  storageError(msg: string, err?: unknown, meta?: Record<string, unknown>): void {
    const errObj = (err && typeof err === "object") ? (err as Record<string, unknown>) : null;
    const errorDetails = {
      name: err instanceof Error ? err.name : undefined,
      code: errObj?.code ?? undefined,
      message: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack?.split("\n").slice(0, 3).join(" -> ") : undefined,
    };
    console.error(formatLine("[storage:error]", msg, { ...errorDetails, ...meta }));
  },

  syncFlush(msg: string, meta?: Record<string, unknown>): void {
    console.log(formatLine("[sync:flush]", msg, meta));
  },

  syncSkip(msg: string, meta?: Record<string, unknown>): void {
    console.log(formatLine("[sync:skip]", msg, meta));
  },

  syncError(msg: string, err?: unknown, meta?: Record<string, unknown>): void {
    const errObj = (err && typeof err === "object") ? (err as Record<string, unknown>) : null;
    const errorDetails = {
      name: err instanceof Error ? err.name : undefined,
      code: errObj?.code ?? undefined,
      message: err instanceof Error ? err.message : String(err),
    };
    console.error(formatLine("[sync:error]", msg, { ...errorDetails, ...meta }));
  },

  schedulerInit(msg: string, meta?: Record<string, unknown>): void {
    console.log(formatLine("[scheduler:init]", msg, meta));
  },

  learnCycle(msg: string, meta?: Record<string, unknown>): void {
    console.log(formatLine("[learn:cycle]", msg, meta));
  },

  learnError(msg: string, err?: unknown, meta?: Record<string, unknown>): void {
    const errObj = (err && typeof err === "object") ? (err as Record<string, unknown>) : null;
    const errorDetails = {
      name: err instanceof Error ? err.name : undefined,
      code: errObj?.code ?? undefined,
      message: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack?.split("\n").slice(0, 3).join(" -> ") : undefined,
    };
    console.error(formatLine("[learn:error]", msg, { ...errorDetails, ...meta }));
  },

  health(msg: string, meta?: Record<string, unknown>): void {
    console.log(formatLine("[health]", msg, meta));
  },

  api(msg: string, meta?: Record<string, unknown>): void {
    console.log(formatLine("[api]", msg, meta));
  },

  apiError(msg: string, err?: unknown, meta?: Record<string, unknown>): void {
    const errObj = (err && typeof err === "object") ? (err as Record<string, unknown>) : null;
    const errorDetails = {
      name: err instanceof Error ? err.name : undefined,
      code: errObj?.code ?? undefined,
      message: err instanceof Error ? err.message : String(err),
    };
    console.error(formatLine("[api:error]", msg, { ...errorDetails, ...meta }));
  },

  fatal(msg: string, err?: unknown, meta?: Record<string, unknown>): void {
    const errObj = (err && typeof err === "object") ? (err as Record<string, unknown>) : null;
    const errorDetails = {
      name: err instanceof Error ? err.name : undefined,
      code: errObj?.code ?? undefined,
      message: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack : undefined,
    };
    console.error(formatLine("[process:fatal]", msg, { ...errorDetails, ...meta }));
  },
};
