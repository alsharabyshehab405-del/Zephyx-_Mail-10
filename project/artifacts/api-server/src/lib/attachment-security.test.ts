import { describe, expect, it } from "vitest";
import { assertSafeAttachment, detectMagicMime } from "./attachment-security.js";

describe("attachment text sniffing (multi-byte UTF-8)", () => {
  it("accepts Arabic text when the 4 KB sample ends in the middle of a character", () => {
    // 1 ASCII byte + 3000 two-byte letters => the 4096th byte starts a character that is cut by the sample.
    const contents = Buffer.from("a" + "م".repeat(3000), "utf8");
    expect(contents.length).toBeGreaterThan(4096);
    expect(detectMagicMime(contents)).toBe("text/plain");
    expect(() => assertSafeAttachment(contents, "text/plain", "notes.txt")).not.toThrow();
  });

  it("accepts a long Arabic CSV regardless of where the sample boundary falls", () => {
    for (let prefix = 0; prefix < 4; prefix += 1) {
      const contents = Buffer.from("x".repeat(prefix) + "id,name\n" + "1,محمد\n".repeat(900), "utf8");
      expect(detectMagicMime(contents)).toBe("text/plain");
    }
  });

  it("accepts long 3-byte (CJK) and 4-byte (emoji) text at every alignment", () => {
    for (let prefix = 0; prefix < 4; prefix += 1) {
      expect(detectMagicMime(Buffer.from("x".repeat(prefix) + "中".repeat(2500), "utf8"))).toBe("text/plain");
      expect(detectMagicMime(Buffer.from("x".repeat(prefix) + "😀".repeat(2000), "utf8"))).toBe("text/plain");
    }
  });

  it("still rejects invalid UTF-8, NUL bytes, executables and empty files", () => {
    const invalid = Buffer.concat([Buffer.from("hello "), Buffer.from([0xff, 0xfe, 0xfa]), Buffer.from(" world")]);
    expect(detectMagicMime(invalid)).toBeNull();
    expect(detectMagicMime(Buffer.from([0x41, 0x00, 0x42, 0x43]))).toBeNull();
    expect(() => assertSafeAttachment(invalid, undefined, "x.txt")).toThrow();
    expect(() => assertSafeAttachment(Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]), undefined, "x.exe")).toThrow();
    expect(() => assertSafeAttachment(Buffer.alloc(0), undefined, "empty.txt")).toThrow();
  });

  it("rejects invalid bytes that appear inside the sampled region of a long file", () => {
    const contents = Buffer.concat([Buffer.from("a".repeat(100)), Buffer.from([0xc3, 0x28]), Buffer.from("a".repeat(6000))]);
    expect(detectMagicMime(contents)).toBeNull();
  });
});
