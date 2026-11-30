import { createHmac } from "node:crypto";
import { lookup as dns_lookup } from "node:dns";
import { request } from "node:https";
import { isIP } from "node:net";

export const SEND_TIMEOUT_MS = 10_000;
/** most characters of the answer a test send reports */
export const EXCERPT_MAX = 500;
/** bytes read of an answer: enough for the excerpt, never the whole body */
const READ_MAX = 2048;
const MAX_URL_LENGTH = 2048;

/** a public hostname and nothing else: the host is the partner's data, and it
 * must not name this machine or a private network */
export function valid_host(host: string): boolean {
  if (host !== host.toLowerCase() || host.length > 253) return false;
  if (isIP(host) !== 0 || host.includes(":")) return false;
  if (
    !/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,}|xn--[a-z0-9-]{2,}[a-z0-9])$/.test(
      host
    )
  ) {
    return false;
  }
  return !/(^|\.)(localhost|local|internal|localdomain|lan|home|corp)$/.test(
    host
  );
}

/** a delivery is any 2xx answer (Standard Webhooks); 204 is the one the docs
 * recommend. a redirect, a 4xx, a 5xx and no answer are not */
export const is_delivered = (status: number | null): boolean =>
  status !== null && status >= 200 && status < 300;

/** Standard Webhooks: each secret signs `id.timestamp.body` with HMAC-SHA256
 * over the key bytes after the `whsec_` prefix. more than one secret (a
 * rotation) sends more than one signature, space-separated */
export function sign(
  secrets: string[],
  id: string,
  timestamp_s: number,
  body: string
): string {
  return secrets
    .map((s) => {
      const key = Buffer.from(s.replace(/^whsec_/, ""), "base64");
      const mac = createHmac("sha256", key)
        .update(`${id}.${timestamp_s}.${body}`, "utf8")
        .digest("base64");
      return `v1,${mac}`;
    })
    .join(" ");
}

export type UrlCheck =
  | { ok: true; url: string }
  | { ok: false; message: string };

/** a delivery target: https on the default port, a public hostname, no
 * credentials. the address it resolves to is checked again at send time */
export function check_url(raw: string): UrlCheck {
  if (raw.length > MAX_URL_LENGTH) {
    return { ok: false, message: "The url is too long." };
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, message: "The url is not valid." };
  }
  if (url.protocol !== "https:") {
    return { ok: false, message: "The url must start with https://." };
  }
  if (url.username || url.password) {
    return {
      ok: false,
      message: "The url must not carry a username or password.",
    };
  }
  if (url.port) {
    return { ok: false, message: "The url must use the default https port." };
  }
  if (!valid_host(url.hostname)) {
    return { ok: false, message: "The url must name a public hostname." };
  }
  url.hash = "";
  return { ok: true, url: url.toString() };
}

const v4_parts = (ip: string): number[] => ip.split(".").map(Number);

function private_v4(ip: string): boolean {
  const [a, b, c] = v4_parts(ip);
  return (
    a === 0 ||
    a === 10 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113)
  );
}

/** eight 16-bit groups of an ipv6 address, or null when it isn't one */
function v6_groups(ip: string): number[] | null {
  let text = ip.split("%")[0];
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(text)?.[1];
  if (tail) {
    const [a, b, c, d] = v4_parts(tail);
    text = `${text.slice(0, -tail.length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const rest = halves[1] ? halves[1].split(":") : [];
  const fill = 8 - head.length - rest.length;
  if (halves.length === 2 ? fill < 1 : fill !== 0) return null;
  const all = [
    ...head,
    ...Array(halves.length === 2 ? fill : 0).fill("0"),
    ...rest,
  ];
  const groups = all.map((g) => Number.parseInt(g, 16));
  return groups.length === 8 && groups.every((g) => g >= 0 && g <= 0xffff)
    ? groups
    : null;
}

/** an address that is neither private, loopback, link-local, multicast nor
 * reserved. an ipv6 address that carries an ipv4 one (mapped, NAT64, 6to4) is
 * judged by the ipv4 address inside */
export function is_public_address(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) return !private_v4(ip);
  if (kind !== 6) return false;
  const g = v6_groups(ip);
  if (!g) return false;
  const v4_of = (hi: number, lo: number) =>
    `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) {
    // ::ffff:a.b.c.d, ::a.b.c.d, and :: and ::1 with them
    return !private_v4(v4_of(g[6], g[7]));
  }
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) {
    return !private_v4(v4_of(g[6], g[7]));
  }
  if (g[0] === 0x2002) return !private_v4(v4_of(g[1], g[2]));
  if ((g[0] & 0xfe00) === 0xfc00) return false;
  if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0) return false;
  if ((g[0] & 0xff00) === 0xff00) return false;
  // 64:ff9b:1::/48 (local-use NAT64), 100::/64 (discard), 2001::/23 (protocol
  // assignments, Teredo included) and 2001:db8::/32 (documentation)
  if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1) return false;
  if (g[0] === 0x100 && g.slice(1, 4).every((x) => x === 0)) return false;
  if (g[0] === 0x2001 && g[1] < 0x200) return false;
  if (g[0] === 0x2001 && g[1] === 0xdb8) return false;
  return true;
}

export type SendReason =
  | "redirect"
  | "timeout"
  | "unreachable"
  | "invalid_certificate"
  | "refused_url";

