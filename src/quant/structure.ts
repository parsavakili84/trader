/**
 * Deterministic Market Structure, Liquidity Zones, and Volume Profile:
 * - Confirmed fractal pivots with strict confirmation lag (leftBars / rightBars)
 * - BOS (Break of Structure) & CHoCH (Change of Character)
 * - 3-candle Fair Value Gaps (FVG) & Order Blocks (OB) with mitigation status
 * - Volume Profile (POC, VAH, VAL at 70% Value Area)
 */

import type {
  Direction,
  FractalPivot,
  IndicatorSeries,
  OhlcBar,
  PriceZone,
  StructureEvent,
  VolumeProfile,
  VolumeProfileBin,
} from "./types";

export function detectConfirmedFractalPivots(
  bars: OhlcBar[],
  leftBars = 3,
  rightBars = 3
): FractalPivot[] {
  const pivots: FractalPivot[] = [];
  const n = bars.length;

  // Pivot at i is strictly confirmed ONLY once bar i + rightBars has closed.
  for (let i = leftBars; i < n - rightBars; i++) {
    let isHigh = true;
    let isLow = true;

    for (let j = i - leftBars; j <= i + rightBars; j++) {
      if (j === i) continue;
      if (bars[j].high >= bars[i].high) isHigh = false;
      if (bars[j].low <= bars[i].low) isLow = false;
      if (!isHigh && !isLow) break;
    }

    const confirmedIdx = i + rightBars;
    if (isHigh) {
      pivots.push({
        index: i,
        confirmedAtIndex: confirmedIdx,
        time: bars[i].time,
        confirmedTime: bars[confirmedIdx].time,
        price: bars[i].high,
        kind: "HIGH",
      });
    }
    if (isLow) {
      pivots.push({
        index: i,
        confirmedAtIndex: confirmedIdx,
        time: bars[i].time,
        confirmedTime: bars[confirmedIdx].time,
        price: bars[i].low,
        kind: "LOW",
      });
    }
  }

  return pivots.sort((a, b) => a.confirmedAtIndex - b.confirmedAtIndex || a.index - b.index);
}

export function detectStructureEvents(
  bars: OhlcBar[],
  pivots: FractalPivot[]
): StructureEvent[] {
  const events: StructureEvent[] = [];
  let activeHigh: FractalPivot | null = null;
  let activeLow: FractalPivot | null = null;
  let highBroken = false;
  let lowBroken = false;
  let trendDir: Direction | null = null;

  let pCursor = 0;

  for (let i = 0; i < bars.length; i++) {
    // Only ingest pivots that have strictly reached their confirmation bar <= i
    while (pCursor < pivots.length && pivots[pCursor].confirmedAtIndex <= i) {
      const pv = pivots[pCursor];
      if (pv.kind === "HIGH") {
        activeHigh = pv;
        highBroken = false;
      } else {
        activeLow = pv;
        lowBroken = false;
      }
      pCursor += 1;
    }

    const bar = bars[i];

    if (activeHigh && !highBroken && bar.close > activeHigh.price) {
      const eventType: "BOS" | "CHoCH" = trendDir === "BEARISH" ? "CHoCH" : "BOS";
      // Locate origin swing low extreme between reference high and break candle
      const scanFrom = Math.max(0, activeHigh.index);
      let originIndex = Math.max(0, i - 1);
      let originPrice = bars[originIndex].low;
      for (let k = scanFrom; k < i; k++) {
        if (bars[k].low <= originPrice) {
          originPrice = bars[k].low;
          originIndex = k;
        }
      }

      events.push({
        index: i,
        time: bar.time,
        type: eventType,
        direction: "BULLISH",
        breakLevel: activeHigh.price,
        closePrice: bar.close,
        referencePivotTime: activeHigh.time,
        referencePivotIndex: activeHigh.index,
        originIndex,
        originPrice,
      });
      highBroken = true;
      trendDir = "BULLISH";
    } else if (activeLow && !lowBroken && bar.close < activeLow.price) {
      const eventType: "BOS" | "CHoCH" = trendDir === "BULLISH" ? "CHoCH" : "BOS";
      // Locate origin swing high extreme between reference low and break candle
      const scanFrom = Math.max(0, activeLow.index);
      let originIndex = Math.max(0, i - 1);
      let originPrice = bars[originIndex].high;
      for (let k = scanFrom; k < i; k++) {
        if (bars[k].high >= originPrice) {
          originPrice = bars[k].high;
          originIndex = k;
        }
      }

      events.push({
        index: i,
        time: bar.time,
        type: eventType,
        direction: "BEARISH",
        breakLevel: activeLow.price,
        closePrice: bar.close,
        referencePivotTime: activeLow.time,
        referencePivotIndex: activeLow.index,
        originIndex,
        originPrice,
      });
      lowBroken = true;
      trendDir = "BEARISH";
    }
  }

  return events;
}

