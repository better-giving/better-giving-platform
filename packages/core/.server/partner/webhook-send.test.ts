import { createHmac } from "node:crypto";
import { describe, expect, test, vi } from "vitest";
import {
  check_url,
  fetch_transport,
  https_transport,
  is_delivered,
  is_public_address,
  post_signed,
  post_via_ingress,
  reason_of,
  sign,
  type Transport,
  valid_host,
} from "./webhook-send";

describe("sign", () => {
  test("signs id.timestamp.body with the key bytes after whsec_, one signature per secret", () => {
    const key = Buffer.from("k".repeat(32)).toString("base64");
    const mac = createHmac("sha256", Buffer.from(key, "base64"))
      .update("evt_1.1700000000.{}")
      .digest("base64");

    expect(sign([`whsec_${key}`], "evt_1", 1700000000, "{}")).toBe(`v1,${mac}`);

    const two = sign(
      [`whsec_${key}`, "whsec_b3RoZXI="],
      "evt_1",
      1700000000,
      "{}"
    );
    expect(two.split(" ")).toHaveLength(2);
    // the second secret's own HMAC, computed here and not by `sign`
    const mac2 = createHmac("sha256", Buffer.from("b3RoZXI=", "base64"))
      .update("evt_1.1700000000.{}")
      .digest("base64");
    expect(two).toBe(`v1,${mac} v1,${mac2}`);
  });
});

describe("valid_host", () => {
  test("a host is a public lowercase name", () => {
    for (const ok of [
      "example.org",
      "giving.example.co.uk",
      "a-b.example.org",
      // an internationalised top-level domain is a public name
      "example.xn--p1ai",
      "xn--80ak6aa92e.xn--p1ai",
    ]) {
      expect(valid_host(ok)).toBe(true);
    }
    for (const bad of [
      "localhost",
      "127.0.0.1",
      "10.0.0.1",
      "[::1]",
      "example.org:8443",
      "Example.org",
      "evil.example.org/path",
      "user@example.org",
      "db.internal",
      "printer.local",
      "nodots",
      "example.xn--",
      "example.xn--a-",
      "",
    ]) {
      expect(valid_host(bad)).toBe(false);
    }
  });
});

describe("is_delivered", () => {
  test("any 2xx answer is a delivery, nothing else", () => {
    for (const ok of [200, 201, 202, 204, 206, 299]) {
      expect(is_delivered(ok), String(ok)).toBe(true);
    }
    for (const no of [
      null,
      100,
      199,
      300,
      301,
      302,
      400,
      404,
      409,
      410,
      429,
      500,
      503,
    ]) {
      expect(is_delivered(no), String(no)).toBe(false);
    }
  });
});

describe("check_url", () => {
  test("takes an https url on a public hostname, and normalizes it", () => {
    expect(check_url("https://Hooks.Example.org/in?x=1#frag")).toEqual({
      ok: true,
      url: "https://hooks.example.org/in?x=1",
    });
    expect(check_url("https://hooks.example.org:443/in")).toMatchObject({
      ok: true,
    });
  });

  test.each([
    ["http://hooks.example.org/in", "https"],
    ["https://127.0.0.1/in", "hostname"],
    ["https://[::1]/in", "hostname"],
    ["https://localhost/in", "hostname"],
    ["https://db.internal/in", "hostname"],
    ["https://user:pw@hooks.example.org/in", "username"],
    ["https://hooks.example.org:8443/in", "port"],
    ["not a url", "not valid"],
    [`https://hooks.example.org/${"a".repeat(2100)}`, "too long"],
  ])("refuses %s", (url, why) => {
    const r = check_url(url);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain(why);
  });
});

