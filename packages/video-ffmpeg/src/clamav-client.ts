import { connect } from "node:net";

export interface ClamAvScanResult {
  readonly status: "CLEAN" | "SUSPECTED" | "UNAVAILABLE";
  readonly engineVersion: string | null;
  readonly signaturesVersion: string | null;
}
export interface ClamAvClientOptions { readonly host: string; readonly port: number; readonly timeoutMs?: number; }

async function command(options: Required<ClamAvClientOptions>, chunks: readonly Uint8Array[]): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const socket = connect({ host: options.host, port: options.port });
    const response: Buffer[] = []; let size = 0; let settled = false;
    const finish = (callback: () => void): void => { if (settled) return; settled = true; socket.destroy(); callback(); };
    socket.setTimeout(options.timeoutMs, () => finish(() => reject(new Error("ClamAV request timed out."))));
    socket.once("error", error => finish(() => reject(error)));
    socket.on("data", (data: Buffer) => {
      size += data.byteLength;
      if (size > 4_096) return finish(() => reject(new Error("ClamAV response exceeded its bound.")));
      response.push(data); const all = Buffer.concat(response); const end = all.indexOf(0);
      if (end >= 0) finish(() => resolve(all.subarray(0, end).toString("utf8")));
    });
    socket.once("connect", () => { for (const chunk of chunks) socket.write(chunk); });
    socket.once("close", () => { if (!settled) finish(() => reject(new Error("ClamAV closed without a response."))); });
  });
}
function parseVersion(value: string): Readonly<{ engineVersion: string; signaturesVersion: string | null }> {
  const match = /^ClamAV\s+([^/\s]+)(?:\/([^/\s]+))?/u.exec(value.trim());
  if (match?.[1] === undefined) throw new Error("ClamAV returned an ambiguous VERSION response.");
  return Object.freeze({ engineVersion: match[1], signaturesVersion: match[2] ?? null });
}
export class ClamAvClient {
  private readonly options: Required<ClamAvClientOptions>;
  public constructor(options: ClamAvClientOptions) {
    if (options.host.trim() === "" || options.host.length > 253 || !Number.isInteger(options.port) || options.port < 1 || options.port > 65_535) throw new Error("ClamAV client configuration is invalid.");
    this.options = { ...options, timeoutMs: options.timeoutMs ?? 15_000 };
    if (!Number.isInteger(this.options.timeoutMs) || this.options.timeoutMs < 100 || this.options.timeoutMs > 120_000) throw new Error("ClamAV timeout is invalid.");
  }
  public async checkReadiness(): Promise<void> { parseVersion(await command(this.options, [Buffer.from("zVERSION\0", "ascii")])); }
  public async scan(bytes: Uint8Array): Promise<ClamAvScanResult> {
    try {
      const version = parseVersion(await command(this.options, [Buffer.from("zVERSION\0", "ascii")]));
      const chunks: Buffer[] = [Buffer.from("zINSTREAM\0", "ascii")];
      for (let offset = 0; offset < bytes.byteLength; offset += 65_536) {
        const chunk = Buffer.from(bytes.subarray(offset, Math.min(offset + 65_536, bytes.byteLength)));
        const length = Buffer.allocUnsafe(4); length.writeUInt32BE(chunk.byteLength); chunks.push(length, chunk);
      }
      chunks.push(Buffer.alloc(4));
      const response = (await command(this.options, chunks)).trim();
      if (response === "stream: OK") return Object.freeze({ status: "CLEAN", ...version });
      if (/^stream: .+ FOUND$/u.test(response)) return Object.freeze({ status: "SUSPECTED", ...version });
      return Object.freeze({ status: "UNAVAILABLE", ...version });
    } catch { return Object.freeze({ status: "UNAVAILABLE", engineVersion: null, signaturesVersion: null }); }
  }
}
