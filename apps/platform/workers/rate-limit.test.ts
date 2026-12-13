import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  check_rate_limit,
  type IRateLimiter,
  type IRateLimitEnv,
  limiter_name,
  RULES,
  rules_for,
} from "./rate-limit";
import { RateLimitWindow, take_from_window } from "./rate-limit-window";

const IP = "203.0.113.7";

const req = (
  method: string,
  path: string,
  headers: Record<string, string> = {}
) =>
  new Request(`https://x.test${path}`, {
    method,
    headers: { "cf-connecting-ip": IP, ...headers },
  });

// a limiter that records its keys and refuses once `allow` is spent
const limiter = (allow = Number.POSITIVE_INFINITY) => {
  const keys: string[] = [];
  const l: IRateLimiter = {
    limit: async ({ key }) => {
      keys.push(key);
      return { success: keys.length <= allow };
    },
  };
  return { l, keys };
};

const ids_for = (method: string, path: string) =>
  rules_for(method, path).map((r) => r.id);

beforeEach(() => {
  vi.spyOn(console, "debug").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("route matching", () => {
  test.each([
    ["POST", "/api/donation-intents", [2]],
    ["POST", "/api/file-upload", [3]],
    ["POST", "/login", [5]],
    ["POST", "/login/reset", [6]],
    ["POST", "/signup", [7]],
    ["POST", "/signup/confirm", [8]],
    ["POST", "/", [10]],
    ["POST", "/api/donation-notifications", [11, 12]],
  ])("%s %s is rule(s) %j", (method, path, ids) => {
    expect(ids_for(method, path)).toEqual(ids);
  });

  test("a method rule ignores other methods", () => {
    for (const m of ["GET", "PUT", "DELETE", "HEAD"]) {
      expect(ids_for(m, "/api/donation-intents")).toEqual([]);
      expect(ids_for(m, "/login")).toEqual([]);
      expect(ids_for(m, "/")).toEqual([]);
      expect(ids_for(m, "/api/donation-notifications")).toEqual([]);
    }
  });

  test("the prefix rules take any method and any path below", () => {
    for (const m of ["GET", "POST", "DELETE"]) {
      expect(ids_for(m, "/api/wise")).toEqual([4]);
      expect(ids_for(m, "/api/wise/recipient-accounts")).toEqual([4]);
      expect(ids_for(m, "/api/auth")).toEqual([9]);
      expect(ids_for(m, "/api/auth/sign-in/email")).toEqual([9]);
    }
  });

  test("a path that only looks close matches nothing", () => {
    for (const p of ["/logins", "/login/other", "/signup/confirm/x", "/api"]) {
      expect(ids_for("POST", p)).toEqual([]);
    }
    expect(ids_for("POST", "/donate")).toEqual([]);
  });

  test("a trailing slash is the same path", () => {
    expect(ids_for("POST", "/login/")).toEqual([5]);
  });

  // the router's single-fetch urls: `.data` after the page, `_.data` after a
  // trailing slash, so the root is `/_.data`
  test.each([
    ["/login.data", [5]],
    ["/login/_.data", [5]],
    ["/login/reset.data", [6]],
    ["/signup.data", [7]],
    ["/signup/confirm.data", [8]],
    ["/_.data", [10]],
  ])(
    "a data request for %s counts against its page's rule(s) %j",
    (path, ids) => {
      expect(ids_for("POST", path)).toEqual(ids);
    }
  );

  test("a data request keeps its page's method rule", () => {
    for (const p of ["/login.data", "/_.data", "/signup/confirm.data"]) {
      expect(ids_for("GET", p)).toEqual([]);
    }
  });

  test("a data request under a prefix rule matches as the page does, for any method", () => {
    for (const m of ["GET", "POST"]) {
      expect(ids_for(m, "/api/auth/session.data")).toEqual([9]);
      expect(ids_for(m, "/api/wise/recipients.data")).toEqual([4]);
    }
    expect(ids_for("GET", "/api/auth.data")).toEqual([9]);
  });

  test("a lookalike of a data url matches nothing", () => {
    for (const p of [
      "/login.database",
      "/loginx.data",
      "/login.data/x",
      "/login.data.data",
      "/login.data/",
    ]) {
      expect(ids_for("POST", p), p).toEqual([]);
    }
  });

  test("the table runs rule 11 before rule 12", () => {
    const ids = RULES.map((r) => r.id);
    expect(ids.indexOf(11)).toBeLessThan(ids.indexOf(12));
  });
});

describe("check_rate_limit", () => {
  test("a request no rule matches reads no header and touches no limiter", async () => {
    const { l, keys } = limiter();
    const env = { RATE_LIMIT_10_60: l, RATE_LIMIT_5_60: l } as IRateLimitEnv;
    expect(await check_rate_limit(req("GET", "/donate"), env, {})).toBeNull();
    expect(keys).toEqual([]);
  });

  test("keys a rule's count by rule and ip", async () => {
    const { l, keys } = limiter();
    const env = { [limiter_name({ limit: 5, period: 60 })]: l };
    expect(await check_rate_limit(req("POST", "/signup"), env, {})).toBeNull();
    expect(keys).toEqual([`7:${IP}`]);
  });

  test("over the limit answers 429 with retry-after and a plain body", async () => {
    const { l } = limiter(0);
    const res = await check_rate_limit(
      req("POST", "/login/reset"),
      { RATE_LIMIT_3_60: l },
      {}
    );
    expect(res?.status).toBe(429);
    expect(res?.headers.get("retry-after")).toBe("60");
    expect(res?.headers.get("content-type")).toContain("text/plain");
    expect(await res?.text()).toMatch(/too many requests/i);
  });

  test("no binding, no limit", async () => {
    for (const [m, p] of [
      ["POST", "/login"],
      ["POST", "/api/donation-notifications"],
      ["GET", "/api/auth/session"],
    ] as const) {
      expect(await check_rate_limit(req(m, p), {}, {})).toBeNull();
    }
  });

  test("no usable ip skips the per-ip rules and logs once at debug", async () => {
    const { l, keys } = limiter(0);
    const request = new Request("https://x.test/login", { method: "POST" });
    expect(
      await check_rate_limit(request, { RATE_LIMIT_10_60: l }, {})
    ).toBeNull();
    expect(keys).toEqual([]);
    expect(console.debug).toHaveBeenCalledTimes(1);
  });

  test("a client-side form post to a data url spends its page's bucket and is refused over it", async () => {
    const { l, keys } = limiter(0);
    const res = await check_rate_limit(
      req("POST", "/login.data?_routes=routes%2F_app.login"),
      { RATE_LIMIT_10_60: l },
      {}
    );
    expect(keys).toEqual([`5:${IP}`]);
    expect(res?.status).toBe(429);
  });

  test("a binding that throws lets the request through", async () => {
    const l: IRateLimiter = {
      limit: async () => {
        throw new Error("down");
      },
    };
    const res = await check_rate_limit(
      req("POST", "/login"),
      { RATE_LIMIT_10_60: l },
      {}
    );
    expect(res).toBeNull();
    expect(console.warn).toHaveBeenCalledWith({
      event: "rate_limit_error",
      rule: 5,
      error: "down",
    });
  });
});

describe("rule 1: the bypass header skips rule 9 only", () => {
  const blocked = () => ({ RATE_LIMIT_20_60: limiter(0).l });

  test("a matching header skips /api/auth", async () => {
    const env = { ...blocked(), DASH_BYPASS_KEY: "s3cret" };
    const request = req("POST", "/api/auth/sign-in", {
      "x-dash-bypass": "s3cret",
    });
    expect(await check_rate_limit(request, env, {})).toBeNull();
  });

  test("a wrong, empty or absent header does not", async () => {
    const env = { ...blocked(), DASH_BYPASS_KEY: "s3cret" };
    const cases: Record<string, string>[] = [
      { "x-dash-bypass": "nope" },
      { "x-dash-bypass": "" },
      {},
    ];
    for (const headers of cases) {
      const res = await check_rate_limit(
        req("GET", "/api/auth/x", headers),
        env,
        {}
      );
      expect(res?.status).toBe(429);
    }
  });

  test("with the secret unset nothing is bypassed, whatever the header says", async () => {
    for (const key of [undefined, ""]) {
      const env = { ...blocked(), DASH_BYPASS_KEY: key };
      const request = req("GET", "/api/auth/x", {
        "x-dash-bypass": key ?? "undefined",
      });
      expect((await check_rate_limit(request, env, {}))?.status).toBe(429);
    }
  });

  test("the header does not skip any other rule", async () => {
    const env = { RATE_LIMIT_10_60: limiter(0).l, DASH_BYPASS_KEY: "s3cret" };
    const request = req("POST", "/api/wise/x", { "x-dash-bypass": "s3cret" });
    expect((await check_rate_limit(request, env, {}))?.status).toBe(429);
  });
});

describe("donation notifications: shared bucket, then per ip", () => {
  const stub = (ok: boolean, retry_after = 120) => {
    const hit = vi.fn(async () => ({ ok, retry_after }));
    const getByName = vi.fn(() => ({ hit }));
    return {
      hit,
      getByName,
      ctx: { exports: { RateLimitWindow: { getByName } } },
    };
  };

  test("asks one named instance for 20 in 300 seconds", async () => {
    const s = stub(true);
    const { l } = limiter();
    await check_rate_limit(
      req("POST", "/api/donation-notifications"),
      { RATE_LIMIT_5_60: l },
      s.ctx
    );
    expect(s.getByName).toHaveBeenCalledTimes(1);
    expect(s.getByName).toHaveBeenCalledWith("donation-notifications");
    expect(s.hit).toHaveBeenCalledWith(20, 300);
  });

  const failing_ctx = () => {
    const hit = vi.fn(async () => {
      throw new Error("do down");
    });
    return {
      ctx: { exports: { RateLimitWindow: { getByName: () => ({ hit }) } } },
    };
  };

  test("a shared bucket that fails lets the request through and logs the rule", async () => {
    const { l, keys } = limiter();
    const res = await check_rate_limit(
      req("POST", "/api/donation-notifications"),
      { RATE_LIMIT_5_60: l },
      failing_ctx().ctx
    );
    expect(res).toBeNull();
    expect(keys).toEqual([`12:${IP}`]);
    expect(console.warn).toHaveBeenCalledWith({
      event: "rate_limit_error",
      rule: 11,
      error: "do down",
    });
  });

  test("a shared bucket that fails does not skip the per-ip rule after it", async () => {
    const { l, keys } = limiter(0);
    const res = await check_rate_limit(
      req("POST", "/api/donation-notifications"),
      { RATE_LIMIT_5_60: l },
      failing_ctx().ctx
    );
    expect(res?.status).toBe(429);
    expect(res?.headers.get("retry-after")).toBe("60");
    expect(keys).toEqual([`12:${IP}`]);
  });

  test("a full shared bucket answers 429 with its own retry-after and spends no per-ip quota", async () => {
    const s = stub(false, 187);
    const { l, keys } = limiter();
    const res = await check_rate_limit(
      req("POST", "/api/donation-notifications"),
      { RATE_LIMIT_5_60: l },
      s.ctx
    );
    expect(res?.status).toBe(429);
    expect(res?.headers.get("retry-after")).toBe("187");
    expect(keys).toEqual([]);
  });

  test("an open shared bucket still stops an ip over 5 a minute", async () => {
    const s = stub(true);
    const { l, keys } = limiter(0);
    const res = await check_rate_limit(
      req("POST", "/api/donation-notifications"),
      { RATE_LIMIT_5_60: l },
      s.ctx
    );
    expect(res?.status).toBe(429);
    expect(keys).toEqual([`12:${IP}`]);
  });

  test("the shared bucket needs no ip", async () => {
    const s = stub(false);
    const request = new Request("https://x.test/api/donation-notifications", {
      method: "POST",
    });
    expect((await check_rate_limit(request, {}, s.ctx))?.status).toBe(429);
  });
});

describe("the shared window", () => {
  const W = 300_000;

  test("counts up to the limit, then refuses until the window closes", () => {
    let state: Parameters<typeof take_from_window>[0];
    for (let i = 1; i <= 20; i++) {
      const r = take_from_window(state, 1_000 + i, 20, W);
      expect(r.verdict.ok, `hit ${i}`).toBe(true);
      state = r.state;
    }
    const over = take_from_window(state, 100_000, 20, W);
    expect(over.verdict.ok).toBe(false);
    // the window opened at 1_001 and closes at 301_001: 201.001 s away, so 202
    expect(over.verdict.retry_after).toBe(202);
  });

  test("a refusal one millisecond before the window closes says to retry in 1 second", () => {
    const first = take_from_window(undefined, 0, 1, W);
    const late = take_from_window(first.state, W - 1, 1, W);
    expect(late.verdict).toEqual({ ok: false, retry_after: 1 });
  });

  test("the window is fixed: it opens on the first hit and a later hit does not extend it", () => {
    const first = take_from_window(undefined, 0, 1, W);
    const second = take_from_window(first.state, 200_000, 1, W);
    expect(second.verdict.ok).toBe(false);
    expect(second.state.start).toBe(0);
    const after = take_from_window(second.state, W, 1, W);
    expect(after.verdict.ok).toBe(true);
    expect(after.state).toEqual({ start: W, count: 1 });
  });

  test("the object keeps its state in storage between hits", async () => {
    const data = new Map<string, unknown>();
    const storage = {
      get: async (k: string) => data.get(k),
      put: async (k: string, v: unknown) => void data.set(k, v),
    };
    const obj = new RateLimitWindow({ storage } as never, {});
    const verdicts = [];
    for (let i = 0; i < 3; i++) verdicts.push((await obj.hit(2, 300)).ok);
    expect(verdicts).toEqual([true, true, false]);
  });
});
