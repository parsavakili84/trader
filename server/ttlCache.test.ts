import test from "node:test";
import assert from "node:assert/strict";
import { TtlCoalescingCache } from "./ttlCache";

test("TtlCoalescingCache returns cached hits within TTL and expires afterwards", async () => {
  let now = 1_000;
  const cache = new TtlCoalescingCache<string>(8, () => now);

  let fetches = 0;
  const r1 = await cache.getOrFetch("BTCUSDT:1h", 5_000, async () => {
    fetches += 1;
    return `v${fetches}`;
  });
  assert.equal(r1.value, "v1");
  assert.equal(r1.cached, false);

  now += 2_000;
  const r2 = await cache.getOrFetch("BTCUSDT:1h", 5_000, async () => {
    fetches += 1;
    return `v${fetches}`;
  });
  assert.equal(r2.value, "v1");
  assert.equal(r2.cached, true);
  assert.equal(fetches, 1);

  now += 4_000;
  const r3 = await cache.getOrFetch("BTCUSDT:1h", 5_000, async () => {
    fetches += 1;
    return `v${fetches}`;
  });
  assert.equal(r3.value, "v2");
  assert.equal(r3.cached, false);
  assert.equal(fetches, 2);
});

test("TtlCoalescingCache coalesces concurrent in-flight fetches and does not cache failures", async () => {
  const cache = new TtlCoalescingCache<number>(8);
  let calls = 0;

  const [a, b, c] = await Promise.all([
    cache.getOrFetch("k1", 5_000, async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 15));
      return 42;
    }),
    cache.getOrFetch("k1", 5_000, async () => {
      calls += 1;
      return 99;
    }),
    cache.getOrFetch("k1", 5_000, async () => {
      calls += 1;
      return 100;
    }),
  ]);

  assert.equal(calls, 1);
  assert.equal(a.value, 42);
  assert.equal(b.value, 42);
  assert.equal(c.value, 42);

  // Failures should not poison cache
  let failCalls = 0;
  await assert.rejects(() =>
    cache.getOrFetch("fail-key", 5_000, async () => {
      failCalls += 1;
      throw new Error("boom");
    })
  );
  const recovered = await cache.getOrFetch("fail-key", 5_000, async () => {
    failCalls += 1;
    return 7;
  });
  assert.equal(failCalls, 2);
  assert.equal(recovered.value, 7);
});

test("TtlCoalescingCache enforces maxEntries with LRU eviction", () => {
  let now = 10_000;
  const cache = new TtlCoalescingCache<number>(4, () => now);
  cache.set("a", 1, 60_000);
  cache.set("b", 2, 60_000);
  cache.set("c", 3, 60_000);
  cache.set("d", 4, 60_000);
  // Touch "a" so "b" becomes least recently used
  assert.equal(cache.get("a"), 1);
  cache.set("e", 5, 60_000);

  assert.equal(cache.size(), 4);
  assert.equal(cache.get("b"), undefined);
  assert.equal(cache.get("a"), 1);
  assert.equal(cache.get("e"), 5);
});