export function detectZones(
  bars: OhlcBar[],
  indicators: IndicatorSeries,
  structureEvents: StructureEvent[]
): PriceZone[] {
  const fvgZones: PriceZone[] = [];
  const obZones: PriceZone[] = [];

  // 1. 3-candle Fair Value Gaps (strictly causal: uses i-2, i-1, i)
  for (let i = 2; i < bars.length; i++) {
    const atr = indicators.atr14[i] ?? Math.abs(bars[i].high - bars[i].low);
    const minGap = atr * 0.25;
    const fvgStartIdx = i - 1;

    // Bullish FVG: bar[i-2].high < bar[i].low
    if (bars[i].low - bars[i - 2].high > minGap) {
      const linkedEv = structureEvents.find(
        (ev) =>
          ev.direction === "BULLISH" &&
          fvgStartIdx >= (ev.originIndex ?? Math.max(0, ev.index - 10)) &&
          fvgStartIdx <= ev.index
      );
      fvgZones.push({
        id: `fvg-bull-${i}`,
        kind: "FVG",
        direction: "BULLISH",
        startIndex: fvgStartIdx,
        startTime: bars[fvgStartIdx].time,
        top: bars[i].low,
        bottom: bars[i - 2].high,
        mitigated: false,
        mitigatedAtIndex: null,
        isStructureLinked: Boolean(linkedEv),
        linkedStructureType: linkedEv?.type,
        linkedStructureTime: linkedEv?.time,
        linkedStructureIndex: linkedEv?.index,
        parentOriginPrice: linkedEv?.originPrice,
        lifecycle: "FRESH",
        retestedAtIndex: null,
      });
    }

    // Bearish FVG: bar[i-2].low > bar[i].high
    if (bars[i - 2].low - bars[i].high > minGap) {
      const linkedEv = structureEvents.find(
        (ev) =>
          ev.direction === "BEARISH" &&
          fvgStartIdx >= (ev.originIndex ?? Math.max(0, ev.index - 10)) &&
          fvgStartIdx <= ev.index
      );
      fvgZones.push({
        id: `fvg-bear-${i}`,
        kind: "FVG",
        direction: "BEARISH",
        startIndex: fvgStartIdx,
        startTime: bars[fvgStartIdx].time,
        top: bars[i - 2].low,
        bottom: bars[i].high,
        mitigated: false,
        mitigatedAtIndex: null,
        isStructureLinked: Boolean(linkedEv),
        linkedStructureType: linkedEv?.type,
        linkedStructureTime: linkedEv?.time,
        linkedStructureIndex: linkedEv?.index,
        parentOriginPrice: linkedEv?.originPrice,
        lifecycle: "FRESH",
        retestedAtIndex: null,
      });
    }
  }

  // 2. Order Blocks anchored to last opposing candle before BOS/CHoCH impulse
  for (const ev of structureEvents) {
    const atr = indicators.atr14[ev.index] ?? 0;
    const impulseBody = Math.abs(bars[ev.index].close - bars[ev.index].open);
    if (atr > 0 && impulseBody < atr * 0.55) continue;

    for (let j = ev.index - 1; j >= Math.max(0, ev.index - 8); j--) {
      const candle = bars[j];
      const isBearCandle = candle.close < candle.open;
      const isBullCandle = candle.close > candle.open;

      if (ev.direction === "BULLISH" && isBearCandle) {
        obZones.push({
          id: `ob-bull-${j}`,
          kind: "ORDER_BLOCK",
          direction: "BULLISH",
          startIndex: j,
          startTime: candle.time,
          top: Math.max(candle.open, candle.close),
          bottom: candle.low,
          mitigated: false,
          mitigatedAtIndex: null,
          isStructureLinked: true,
          linkedStructureType: ev.type,
          linkedStructureTime: ev.time,
          linkedStructureIndex: ev.index,
          parentOriginPrice: ev.originPrice,
          lifecycle: "FRESH",
          retestedAtIndex: null,
        });
        break;
      }

      if (ev.direction === "BEARISH" && isBullCandle) {
        obZones.push({
          id: `ob-bear-${j}`,
          kind: "ORDER_BLOCK",
          direction: "BEARISH",
          startIndex: j,
          startTime: candle.time,
          top: candle.high,
          bottom: Math.min(candle.open, candle.close),
          mitigated: false,
          mitigatedAtIndex: null,
          isStructureLinked: true,
          linkedStructureType: ev.type,
          linkedStructureTime: ev.time,
          linkedStructureIndex: ev.index,
          parentOriginPrice: ev.originPrice,
          lifecycle: "FRESH",
          retestedAtIndex: null,
        });
        break;
      }
    }
  }

  // 3. Strict bar-by-bar lifecycle tracking on closed candles
  for (const z of fvgZones) {
    let lifecycle: "FRESH" | "RETESTED" | "INVALIDATED" = "FRESH";
    for (let k = z.startIndex + 2; k < bars.length; k++) {
      const b = bars[k];
      if (z.direction === "BULLISH") {
        // Closed candle beyond far boundary (bottom) or origin swing invalidates FVG
        if (
          b.close < z.bottom ||
          (z.parentOriginPrice !== undefined && b.close < z.parentOriginPrice)
        ) {
          lifecycle = "INVALIDATED";
          z.mitigated = true;
          z.mitigatedAtIndex = k;
          break;
        }
        // Price tapped into the zone and stayed valid on close
        if (b.low <= z.top && lifecycle === "FRESH") {
          lifecycle = "RETESTED";
          z.retestedAtIndex = k;
        }
      } else {
        if (
          b.close > z.top ||
          (z.parentOriginPrice !== undefined && b.close > z.parentOriginPrice)
        ) {
          lifecycle = "INVALIDATED";
          z.mitigated = true;
          z.mitigatedAtIndex = k;
          break;
        }
        if (b.high >= z.bottom && lifecycle === "FRESH") {
          lifecycle = "RETESTED";
          z.retestedAtIndex = k;
        }
      }
    }
    z.lifecycle = lifecycle;
  }

  for (const z of obZones) {
    const mid = (z.top + z.bottom) / 2;
    for (let k = z.startIndex + 2; k < bars.length; k++) {
      if (z.direction === "BULLISH" && bars[k].low <= mid) {
        z.mitigated = true;
        z.mitigatedAtIndex = k;
        z.lifecycle = bars[k].close < z.bottom ? "INVALIDATED" : "RETESTED";
        break;
      }
      if (z.direction === "BEARISH" && bars[k].high >= mid) {
        z.mitigated = true;
        z.mitigatedAtIndex = k;
        z.lifecycle = bars[k].close > z.top ? "INVALIDATED" : "RETESTED";
        break;
      }
    }
  }

  // Keep all recent Structure-Linked FVGs (never crowded out by noise FVGs), recent OBs, and recent raw FVGs
  const linkedFvgs = fvgZones.filter((z) => z.isStructureLinked).slice(-10);
  const rawFvgs = fvgZones.filter((z) => !z.isStructureLinked).slice(-8);
  const recentObs = obZones.slice(-8);
  const combined = [...linkedFvgs, ...rawFvgs, ...recentObs];
  const dedup = Array.from(new Map(combined.map((z) => [z.id, z])).values());
  return dedup.sort((a, b) => a.startIndex - b.startIndex);
}

