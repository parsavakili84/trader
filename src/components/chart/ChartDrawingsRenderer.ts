/**
 * Pure Canvas 2D renderer for persisted manual chart drawings & active draft previews
 * (Horizontal Line, Trendline, Fibonacci Retracement with Golden Pocket, Rectangle, Measure, and 🔔 Alerts).
 */

import { computeFibonacciLevels } from "../../quant/openTickEngine";
import type { ChartDrawing, ChartDrawingPoint, DrawingTool } from "../../quant/chartDrawings";
import { classifyAssetClass } from "../../quant/multiAssetQuant";
import { pickAccessibleInk, type ThemeTokens } from "../../lib/theme";
import { fmtChartPrice } from "./chartHelpers";

export interface RenderManualDrawingsParams {
  ctx: CanvasRenderingContext2D;
  drawings: ChartDrawing[];
  selectedDrawingId: string | null;
  draftStart: ChartDrawingPoint | null;
  draftPreview: ChartDrawingPoint | null;
  activeTool: DrawingTool;
  symbol: string;
  W: number;
  padLeft: number;
  padTop: number;
  plotW: number;
  priceHeight: number;
  stepX: number;
  timeToX: (timeSec: number) => number;
  priceToY: (price: number) => number;
  themeTokens: ThemeTokens;
  colors: {
    bullMain: string;
    bearMain: string;
    bullInk: string;
    bearInk: string;
    amberInk: string;
    neutralPillInk: string;
    labelBoxBg: string;
  };
}

