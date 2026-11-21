import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { isStoredAttachmentIntact } from "./attachment-integrity.js";

describe("Attachment integrity", () => {
  const original = Buffer.from("safe sample");
  const hash = createHash("sha256").update(original).digest("hex");

  it("accepts an unchanged attachment", () => {
    expect(isStoredAttachmentIntact(original, original.length, hash)).toBe(true);
  });

  it("rejects modified contents of the same size", () => {
    const modified = Buffer.from("fake sample");
    expect(isStoredAttachmentIntact(modified, original.length, hash)).toBe(false);
  });

  it("rejects a size mismatch", () => {
    expect(isStoredAttachmentIntact(original, original.length + 1, hash)).toBe(false);
  });

  it("rejects a missing checksum", () => {
    expect(isStoredAttachmentIntact(original, original.length, null)).toBe(false);
  });

  it("rejects an invalid checksum", () => {
    expect(isStoredAttachmentIntact(original, original.length, "invalid")).toBe(false);
  });
});
