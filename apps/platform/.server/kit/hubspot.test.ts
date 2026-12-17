import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const env = vi.hoisted(() => ({
  hubspot: {
    access_token: "pat-stale" as string | undefined,
    forms_api: "https://api.hsforms.com" as string | undefined,
    optional: true,
  },
}));
vi.mock("../env", () => env);

const {
  crm,
  HubspotError,
  hubspot_create,
  hubspot_form_submit,
  hubspot_search,
  hubspot_update,
} = await import("./hubspot");

// a HubspotError carries the http status as `code`
const unauthorized = () => new HubspotError("POST", "/x", 401, "expired");

const fetch_mock = vi.fn();
vi.stubGlobal("fetch", fetch_mock);

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

const sent = () => {
  const [url, init] = fetch_mock.mock.calls[0]!;
  return {
    url: url as string,
    init: init as RequestInit,
    body: JSON.parse(init.body as string),
  };
};

beforeEach(() => {
  fetch_mock.mockReset();
});

afterEach(() => {
  env.hubspot.access_token = "pat-stale";
  env.hubspot.forms_api = "https://api.hsforms.com";
  env.hubspot.optional = true;
  vi.restoreAllMocks();
});

describe("hubspot_search", () => {
  test("posts the query to the object's search endpoint and returns the first hit", async () => {
    fetch_mock.mockResolvedValue(json({ results: [{ id: "7" }, { id: "8" }] }));

    await expect(
      hubspot_search("contacts", { query: "a@b.co" })
    ).resolves.toEqual({ id: "7" });

    const { url, init, body } = sent();
    expect(url).toBe("https://api.hubapi.com/crm/v3/objects/contacts/search");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({
      authorization: "Bearer pat-stale",
      "content-type": "application/json",
    });
    expect(body).toEqual({
      query: "a@b.co",
      limit: 1,
      after: "0",
      filterGroups: [],
      sorts: [],
      properties: [],
    });
  });

  test("sends a filter group and resolves undefined on no hit", async () => {
    fetch_mock.mockResolvedValue(json({ results: [] }));
    const filterGroups = [
      {
        filters: [
          {
            propertyName: "angel_giving_registration_number",
            operator: "EQ" as const,
            value: "r1",
          },
        ],
      },
    ];

    await expect(
      hubspot_search("companies", { filterGroups })
    ).resolves.toBeUndefined();
    expect(sent().url).toBe(
      "https://api.hubapi.com/crm/v3/objects/companies/search"
    );
    expect(sent().body.filterGroups).toEqual(filterGroups);
  });

  test("an error response throws with the status as code", async () => {
    fetch_mock.mockResolvedValue(
      json({ category: "RATE_LIMITS", message: "ada@test.com is invalid" }, 429)
    );

    const err = await hubspot_search("contacts", { query: "x" }).catch(
      (e) => e
    );
    expect(err).toBeInstanceOf(HubspotError);
    expect(err.code).toBe(429);
    expect(err.message).toContain("HTTP 429 RATE_LIMITS");
    // hubspot's own message repeats the rejected person's details
    expect(err.message).not.toContain("ada@test.com");
  });
});

describe("hubspot_create", () => {
  test("posts the properties to the object endpoint", async () => {
    fetch_mock.mockResolvedValue(json({ id: "9" }, 201));

    await expect(hubspot_create("deals", { dealname: "Org" })).resolves.toEqual(
      { id: "9" }
    );

    const { url, init, body } = sent();
    expect(url).toBe("https://api.hubapi.com/crm/v3/objects/deals");
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({ authorization: "Bearer pat-stale" });
    expect(body).toEqual({ properties: { dealname: "Org" } });
  });

  test("an error response throws", async () => {
    fetch_mock.mockResolvedValue(json({ message: "bad" }, 400));

    await expect(hubspot_create("deals", {})).rejects.toMatchObject({
      code: 400,
    });
  });
});