/**
 * Selects confirmed major swing highs & lows within [startIdx, endIdx) for clean chart callouts.
 * Strictly causal: only includes pivots whose confirmation bar (`confirmedAtIndex`) has closed (`< totalBars`).
 */
export function selectMajorSwingCallouts(
  pivots: FractalPivot[],
  startIdx: number,
  endIdx: number,
  totalBars: number,
  minBarSeparation = 7
): FractalPivot[] {
  const confirmedVisible = pivots.filter(
    (p) =>
      p.confirmedAtIndex < totalBars &&
      p.index >= startIdx &&
      p.index < endIdx
  );
  if (confirmedVisible.length === 0) return [];

  const highs = confirmedVisible
    .filter((p) => p.kind === "HIGH")
    .sort((a, b) => b.price - a.price);
  const lows = confirmedVisible
    .filter((p) => p.kind === "LOW")
    .sort((a, b) => a.price - b.price);

  const pickNonOverlapping = (sorted: FractalPivot[], maxCount: number): FractalPivot[] => {
    const picked: FractalPivot[] = [];
    for (const p of sorted) {
      if (picked.every((existing) => Math.abs(existing.index - p.index) >= minBarSeparation)) {
        picked.push(p);
        if (picked.length >= maxCount) break;
      }
    }
    return picked;
  };

  return [...pickNonOverlapping(highs, 4), ...pickNonOverlapping(lows, 4)].sort(
    (a, b) => a.index - b.index
  );
}