export function renderManualDrawingsLayer(params: RenderManualDrawingsParams): void {
  const {
    ctx,
    drawings,
    selectedDrawingId,
    draftStart,
    draftPreview,
    activeTool,
    symbol,
    W,
    padLeft,
    padTop,
    plotW,
    priceHeight,
    stepX,
    timeToX,
    priceToY,
    themeTokens,
    colors,
  } = params;

  const { bullMain, bearMain, bullInk, bearInk, amberInk, neutralPillInk, labelBoxBg } = colors;

  const drawItem = (
    d: Omit<ChartDrawing, "id" | "createdAt"> & { id?: string },
    isDraft: boolean
  ) => {
    const isSelected = Boolean(d.id && d.id === selectedDrawingId);
    const x1 = timeToX(d.p1.time);
    const y1 = priceToY(d.p1.price);
    const x2 = timeToX(d.p2.time);
    const y2 = priceToY(d.p2.price);

    ctx.save();
    if (d.type === "hline") {
      const clampedY = Math.max(padTop, Math.min(padTop + priceHeight, y1));
      const hColor = d.alertEnabled || isSelected ? amberInk : neutralPillInk;
      ctx.strokeStyle = hColor;
      ctx.lineWidth = isSelected || d.alertEnabled ? 1.9 : 1.4;
      ctx.setLineDash(isDraft ? [4, 3] : [6, 3]);
      ctx.beginPath();
      ctx.moveTo(Math.max(padLeft, x1), clampedY);
      ctx.lineTo(padLeft + plotW, clampedY);
      ctx.stroke();

      ctx.fillStyle = hColor;
      ctx.fillRect(padLeft + plotW + 2, clampedY - 8, W - (padLeft + plotW) - 5, 16);
      ctx.fillStyle = pickAccessibleInk(hColor, "#FFFFFF", "#080C10");
      ctx.font = "bold 10px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "left";
      const tagPrefix = d.alertEnabled ? "🔔 " : "";
      ctx.fillText(
        `${tagPrefix}${fmtChartPrice(d.p1.price)}`,
        padLeft + plotW + 5,
        clampedY + 3.5
      );
    } else if (d.type === "trendline") {
      ctx.strokeStyle = isSelected || d.alertEnabled ? amberInk : themeTokens.textPrimary;
      ctx.lineWidth = isSelected || d.alertEnabled ? 2.1 : 1.6;
      if (isDraft) ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

      if (d.alertEnabled) {
        ctx.font = "bold 10px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.fillStyle = amberInk;
        ctx.textAlign = "left";
        ctx.fillText(
          "🔔",
          Math.min(padLeft + plotW - 18, Math.max(padLeft + 4, x2 + 4)),
          y2 - 4
        );
      }

      if (isSelected || isDraft) {
        ctx.fillStyle = amberInk;
        ctx.beginPath();
        ctx.arc(x1, y1, 3.5, 0, Math.PI * 2);
        ctx.arc(x2, y2, 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (d.type === "fib") {
      const leftX = Math.max(padLeft, Math.min(x1, x2));
      const rightX = Math.min(padLeft + plotW, Math.max(x1, x2, leftX + 70));
      const levels = computeFibonacciLevels(d.p1.price, d.p2.price);

      const lvl50 = levels.find((l) => l.ratio === 0.5);
      const lvl618 = levels.find((l) => l.ratio === 0.618);
      if (lvl50 && lvl618) {
        const gy1 = priceToY(lvl50.price);
        const gy2 = priceToY(lvl618.price);
        ctx.fillStyle = isSelected ? "rgba(251, 191, 36, 0.18)" : "rgba(212, 164, 74, 0.12)";
        ctx.fillRect(leftX, Math.min(gy1, gy2), rightX - leftX, Math.abs(gy2 - gy1));
      }

      ctx.font = "bold 9.5px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "left";
      for (const lvl of levels) {
        const ly = priceToY(lvl.price);
        if (ly < padTop - 4 || ly > padTop + priceHeight + 4) continue;
        ctx.strokeStyle = lvl.isGoldenPocket
          ? amberInk
          : lvl.ratio === 0 || lvl.ratio === 1
            ? neutralPillInk
            : "rgba(148, 163, 184, 0.55)";
        ctx.lineWidth = lvl.isGoldenPocket || isSelected ? 1.4 : 1;
        ctx.setLineDash(lvl.isGoldenPocket ? [] : [4, 3]);
        ctx.beginPath();
        ctx.moveTo(leftX, ly);
        ctx.lineTo(rightX, ly);
        ctx.stroke();

        ctx.fillStyle = lvl.isGoldenPocket ? amberInk : themeTokens.textMuted;
        ctx.fillText(`${lvl.label} · ${fmtChartPrice(lvl.price)}`, leftX + 4, ly - 3);
      }
    } else if (d.type === "rect") {
      const rx = Math.min(x1, x2);
      const ry = Math.min(y1, y2);
      const rw = Math.max(4, Math.abs(x2 - x1));
      const rh = Math.max(4, Math.abs(y2 - y1));
      ctx.fillStyle = isSelected ? "rgba(251, 191, 36, 0.16)" : "rgba(56, 189, 248, 0.13)";
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeStyle = isSelected ? amberInk : neutralPillInk;
      ctx.lineWidth = isSelected ? 1.8 : 1.1;
      ctx.strokeRect(rx, ry, rw, rh);
    } else if (d.type === "measure") {
      const rx = Math.min(x1, x2);
      const ry = Math.min(y1, y2);
      const rw = Math.max(4, Math.abs(x2 - x1));
      const rh = Math.max(4, Math.abs(y2 - y1));
      const priceDiff = d.p2.price - d.p1.price;
      const pctDiff = d.p1.price > 0 ? (priceDiff / d.p1.price) * 100 : 0;
      const up = priceDiff >= 0;
      ctx.fillStyle = up ? "rgba(16, 185, 129, 0.16)" : "rgba(244, 63, 94, 0.16)";
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeStyle = up ? bullMain : bearMain;
      ctx.lineWidth = 1.2;
      ctx.strokeRect(rx, ry, rw, rh);

      const barsEst = Math.max(1, Math.round(Math.abs(x2 - x1) / Math.max(1, stepX)));
      const mCcy = classifyAssetClass(symbol) === "FOREX" ? "" : "$";
      const label = `${up ? "+" : "-"}${mCcy}${fmtChartPrice(Math.abs(priceDiff))} (${up ? "+" : ""}${pctDiff.toFixed(2)}%) · ${barsEst}b`;
      ctx.font = "bold 10px ui-monospace, SFMono-Regular, Menlo, monospace";
      const tw = ctx.measureText(label).width;
      const lx = rx + rw / 2;
      const ly = ry + rh / 2;
      ctx.fillStyle = labelBoxBg;
      ctx.fillRect(lx - tw / 2 - 5, ly - 8, tw + 10, 16);
      ctx.fillStyle = up ? bullInk : bearInk;
      ctx.textAlign = "center";
      ctx.fillText(label, lx, ly + 3.5);
    }
    ctx.restore();
  };

  for (const d of drawings) {
    drawItem(d, false);
  }
  if (
    draftStart &&
    draftPreview &&
    activeTool !== "none" &&
    activeTool !== "select" &&
    activeTool !== "hline"
  ) {
    drawItem({ type: activeTool, p1: draftStart, p2: draftPreview }, true);
  }
}
