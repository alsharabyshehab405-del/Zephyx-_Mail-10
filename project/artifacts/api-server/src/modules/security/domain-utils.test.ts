import { describe, expect, it } from "vitest";
import { registrableDomain } from "./domain-utils.js";

describe("registrableDomain", () => {
  it("keeps the last two labels for ordinary domains", () => {
    expect(registrableDomain("mail.example.com")).toBe("example.com");
    expect(registrableDomain("example.net")).toBe("example.net");
    expect(registrableDomain("a.b.example.org")).toBe("example.org");
  });

  it("keeps three labels under country-code second-level suffixes", () => {
    expect(registrableDomain("mail.example.co.uk")).toBe("example.co.uk");
    expect(registrableDomain("www.bank.com.au")).toBe("bank.com.au");
    expect(registrableDomain("shop.example.co.jp")).toBe("example.co.jp");
    expect(registrableDomain("portal.example.gov.sa")).toBe("example.gov.sa");
  });

  it("tells two different companies under the same suffix apart (the spoofing check)", () => {
    expect(registrableDomain("bank.co.uk") === registrableDomain("evil.co.uk")).toBe(false);
    expect(registrableDomain("mail.bank.co.uk")).toBe(registrableDomain("bank.co.uk"));
  });

  it("handles short and empty input", () => {
    expect(registrableDomain(null)).toBe(null);
    expect(registrableDomain("localhost")).toBe("localhost");
    expect(registrableDomain("co.uk")).toBe("co.uk");
  });
});