export interface ISendResult {
  /** null when no answer came */
  status: number | null;
  /** why nothing was delivered, when it was the connection or a redirect */
  reason: SendReason | null;
  /** the answer's first characters, at most `EXCERPT_MAX` */
  excerpt: string;
}

export interface ISendRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
}

/** posts once, follows nothing, and answers what it got or throws what went
 * wrong. the default resolves the host itself and refuses a non-public address
 * before it connects */
export type Transport = (req: ISendRequest) => Promise<ISendResult>;

class RefusedAddress extends Error {
  readonly code = "BG_REFUSED_ADDRESS";
}

const CERT_CODES =
  /^(ERR_TLS_CERT_ALTNAME_INVALID|CERT_|DEPTH_ZERO_SELF_SIGNED_CERT|UNABLE_TO_|SELF_SIGNED_CERT_IN_CHAIN|ERR_SSL_|HOSTNAME_MISMATCH)/;

/** what a thrown connection error means for the partner */
export function reason_of(err: unknown): SendReason {
  const e = err as { code?: string; name?: string } | null;
  const code = e?.code ?? "";
  if (code === "BG_REFUSED_ADDRESS") return "refused_url";
  if (CERT_CODES.test(code)) return "invalid_certificate";
  if (
    e?.name === "TimeoutError" ||
    e?.name === "AbortError" ||
    code === "ETIMEDOUT" ||
    code === "ECONNABORTED" ||
    code.startsWith("UND_ERR_") ||
    code === "ABORT_ERR"
  ) {
    return "timeout";
  }
  return "unreachable";
}

const excerpt_of = (bytes: Buffer): string =>
  bytes
    .toString("utf8")
    // biome-ignore lint/suspicious/noControlCharactersInRegex: an answer is untrusted text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .slice(0, EXCERPT_MAX);

type Lookup = typeof dns_lookup;

export interface IHttpsOpts {
  lookup?: Lookup;
  timeout_ms?: number;
}

/** the real transport: `lookup` is the only way the connection finds an
 * address, and it refuses any that is not public, so what was checked is what
 * is connected to */
export function https_transport(opts: IHttpsOpts = {}): Transport {
  const resolve_host = opts.lookup ?? dns_lookup;
  const safe_lookup = (
    host: string,
    options: { all?: boolean },
    cb: (...args: unknown[]) => void
  ) => {
    (resolve_host as unknown as (...a: unknown[]) => void)(
      host,
      { all: true, verbatim: true },
      (err: Error | null, found: { address: string; family: number }[]) => {
        if (err) return cb(err);
        if (
          found.length === 0 ||
          found.some((a) => !is_public_address(a.address))
        ) {
          return cb(
            new RefusedAddress("the host resolves to a non-public address")
          );
        }
        if (options?.all) return cb(null, found);
        cb(null, found[0].address, found[0].family);
      }
    );
  };
  return (req) =>
    new Promise<ISendResult>((resolve, reject) => {
      let settled = false;
      const done = (fn: () => void) => {
        if (settled) return;
        settled = true;
        fn();
      };
      const r = request(
        req.url,
        {
          method: "POST",
          headers: {
            ...req.headers,
            "content-length": String(Buffer.byteLength(req.body)),
          },
          agent: false,
          lookup: safe_lookup as never,
          signal: AbortSignal.timeout(opts.timeout_ms ?? SEND_TIMEOUT_MS),
        },
        (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          const finish = () =>
            done(() =>
              resolve({
                status: res.statusCode ?? null,
                reason: null,
                excerpt: excerpt_of(Buffer.concat(chunks)),
              })
            );
          res.on("data", (c: Buffer) => {
            chunks.push(c);
            size += c.length;
            if (size >= READ_MAX) {
              finish();
              res.destroy();
            }
          });
          res.on("end", finish);
          res.on("close", finish);
          res.on("error", finish);
        }
      );
      r.on("error", (err) => done(() => reject(err)));
      r.end(req.body);
    });
}

export interface IPostOpts {
  transport?: Transport;
  /** the host clock, for `webhook-timestamp` */
  now?: () => number;
}

/** one signed post of `body` to `url`. never throws: a refused url, a
 * redirect (never followed), a timeout, an unreachable host or a bad
 * certificate come back as `reason`, and only a 2xx answer is a delivery */
export async function post_signed(
  url: string,
  id: string,
  body: string,
  secrets: string[],
  opts: IPostOpts = {}
): Promise<ISendResult> {
  if (!check_url(url).ok) {
    return { status: null, reason: "refused_url", excerpt: "" };
  }
  const ts = Math.floor((opts.now?.() ?? Date.now()) / 1000);
  try {
    const res = await (opts.transport ?? https_transport())({
      url,
      body,
      headers: {
        "content-type": "application/json",
        "user-agent": "BetterGiving-Webhooks/1",
        "webhook-id": id,
        "webhook-timestamp": String(ts),
        "webhook-signature": sign(secrets, id, ts, body),
      },
    });
    const redirect =
      res.status !== null && res.status >= 300 && res.status < 400;
    return redirect ? { ...res, reason: "redirect" } : res;
  } catch (err) {
    return { status: null, reason: reason_of(err), excerpt: "" };
  }
}
