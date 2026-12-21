import { beforeEach, describe, expect, it, vi } from "vitest";
import { doc_args } from "#/__tests__/fixtures/route-args";

// --- mocks (hoisted) ---

const session = vi.hoisted(() => ({
  user: { email: "one@example.com" } as { email: string; role?: string } | null,
}));
const reg_get = vi.hoisted(() => vi.fn());
const reg_update_from = vi.hoisted(() => vi.fn());
const reg_by_w9_weld_eid = vi.hoisted(() => vi.fn());
const weld_data_fn = vi.hoisted(() => vi.fn());
const weld_fn = vi.hoisted(() => vi.fn());
const weld_data_create = vi.hoisted(() => vi.fn());
const user_update = vi.hoisted(() => vi.fn());

vi.mock("#/.server/auth", () => ({ to_auth: vi.fn(() => "to-auth") }));
vi.mock("#/pages/registration/data/reg-user", () => ({
  reg_user: vi.fn(async () =>
    session.user ? { user: session.user, grant: false } : null
  ),
}));
vi.mock("$/pg/db", () => ({ db: {} }));
vi.mock("$/pg/queries/registration", () => ({
  reg_get,
  reg_update_from,
  reg_by_w9_weld_eid,
}));
vi.mock("$/pg/queries/user", () => ({ user_update }));
vi.mock("#/.server/registration/weld-data", () => ({
  weld_data_fn,
  weld_data_create,
  weld_fn,
}));

// --- imports (after mocks hoisted) ---

import { action } from "#/routes/_app.register.$reg_id.w9-start/route";
import { loader } from "./api";

const RID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const OWNER = "one@example.com";
const MINE = "weld-data-mine";
const DOC = "doc-group-1";
const CONTINUE = "https://app.useanvil.com/form/bg/reg-w9/weld-data-mine";

const ROW = { id: RID, r_id: OWNER, status: "01", o_type: "us-model-c" };

beforeEach(() => {
  vi.clearAllMocks();
  session.user = { email: OWNER };
  reg_get.mockResolvedValue(ROW);
  reg_update_from.mockResolvedValue({ won: true, row: ROW });
  reg_by_w9_weld_eid.mockImplementation(async (eid: string) =>
    eid === MINE ? { id: RID, r_id: OWNER, status: "01" } : undefined
  );
  weld_data_fn.mockResolvedValue({ documentGroup: { eid: DOC } });
  weld_fn.mockResolvedValue({ eid: "weld-1" });
  weld_data_create.mockResolvedValue({ eid: MINE, continueURL: CONTINUE });
});

const settle = async (p: Promise<unknown>): Promise<Response> => {
  try {
    return (await p) as Response;
  } catch (e) {
    if (e instanceof Response) return e;
    throw e;
  }
};

const start = () =>
  settle(
    (action as any)({
      ...doc_args(
        new Request(`https://app.test/register/${RID}/w9-start`, {
          method: "POST",
        })
      ),
      params: { reg_id: RID },
      context: {},
    })
  );

const signed = (eid?: string) => {
  const q = eid ? `?weldDataEid=${eid}` : "";
  return settle(
    (loader as any)({
      ...doc_args(new Request(`https://app.test/register/w9-signed${q}`)),
      params: {},
      context: {},
    })
  );
};

describe("w-9 start", () => {
  it("stores the minted eid on the registration, then sends the signer to anvil", async () => {
    const res = await start();

    expect(weld_fn).toHaveBeenCalledWith("reg-w9");
    expect(reg_update_from).toHaveBeenCalledWith({}, RID, ["01", "04"], {
      o_w9_weld_eid: MINE,
    });
    expect(res.headers.get("location")).toBe(CONTINUE);
  });

  it("refuses anyone but the applicant, staff included", async () => {
    session.user = { email: "ops@example.com", role: "admin" };

    const res = await start();

    expect(res.status).toBe(403);
    expect(weld_data_create).not.toHaveBeenCalled();
  });

  it("says the w-9 could not open when anvil fails", async () => {
    weld_data_create.mockRejectedValueOnce(new Error("anvil"));

    const res = await start();

    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({
      message: "We couldn't open the W-9. Please try again later.",
    });
    expect(reg_update_from).not.toHaveBeenCalled();
  });
});

describe("w-9 callback", () => {
  it("stores the signed document on the registration and returns to the project step", async () => {
    const res = await signed(MINE);

    expect(reg_update_from).toHaveBeenCalledWith({}, RID, ["01", "04"], {
      o_w9_doc_eid: DOC,
    });
    expect(res.headers.get("location")).toBe(`/register/${RID}/details`);
    // the applicant's own tax form stays as it was
    expect(user_update).not.toHaveBeenCalled();
  });

  it("refuses an eid stored on no registration, before asking anvil", async () => {
    const res = await signed("weld-data-theirs");

    expect(res.status).toBe(403);
    expect(weld_data_fn).not.toHaveBeenCalled();
  });

  it("refuses another user's eid", async () => {
    session.user = { email: "two@example.com" };

    const res = await signed(MINE);

    expect(res.status).toBe(403);
    expect(weld_data_fn).not.toHaveBeenCalled();
  });

  it("stores nothing for a form left unfinished", async () => {
    weld_data_fn.mockResolvedValueOnce({ documentGroup: null });

    const res = await signed(MINE);

    expect(res.status).toBe(409);
    expect(reg_update_from).not.toHaveBeenCalled();
  });
});
