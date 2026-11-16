import { describe, expect, it } from "vitest";
import { isRetryableStatus } from "./provider-http.js";

describe("isRetryableStatus", () => {
  it("retries transient statuses only", () => {
    for (const status of [408, 425, 429, 500, 502, 503, 504]) expect(isRetryableStatus(status)).toBe(true);
    for (const status of [400, 401, 403, 404, 409, 422]) expect(isRetryableStatus(status)).toBe(false);
  });
});