describe("is_public_address", () => {
  test.each([
    "8.8.8.8",
    "93.184.216.34",
    "2606:4700:4700::1111",
    "::ffff:8.8.8.8",
    // the neighbours of the reserved ranges stay reachable
    "192.88.98.1",
    "192.88.100.1",
    "100.63.255.255",
    "100.128.0.1",
    "198.17.255.255",
    "198.20.0.1",
    "223.255.255.255",
    "64:ff9b::808:808",
    "2001:200::1",
  ])("%s is public", (ip) => {
    expect(is_public_address(ip)).toBe(true);
  });

  test.each([
    "0.0.0.0",
    "10.1.2.3",
    "100.64.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "198.18.0.1",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "fe80::1",
    "fc00::1",
    "fd12:3456::1",
    "ff02::1",
    "2001:db8::1",
    // the rare reserved ranges: this-network, carrier-grade NAT, protocol
    // assignments, 6to4 relay, benchmarking, documentation, reserved
    "0.1.2.3",
    "100.100.100.100",
    "192.0.0.8",
    "192.88.99.1",
    "198.19.255.255",
    "203.0.113.200",
    "240.0.0.1",
    "255.255.255.254",
    // v6: mapped and NAT64 of a private v4, local-use NAT64, discard, Teredo
    "::ffff:192.168.0.1",
    "::ffff:c0a8:1",
    "64:ff9b::7f00:1",
    "64:ff9b::a9fe:a9fe",
    "64:ff9b:1::1",
    "100::1",
    "2001::1",
    "2001:1ff::1",
    "::ffff:127.0.0.1",
    "::ffff:10.0.0.1",
    "64:ff9b::a00:1",
    "2002:7f00:1::",
    "not an ip",
  ])("%s is refused", (ip) => {
    expect(is_public_address(ip)).toBe(false);
  });
});

describe("reason_of", () => {
  test("names what a thrown error means for the partner", () => {
    const code = (c: string) => Object.assign(new Error(c), { code: c });
    expect(reason_of(code("BG_REFUSED_ADDRESS"))).toBe("refused_url");
    expect(reason_of(code("CERT_HAS_EXPIRED"))).toBe("invalid_certificate");
    expect(reason_of(code("ERR_TLS_CERT_ALTNAME_INVALID"))).toBe(
      "invalid_certificate"
    );
    expect(reason_of(code("DEPTH_ZERO_SELF_SIGNED_CERT"))).toBe(
      "invalid_certificate"
    );
    expect(reason_of(code("ETIMEDOUT"))).toBe("timeout");
    expect(reason_of(new DOMException("t", "TimeoutError"))).toBe("timeout");
    expect(reason_of(code("UNABLE_TO_VERIFY_LEAF_SIGNATURE"))).toBe(
      "invalid_certificate"
    );
    expect(reason_of(code("ECONNABORTED"))).toBe("timeout");
    expect(reason_of(code("UND_ERR_CONNECT_TIMEOUT"))).toBe("timeout");
    expect(reason_of(new Error("x"))).toBe("unreachable");
    expect(reason_of(code("ECONNREFUSED"))).toBe("unreachable");
    expect(reason_of(code("ENOTFOUND"))).toBe("unreachable");
    // workerd's fetch throws a plain Error, with no code, on a bad certificate
    expect(
      reason_of(
        new Error("TLS handshake failed: invalid peer certificate: Expired")
      )
    ).toBe("invalid_certificate");
    expect(
      reason_of(new Error("invalid peer certificate: UnknownIssuer"))
    ).toBe("invalid_certificate");
  });
});

