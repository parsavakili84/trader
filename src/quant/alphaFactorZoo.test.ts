import test from "node:test";
import assert from "node:assert/strict";
import { computeAlphaFactorZoo } from "./alphaFactorZoo";
import type { OhlcBar } from "./types";

function makeTrendBars(count: number, driftPerBar: number): OhlcBar[] {
  const bars: OhlcBar[] = [];
  let price = 2000;
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i * 0.35) * 2.5;
    const open = price;
    const close = Math.max(10, price + driftPerBar + wave);
    const high = Math.max(open, close) + 4;
    const low = Math.min(open, close) - 3;
    const volume = 1200 + i * 25 + (close > open ? 400 : 100);
    bars.push({
      time: 1700000000 + i * 3600,
      closeTime: 1700000000 + (i + 1) * 3600 - 1,
      open,
      high,
      low,
      close,
      volume,
    });
    price = close;
  }
  return bars;
}

test("computeAlphaFactorZoo returns unavailable when bars < 30", () => {
  const res = computeAlphaFactorZoo(makeTrendBars(12, 5));
  assert.equal(res.available, false);
  assert.equal(res.factors.length, 0);
});

test("computeAlphaFactorZoo produces all 6 finite factors on clean uptrend OHLCV", () => {
  const bars = makeTrendBars(90, 6);
  const res = computeAlphaFactorZoo(bars);
  assert.equal(res.available, true);
  assert.equal(res.factors.length, 6);
  assert.ok(res.compositeScore >= -100 && res.compositeScore <= 100);

  const rsqr = res.factors.find((f) => f.id === "qlib158_rsqr20")!;
  assert.ok(rsqr.rawValue > 0.8, `Expected high linear R^2 in strong uptrend, got ${rsqr.rawValue}`);
  assert.equal(rsqr.bias, "BULLISH");

  const corr = res.factors.find((f) => f.id === "qlib158_corr20")!;
  assert.ok(corr.rawValue > 0.5, `Expected positive price-volume coupling, got ${corr.rawValue}`);

  for (const f of res.factors) {
    assert.ok(Number.isFinite(f.zScore));
    assert.ok(Number.isFinite(f.rawValue));
    assert.ok(f.history.length > 0);
  }
});
