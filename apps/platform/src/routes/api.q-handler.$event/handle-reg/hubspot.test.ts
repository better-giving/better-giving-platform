import { beforeEach, describe, expect, test, vi } from "vitest";
import type { CompanyProperties, ContactProperties } from "@/hubspot";

vi.mock("$/env", () => ({
  hubspot: {
    access_token: "pat-1",
    owner_id: "own-1",
    deal_stage_id: "stage-1",
  },
  stage: "production",
}));

const { create_deal, update_or_create_company, update_or_create_contact } =
  await import("./hubspot");

const fetch_mock = vi.fn();
vi.stubGlobal("fetch", fetch_mock);

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

const call = (i: number) => {
  const [url, init] = fetch_mock.mock.calls[i]!;
  return {
    url: url as string,
    method: (init as RequestInit).method,
    body: JSON.parse((init as RequestInit).body as string),
  };
};

beforeEach(() => {
  fetch_mock.mockReset();
});

const contact = { email: "a@b.co", firstname: "Ada" } as ContactProperties;
const company = {
  name: "Org",
  angel_giving_registration_number: "r1",
} as CompanyProperties;

describe("update_or_create_contact", () => {
  test("creates when the search finds nothing", async () => {
    fetch_mock
      .mockResolvedValueOnce(json({ results: [] }))
      .mockResolvedValueOnce(json({ id: "1" }, 201));

    await expect(update_or_create_contact("a@b.co", contact)).resolves.toEqual({
      id: "1",
    });
    expect(call(0).body.query).toBe("a@b.co");
    expect(call(1)).toMatchObject({
      url: "https://api.hubapi.com/crm/v3/objects/contacts",
      method: "POST",
      body: { properties: contact },
    });
  });

  test("updates the existing contact", async () => {
    fetch_mock
      .mockResolvedValueOnce(json({ results: [{ id: "42" }] }))
      .mockResolvedValueOnce(json({ id: "42" }));

    await update_or_create_contact("a@b.co", contact);
    expect(call(1)).toMatchObject({
      url: "https://api.hubapi.com/crm/v3/objects/contacts/42",
      method: "PATCH",
      body: { properties: contact },
    });
  });

  test("a failed search throws", async () => {
    fetch_mock.mockResolvedValueOnce(json({ message: "down" }, 502));

    await expect(
      update_or_create_contact("a@b.co", contact)
    ).rejects.toMatchObject({ code: 502 });
  });
});

describe("update_or_create_company", () => {
  test("finds by registration id, then creates", async () => {
    fetch_mock
      .mockResolvedValueOnce(json({ results: [] }))
      .mockResolvedValueOnce(json({ id: "2" }, 201));

    await update_or_create_company("r1", company);
    expect(call(0).url).toBe(
      "https://api.hubapi.com/crm/v3/objects/companies/search"
    );
    expect(call(0).body.filterGroups).toEqual([
      {
        filters: [
          {
            propertyName: "angel_giving_registration_number",
            operator: "EQ",
            value: "r1",
          },
        ],
      },
    ]);
    expect(call(1)).toMatchObject({
      url: "https://api.hubapi.com/crm/v3/objects/companies",
      method: "POST",
    });
  });

  test("updates the existing company", async () => {
    fetch_mock
      .mockResolvedValueOnce(json({ results: [{ id: "77" }] }))
      .mockResolvedValueOnce(json({ id: "77" }));

    await update_or_create_company("r1", company);
    expect(call(1)).toMatchObject({
      url: "https://api.hubapi.com/crm/v3/objects/companies/77",
      method: "PATCH",
    });
  });
});

describe("create_deal", () => {
  test("posts the deal with the configured stage and owner", async () => {
    fetch_mock.mockResolvedValueOnce(json({ id: "d1" }, 201));

    await create_deal("Org");
    expect(call(0)).toMatchObject({
      url: "https://api.hubapi.com/crm/v3/objects/deals",
      method: "POST",
      body: {
        properties: {
          dealname: "Org",
          pipeline: "default",
          dealstage: "stage-1",
          hubspot_owner_id: "own-1",
        },
      },
    });
  });

  test("an error response throws on production", async () => {
    fetch_mock.mockResolvedValueOnce(json({ message: "no" }, 401));

    await expect(create_deal("Org")).rejects.toMatchObject({ code: 401 });
  });
});