describe("post_signed", () => {
  const key = Buffer.from("k".repeat(32)).toString("base64");
  const answer = (status: number, excerpt = ""): Transport =>
    vi.fn(async () => ({ status, reason: null, excerpt }));

  test("posts the body signed under every secret, with the headers a receiver verifies", async () => {
    const transport = answer(204);
    const res = await post_signed(
      "https://hooks.example.org/in",
      "evt_1",
      '{"a":1}',
      [`whsec_${key}`, "whsec_b3RoZXI="],
      { transport, now: () => 1_700_000_000_000 }
    );
    expect(res).toMatchObject({ status: 204, reason: null });
    const req = (transport as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(req.url).toBe("https://hooks.example.org/in");
    expect(req.body).toBe('{"a":1}');
    expect(req.headers["webhook-id"]).toBe("evt_1");
    expect(req.headers["webhook-timestamp"]).toBe("1700000000");
    expect(req.headers["webhook-signature"]).toBe(
      sign([`whsec_${key}`, "whsec_b3RoZXI="], "evt_1", 1700000000, '{"a":1}')
    );
    expect(req.headers["webhook-signature"].split(" ")).toHaveLength(2);
  });

  test("a redirect is a refusal with its status, never followed", async () => {
    const res = await post_signed(
      "https://hooks.example.org/in",
      "e",
      "{}",
      [`whsec_${key}`],
      { transport: answer(302) }
    );
    expect(res).toMatchObject({ status: 302, reason: "redirect" });
  });

  test("an answer other than 204 keeps its status and excerpt, with no reason", async () => {
    const res = await post_signed(
      "https://hooks.example.org/in",
      "e",
      "{}",
      [`whsec_${key}`],
      { transport: answer(500, "boom") }
    );
    expect(res).toEqual({ status: 500, reason: null, excerpt: "boom" });
  });

  test("a url that fails the check is refused before anything is sent", async () => {
    const transport = answer(204);
    const res = await post_signed(
      "http://hooks.example.org/in",
      "e",
      "{}",
      [`whsec_${key}`],
      { transport }
    );
    expect(res).toEqual({ status: null, reason: "refused_url", excerpt: "" });
    expect(transport).not.toHaveBeenCalled();
  });

  test("a timeout, an unreachable host and a bad certificate come back as reasons", async () => {
    const fail = (err: unknown): Transport =>
      vi.fn(async () => {
        throw err;
      });
    const run = (transport: Transport) =>
      post_signed("https://hooks.example.org/in", "e", "{}", [`whsec_${key}`], {
        transport,
      });
    expect(
      (await run(fail(new DOMException("t", "TimeoutError")))).reason
    ).toBe("timeout");
    expect(
      (await run(fail(Object.assign(new Error("x"), { code: "ENOTFOUND" }))))
        .reason
    ).toBe("unreachable");
    expect(
      (
        await run(
          fail(Object.assign(new Error("x"), { code: "CERT_HAS_EXPIRED" }))
        )
      ).reason
    ).toBe("invalid_certificate");
  });
});

describe("https_transport", () => {
  type Cb = (err: Error | null, found?: unknown) => void;
  const lookup_of = (address: string, family = 4) =>
    ((_host: string, _o: unknown, cb: Cb) =>
      cb(null, [{ address, family }])) as never;

  test("a host that resolves to a private address is refused before any connection", async () => {
    for (const address of ["10.0.0.5", "127.0.0.1", "169.254.169.254"]) {
      const res = await post_signed(
        "https://hooks.example.org/in",
        "e",
        "{}",
        ["whsec_b3RoZXI="],
        { transport: https_transport({ lookup: lookup_of(address) }) }
      );
      expect(res).toEqual({ status: null, reason: "refused_url", excerpt: "" });
    }
  });

  test("one private address among public ones refuses the host", async () => {
    const lookup = ((_h: string, _o: unknown, cb: Cb) =>
      cb(null, [
        { address: "8.8.8.8", family: 4 },
        { address: "::1", family: 6 },
      ])) as never;
    const res = await post_signed(
      "https://hooks.example.org/in",
      "e",
      "{}",
      ["whsec_b3RoZXI="],
      { transport: https_transport({ lookup }) }
    );
    expect(res.reason).toBe("refused_url");
  });

  test("a lookup that never answers ends in a timeout, not a hang", async () => {
    const lookup = (() => {}) as never;
    const res = await post_signed(
      "https://hooks.example.org/in",
      "e",
      "{}",
      ["whsec_b3RoZXI="],
      { transport: https_transport({ lookup, timeout_ms: 30 }) }
    );
    expect(res.reason).toBe("timeout");
  });

  test("a lookup error with a timeout code is a timeout, so the lookup given is the one used", async () => {
    // a code real DNS never gives, so the injected lookup is what answered
    const lookup = ((_h: string, _o: unknown, cb: Cb) =>
      cb(Object.assign(new Error("nx"), { code: "ETIMEDOUT" }))) as never;
    const res = await post_signed(
      "https://hooks.example.org/in",
      "e",
      "{}",
      ["whsec_b3RoZXI="],
      { transport: https_transport({ lookup }) }
    );
    expect(res.reason).toBe("timeout");
  });

  test("a host that does not resolve is unreachable", async () => {
    const lookup = ((_h: string, _o: unknown, cb: Cb) =>
      cb(Object.assign(new Error("nx"), { code: "ENOTFOUND" }))) as never;
    const res = await post_signed(
      "https://hooks.example.org/in",
      "e",
      "{}",
      ["whsec_b3RoZXI="],
      { transport: https_transport({ lookup }) }
    );
    expect(res.reason).toBe("unreachable");
  });
});

describe("fetch_transport", () => {
  type Cb = (err: Error | null, found: string[]) => void;
  const nodata = (host: string) =>
    Object.assign(new Error(`no records for ${host}`), { code: "ENODATA" });
  /** node:dns's resolve4/resolve6 over a table; a family a host lacks is ENODATA */
  const dns_of = (table: Record<string, { v4?: string[]; v6?: string[] }>) => {
    const family = (k: "v4" | "v6") => (host: string, cb: Cb) => {
      const found = table[host]?.[k];
      if (found?.length) cb(null, found);
      else cb(nodata(host), []);
    };
    return { resolve4: family("v4"), resolve6: family("v6") };
  };
  // what workerd resolved for the probe's hosts
  const dns = dns_of({
    "expired.badssl.com": { v4: ["104.154.89.105"] },
    "self-signed.badssl.com": { v4: ["104.154.89.105"] },
    "wrong.host.badssl.com": { v4: ["104.154.89.105"] },
    "httpbin.org": { v4: ["44.195.71.17"] },
    "example.com": {
      v4: ["23.192.228.80"],
      v6: ["2600:1406:3a00:21::173e:2e65"],
    },
    "localtest.me": { v4: ["127.0.0.1"], v6: ["::1"] },
    "169.254.169.254.nip.io": { v4: ["169.254.169.254"] },
    "10.0.0.1.nip.io": { v4: ["10.0.0.1"] },
  });
  const send = (url: string, f: typeof fetch, opts = {}) =>
    post_signed(url, "e", "{}", ["whsec_b3RoZXI="], {
      transport: fetch_transport({ dns, fetch: f, ...opts }),
    });
  const answering = (res: () => Response) =>
    vi.fn<typeof fetch>(async () => res());
  const throwing = (err: unknown) =>
    vi.fn<typeof fetch>(async () => {
      throw err;
    });

  test("a bad certificate, as workerd's fetch throws it, is invalid_certificate", async () => {
    for (const [host, why] of [
      ["expired.badssl.com", "Expired"],
      ["self-signed.badssl.com", "UnknownIssuer"],
      ["wrong.host.badssl.com", "NotValidForName"],
    ]) {
      const f = throwing(
        new Error(`TLS handshake failed: invalid peer certificate: ${why}`)
      );
      expect(await send(`https://${host}/`, f)).toEqual({
        status: null,
        reason: "invalid_certificate",
        excerpt: "",
      });
    }
  });

  test("a redirect comes back with its status and is never followed", async () => {
    const f = answering(
      () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://example.com" },
        })
    );
    const res = await send(
      "https://httpbin.org/redirect-to?url=https://example.com",
      f
    );
    expect(res).toMatchObject({ status: 302, reason: "redirect" });
    expect(f).toHaveBeenCalledTimes(1);
    expect(f.mock.calls[0][1]).toMatchObject({
      method: "POST",
      redirect: "manual",
      body: "{}",
    });
    expect(f.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
  });

  test("an answer other than 2xx keeps its status and excerpt, with no reason", async () => {
    // httpbin's delay/15 answers 400 through workerd; example.com refuses a POST
    expect(
      await send(
        "https://httpbin.org/delay/15",
        answering(() => new Response("bad", { status: 400 }))
      )
    ).toEqual({ status: 400, reason: null, excerpt: "bad" });
    expect(
      await send(
        "https://example.com/",
        answering(() => new Response(null, { status: 405 }))
      )
    ).toEqual({ status: 405, reason: null, excerpt: "" });
  });

  test("a host that resolves to a private address is refused before any fetch", async () => {
    for (const host of [
      "localtest.me",
      "169.254.169.254.nip.io",
      "10.0.0.1.nip.io",
    ]) {
      const f = answering(() => new Response(null, { status: 204 }));
      expect(await send(`https://${host}/`, f)).toEqual({
        status: null,
        reason: "refused_url",
        excerpt: "",
      });
      expect(f).not.toHaveBeenCalled();
    }
  });

  test("a private address in either family refuses the host", async () => {
    const f = answering(() => new Response(null, { status: 204 }));
    const res = await post_signed(
      "https://hooks.example.org/in",
      "e",
      "{}",
      ["whsec_b3RoZXI="],
      {
        transport: fetch_transport({
          dns: dns_of({
            "hooks.example.org": { v4: ["8.8.8.8"], v6: ["fd00::1"] },
          }),
          fetch: f,
        }),
      }
    );
    expect(res.reason).toBe("refused_url");
    expect(f).not.toHaveBeenCalled();
  });

  test("a host with no address in either family is unreachable", async () => {
    const f = answering(() => new Response(null, { status: 204 }));
    expect((await send("https://nowhere.example.org/", f)).reason).toBe(
      "unreachable"
    );
    expect(f).not.toHaveBeenCalled();
  });

  test("a fetch past the timeout is a timeout", async () => {
    const f = throwing(
      new DOMException("The operation timed out.", "TimeoutError")
    );
    expect((await send("https://example.com/", f)).reason).toBe("timeout");
  });

  test("a lookup that never answers ends in a timeout, not a hang", async () => {
    const f = answering(() => new Response(null, { status: 204 }));
    const silent = { resolve4: () => {}, resolve6: () => {} };
    const res = await post_signed(
      "https://hooks.example.org/in",
      "e",
      "{}",
      ["whsec_b3RoZXI="],
      { transport: fetch_transport({ dns: silent, fetch: f, timeout_ms: 30 }) }
    );
    expect(res.reason).toBe("timeout");
    expect(f).not.toHaveBeenCalled();
  });

  test("reads at most 2 KB of an answer and cancels the rest", async () => {
    let pulled = 0;
    const cancel = vi.fn();
    const endless = new ReadableStream<Uint8Array>({
      pull(c) {
        pulled += 1;
        c.enqueue(new TextEncoder().encode("x".repeat(1024)));
      },
      cancel,
    });
    const res = await send(
      "https://example.com/",
      answering(() => new Response(endless, { status: 500 }))
    );
    expect(res).toEqual({
      status: 500,
      reason: null,
      excerpt: "x".repeat(500),
    });
    expect(cancel).toHaveBeenCalled();
    // two 1 KB chunks reach the cap; the stream's own read-ahead may add one
    expect(pulled).toBeLessThanOrEqual(3);
  });

  test("Cloudflare's own refusal of the target is a reason, not the partner's answer", async () => {
    const edge = (status: number, type: string) =>
      answering(
        () =>
          new Response(`error code: ${type}`, {
            status,
            headers: { "cf-error-type": type },
          })
      );
    for (const [status, type] of [
      [403, "1000"],
      [403, "1002"],
      [403, "1003"],
      [530, "1016"],
    ] as const) {
      expect(
        await send("https://example.com/", edge(status, type)),
        type
      ).toEqual({ status: null, reason: "refused_url", excerpt: "" });
    }
    expect(await send("https://example.com/", edge(526, "526"))).toEqual({
      status: null,
      reason: "invalid_certificate",
      excerpt: "",
    });
    // any other edge error, and the same status from the partner, stay answers
    expect(await send("https://example.com/", edge(522, "522"))).toEqual({
      status: 522,
      reason: null,
      excerpt: "error code: 522",
    });
    expect(
      await send(
        "https://example.com/",
        answering(() => new Response("no", { status: 403 }))
      )
    ).toEqual({ status: 403, reason: null, excerpt: "no" });
  });
});

