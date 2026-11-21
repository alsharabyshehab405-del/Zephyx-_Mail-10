import { createHash } from "node:crypto";

export function isStoredAttachmentIntact(
  contents: Buffer,
  expectedSize: number,
  expectedChecksum: string | null | undefined
): boolean {
  if (!Number.isSafeInteger(expectedSize) || expectedSize < 0) {
    return false;
  }

  if (contents.length !== expectedSize) {
    return false;
  }

  if (
    typeof expectedChecksum !== "string" ||
    !/^[a-f0-9]{64}$/i.test(expectedChecksum)
  ) {
    return false;
  }

  const actual = createHash("sha256")
    .update(contents)
    .digest("hex");

  return actual === expectedChecksum.toLowerCase();
}
