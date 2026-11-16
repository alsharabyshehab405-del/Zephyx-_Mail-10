import net from "node:net";
import type { ScanResult } from "./external-adapters.js";

/**
 * Minimal clamd INSTREAM client (kept dependency-free so it can be tested against a real TCP server).
 *
 * Bug fixed here: the command was written as the 11 printable characters `zINSTREAM\0` (a backslash and a zero) instead of
 * `zINSTREAM` followed by a NUL byte, so clamd never received a valid command. The reply is also matched on the word OK
 * instead of the substring "ok" (which also occurs inside words such as "Broken").
 */
export class ClamAvInstreamScanner {
  constructor(private readonly host: string, private readonly port: number, private readonly timeoutMs = 15_000) {}

  scan(input: Buffer, signal?: AbortSignal): Promise<ScanResult> {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ host: this.host, port: this.port });
      let output = "";
      let settled = false;
      const finish = (error?: Error, result?: ScanResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        socket.destroy();
        if (error) reject(error);
        else resolve(result ?? { clean: false, reason: "clamav_empty_response" });
      };
      const timer = setTimeout(() => finish(new Error("ClamAV scan timed out")), this.timeoutMs);
      const onAbort = () => finish(new Error("ClamAV scan aborted"));
      signal?.addEventListener("abort", onAbort, { once: true });
      socket.on("connect", () => {
        const header = Buffer.alloc(4);
        header.writeUInt32BE(input.length, 0);
        socket.write(Buffer.from("zINSTREAM\0", "latin1"));
        socket.write(header);
        socket.write(input);
        socket.write(Buffer.alloc(4));
      });
      socket.on("data", (chunk: Buffer) => {
        output += chunk.toString("utf8");
      });
      socket.on("end", () => {
        const reply = output.replace(/\0/g, "").trim();
        if (/FOUND/i.test(reply)) finish(undefined, { clean: false, reason: reply.slice(0, 240) });
        else if (/\bOK\b/i.test(reply) && !/ERROR/i.test(reply)) finish(undefined, { clean: true });
        else finish(new Error("ClamAV returned an invalid response"));
      });
      socket.on("error", (error: Error) => finish(error));
    });
  }
}