describe("hubspot_update", () => {
  test("patches the properties onto the object id", async () => {
    fetch_mock.mockResolvedValue(json({ id: "5" }));

    await hubspot_update("companies", "5", { name: "Org" });

    const { url, init, body } = sent();
    expect(url).toBe("https://api.hubapi.com/crm/v3/objects/companies/5");
    expect(init.method).toBe("PATCH");
    expect(body).toEqual({ properties: { name: "Org" } });
  });

  test("an error response throws", async () => {
    fetch_mock.mockResolvedValue(json({ message: "gone" }, 404));

    await expect(hubspot_update("contacts", "5", {})).rejects.toMatchObject({
      code: 404,
    });
  });
});

describe("hubspot_form_submit", () => {
  test("posts the fields to the portal's form", async () => {
    fetch_mock.mockResolvedValue(json({}));

    await hubspot_form_submit("p1", "f1", [{ name: "email", value: "a@b.co" }]);

    const { url, init, body } = sent();
    expect(url).toBe(
      "https://api.hsforms.com/submissions/v3/integration/submit/p1/f1"
    );
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).has("authorization")).toBe(false);
    expect(body).toEqual({ fields: [{ name: "email", value: "a@b.co" }] });
  });

  test("a missing forms host throws without calling", async () => {
    env.hubspot.forms_api = undefined;

    await expect(hubspot_form_submit("p1", "f1", [])).rejects.toThrow(
      "HUBSPOT_FORMS_API"
    );
    expect(fetch_mock).not.toHaveBeenCalled();
  });

  test("an error response throws with the category and without hubspot's message", async () => {
    fetch_mock.mockResolvedValue(
      json(
        { category: "VALIDATION_ERROR", message: "ada@test.com is invalid" },
        400
      )
    );

    const err = await hubspot_form_submit("p1", "f1", []).catch((e) => e);
    expect(err).toBeInstanceOf(HubspotError);
    expect(err.code).toBe(400);
    expect(err.category).toBe("VALIDATION_ERROR");
    expect(err.message).toBe(
      "hubspot POST /submissions/v3/integration/submit/p1/f1 failed: HTTP 400 VALIDATION_ERROR"
    );
  });

  test("a non-json error body still throws with the status as code", async () => {
    fetch_mock.mockResolvedValue(
      new Response("<html>Bad Gateway</html>", { status: 502 })
    );

    const err = await hubspot_form_submit("p1", "f1", []).catch((e) => e);
    expect(err).toBeInstanceOf(HubspotError);
    expect(err.code).toBe(502);
    expect(err.category).toBeUndefined();
    expect(err.message).toBe(
      "hubspot POST /submissions/v3/integration/submit/p1/f1 failed: HTTP 502"
    );
  });
});

describe("crm", () => {
  test("when HUBSPOT_OPTIONAL is on, a 401 resolves null", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});

    await expect(
      crm("deal", () => Promise.reject(unauthorized()))
    ).resolves.toBeNull();
  });

  test("when HUBSPOT_OPTIONAL is on, a missing token resolves null without calling", async () => {
    env.hubspot.access_token = undefined;
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const call = vi.fn();

    await expect(crm("deal", call)).resolves.toBeNull();
    expect(call).not.toHaveBeenCalled();
  });

  test("when HUBSPOT_OPTIONAL is on, any other failure throws", async () => {
    const outage = Object.assign(new Error("HTTP-Code: 502"), { code: 502 });

    await expect(crm("deal", () => Promise.reject(outage))).rejects.toBe(
      outage
    );
  });

  test("when HUBSPOT_OPTIONAL is off, a 401 throws", async () => {
    env.hubspot.optional = false;

    await expect(
      crm("deal", () => Promise.reject(unauthorized()))
    ).rejects.toThrow("401");
  });

  test("when HUBSPOT_OPTIONAL is off, a missing token still calls and throws", async () => {
    env.hubspot.optional = false;
    env.hubspot.access_token = undefined;

    await expect(
      crm("deal", () => Promise.reject(unauthorized()))
    ).rejects.toThrow("401");
  });

  test("passes a result through", async () => {
    await expect(crm("deal", async () => ({ id: "1" }))).resolves.toEqual({
      id: "1",
    });
  });
});
