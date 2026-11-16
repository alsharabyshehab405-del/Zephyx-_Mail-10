import { describe, expect, it } from "vitest";
import { FixedWindowLimiter } from "./rate-window.js";

describe("FixedWindowLimiter", () => {
  it("allows up to the limit per key and window, then refuses", () => {
    const limiter = new FixedWindowLimiter(3, 1_000);
    expect([1, 2, 3, 4, 5].map(() => limiter.consume("u1", 0))).toEqual([true, true, true, false, false]);
    expect(limiter.consume("u2", 0)).toBe(true); // other keys are independent
  });

  it("starts a new window after windowMs", () => {
    const limiter = new FixedWindowLimiter(1, 1_000);
    expect(limiter.consume("u", 0)).toBe(true);
    expect(limiter.consume("u", 999)).toBe(false);
    expect(limiter.consume("u", 1_000)).toBe(true);
  });

  it("does not grow without bound", () => {
    const limiter = new FixedWindowLimiter(1, 60_000, 50);
    for (let index = 0; index < 500; index += 1) limiter.consume(`key-${index}`, index);
    expect((limiter as unknown as { windows: Map<string, unknown> }).windows.size <= 50).toBe(true);
  });
});