describe("post_via_ingress", () => {
  test("posts to https://<label>.<site_domain>/api/sponsor/events with webhook-id and webhook-timestamp and no signature", async () => {
    const binding = {
      fetch: vi.fn(async () => new Response(null, { status: 204 })),
    };
    const res = await post_via_ingress("hope-water", "evt_1", '{"ok":true}', {
      binding,
      now: () => 1_700_000_000_000,
    });

    expect(res).toEqual({ status: 204, reason: null, excerpt: "" });
    expect(binding.fetch).toHaveBeenCalledOnce();
    const [url, init] = binding.fetch.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://hope-water.better.giving/api/sponsor/events");
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("manual");
    const headers = init.headers as Record<string, string>;
    expect(headers["content-type"]).toBe("application/json");
    expect(headers["webhook-id"]).toBe("evt_1");
    expect(headers["webhook-timestamp"]).toBe("1700000000");
    expect(headers["webhook-signature"]).toBeUndefined();
    expect(init.body).toBe('{"ok":true}');
  });

  test("marks a 3xx redirect as reason redirect and maps timeouts cleanly", async () => {
    const redirected = await post_via_ingress("hope-water", "evt_2", "{}", {
      binding: {
        fetch: vi.fn(async () => new Response(null, { status: 302 })),
      },
    });
    expect(redirected).toMatchObject({ status: 302, reason: "redirect" });

    const timed_out = await post_via_ingress("hope-water", "evt_3", "{}", {
      binding: {
        fetch: vi.fn(async () => {
          throw new DOMException("aborted", "TimeoutError");
        }),
      },
    });
    expect(timed_out).toEqual({ status: null, reason: "timeout", excerpt: "" });
  });
});