export function computeVolumeProfile(bars: OhlcBar[], numBins = 28): VolumeProfile {
  if (bars.length === 0) {
    return { poc: 0, vah: 0, val: 0, totalVolume: 0, bins: [] };
  }

  const windowBars = bars.slice(-160);
  let minPrice = Infinity;
  let maxPrice = -Infinity;
  for (const b of windowBars) {
    if (b.low < minPrice) minPrice = b.low;
    if (b.high > maxPrice) maxPrice = b.high;
  }

  if (!Number.isFinite(minPrice) || !Number.isFinite(maxPrice) || maxPrice <= minPrice) {
    const p = windowBars[windowBars.length - 1].close;
    return { poc: p, vah: p, val: p, totalVolume: 0, bins: [] };
  }

  const step = (maxPrice - minPrice) / numBins;
  const bins: VolumeProfileBin[] = Array.from({ length: numBins }, (_, i) => {
    const low = minPrice + i * step;
    const high = low + step;
    return {
      priceLow: low,
      priceHigh: high,
      priceMid: (low + high) / 2,
      volume: 0,
      inValueArea: false,
    };
  });

  let totalVolume = 0;
  for (const b of windowBars) {
    const vol = Math.max(0, b.volume);
    totalVolume += vol;
    const lowIdx = Math.max(0, Math.min(numBins - 1, Math.floor((b.low - minPrice) / step)));
    const highIdx = Math.max(0, Math.min(numBins - 1, Math.floor((b.high - minPrice) / step)));
    const span = Math.max(1, highIdx - lowIdx + 1);
    const volShare = vol / span;
    for (let idx = lowIdx; idx <= highIdx; idx++) {
      bins[idx].volume += volShare;
    }
  }

  let pocIdx = 0;
  for (let i = 1; i < numBins; i++) {
    if (bins[i].volume > bins[pocIdx].volume) pocIdx = i;
  }

  // Expand symmetrically from POC until 70% of total volume is captured (VAH / VAL)
  const targetVol = totalVolume * 0.7;
  let accVol = bins[pocIdx].volume;
  let loIdx = pocIdx;
  let hiIdx = pocIdx;
  bins[pocIdx].inValueArea = true;

  while (accVol < targetVol && (loIdx > 0 || hiIdx < numBins - 1)) {
    const nextLoVol = loIdx > 0 ? bins[loIdx - 1].volume : -1;
    const nextHiVol = hiIdx < numBins - 1 ? bins[hiIdx + 1].volume : -1;

    if (nextHiVol >= nextLoVol && hiIdx < numBins - 1) {
      hiIdx += 1;
      accVol += bins[hiIdx].volume;
      bins[hiIdx].inValueArea = true;
    } else if (loIdx > 0) {
      loIdx -= 1;
      accVol += bins[loIdx].volume;
      bins[loIdx].inValueArea = true;
    } else {
      break;
    }
  }

  return {
    poc: bins[pocIdx].priceMid,
    vah: bins[hiIdx].priceHigh,
    val: bins[loIdx].priceLow,
    totalVolume,
    bins,
  };
}
