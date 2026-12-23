import * as v from "valibot";
import { describe, expect, test } from "vitest";
import { EVENT_TYPES } from "$/partner/event-types";
import {
  CreateBody,
  failure,
  NO_STORE,
  PatchBody,
  read_body,
} from "./webhook-http";

const req = (body: unknown) =>
  new Request("https://bg.test/x", {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

describe("bodies", () => {
  test("a create takes a url and optional unique types of the contract", () => {
    expect(v.is(CreateBody, { url: "https://a.example.org" })).toBe(true);
    expect(
      v.is(CreateBody, {
        url: "https://a.example.org",
        types: [...EVENT_TYPES],
      })
    ).toBe(true);
    for (const bad of [
      {},
      { url: 1 },
      { url: "https://a.example.org", types: [] },
      {
        url: "https://a.example.org",
        types: ["payment.settled", "payment.settled"],
      },
      { url: "https://a.example.org", types: ["test.ping"] },
      { url: "https://a.example.org", npo_id: 2 },
    ]) {
      expect(v.is(CreateBody, bad), JSON.stringify(bad)).toBe(false);
    }
  });

  test("a patch takes something to change, and pause only on its own", () => {
    expect(v.is(PatchBody, { paused: true })).toBe(true);
    expect(v.is(PatchBody, { types: ["payout.settled"], paused: false })).toBe(
      false
    );
    expect(v.is(PatchBody, { url: "https://a.example.org" })).toBe(true);
    expect(v.is(PatchBody, {})).toBe(false);
    expect(
      v.is(PatchBody, { url: "https://a.example.org", paused: true })
    ).toBe(false);
    expect(v.is(PatchBody, { paused: "yes" })).toBe(false);
  });
});

describe("read_body", () => {
  test("answers the parsed body, or a 400 naming each field", async () => {
    const ok = await read_body(
      req({ url: "https://a.example.org" }),
      CreateBody
    );
    expect(ok).toEqual({ ok: true, body: { url: "https://a.example.org" } });

    const bad = await read_body(req({ url: 1, types: ["nope"] }), CreateBody);
    if (bad.ok) throw new Error("should refuse");
    expect(bad.res.status).toBe(400);
    const body = await bad.res.json();
    expect(body.code).toBe("invalid_request");
    expect(body.errors.map((e: { path: string }) => e.path).sort()).toEqual([
      "types.0",
      "url",
    ]);
  });

  test("a body that is not json is a 400, not a throw", async () => {
    const bad = await read_body(req("{nope"), CreateBody);
    if (bad.ok) throw new Error("should refuse");
    expect(await bad.res.json()).toMatchObject({
      detail: "The body is not JSON.",
    });
  });
});

describe("failure", () => {
  const read = async (r: Response) => ({
    status: r.status,
    body: await r.json(),
  });

  test("maps each refusal to its problem", async () => {
    expect(await read(failure({ code: "not_found" }))).toMatchObject({
      status: 404,
      body: { code: "not_found" },
    });
    expect(await read(failure({ code: "retention_expired" }))).toMatchObject({
      status: 410,
      body: { code: "retention_expired" },
    });
    expect(
      await read(
        failure({
          code: "rotation_in_flight",
          until: "2026-12-02T10:15:00.000Z",
        })
      )
    ).toMatchObject({
      status: 409,
      body: {
        code: "rotation_in_flight",
        previous_secret_until: "2026-12-02T10:15:00.000Z",
      },
    });
    expect(await read(failure({ code: "delivery_in_flight" }))).toMatchObject({
      status: 409,
      body: { code: "delivery_in_flight" },
    });
    expect(
      await read(failure({ code: "invalid_state", message: "send a test" }))
    ).toMatchObject({ status: 400, body: { detail: "send a test" } });
    expect(
      await read(failure({ code: "invalid_url", message: "no" }))
    ).toMatchObject({ status: 400, body: { errors: [{ path: "url" }] } });
    expect(await read(failure({ code: "not_subscribed" }))).toMatchObject({
      status: 400,
      body: { errors: [{ path: "event_id" }] },
    });
    expect(await read(failure({ code: "bad_cursor" }))).toMatchObject({
      status: 400,
      body: { errors: [{ path: "cursor" }] },
    });
  });

  test("a full list answers the count and the limit", async () => {
    expect(
      await read(failure({ code: "endpoint_limit", count: 3 }))
    ).toMatchObject({
      status: 422,
      body: { code: "endpoint_limit", count: 3, limit: 3 },
    });
  });

  test("answers are never cached", () => {
    expect(NO_STORE["cache-control"]).toBe("no-store");
    expect(failure({ code: "not_found" }).headers.get("cache-control")).toBe(
      "no-store"
    );
  });
});
