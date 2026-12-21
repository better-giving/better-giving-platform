import { beforeEach, describe, expect, test, vi } from "vitest";

const env = vi.hoisted(() => ({
  anvil: {
    fsa_template_id: "tpl-1",
    org_slug: "better-giving",
    test_mode: true,
  },
}));
const createEtchPacket = vi.hoisted(() => vi.fn());
const requestGraphQL = vi.hoisted(() => vi.fn());

vi.mock("$/env", () => env);
vi.mock("$/kit/anvil", () => ({
  anvil: { createEtchPacket, requestGraphQL },
}));

import { etch_eids } from "./gen-fsa-signing-url/etch-eids";
import { weld_data_create } from "./weld-data";

const signer = {
  first_name: "Ada",
  last_name: "Lovelace",
  email: "ada@example.org",
  org_name: "Hope Water",
  role: "Director",
  org_hq_country: "United States",
  agreement: {
    legal_name: "Hope Water Inc.",
    entity_type: "Nonprofit",
    project_description: "Clean water",
  },
} as never;

beforeEach(() => {
  vi.clearAllMocks();
  createEtchPacket.mockResolvedValue({
    data: {
      data: {
        createEtchPacket: {
          eid: "pkt-1",
          documentGroup: { eid: "grp-1", signers: [{ eid: "sig-1" }] },
        },
      },
    },
  });
  requestGraphQL.mockResolvedValue({
    data: {
      data: {
        data: { eid: "wd-1", continueURL: "https://anvil.test/continue" },
      },
    },
  });
});

describe("Anvil test mode", () => {
  test.each([true, false])(
    "etch_eids forwards anvil.test_mode=%s",
    async (test_mode) => {
      env.anvil.test_mode = test_mode;
      await etch_eids("reg-1", signer, "https://bg.test/done", "tpl-1");
      expect(createEtchPacket).toHaveBeenCalledOnce();
      expect(createEtchPacket.mock.calls[0]![0].variables.isTest).toBe(
        test_mode
      );
    }
  );

  // the template is chosen per registration (`fsa_template_eid`), so a
  // config change can't recast a packet already in flight
  test("etch_eids casts the packet from the template it is given", async () => {
    env.anvil.fsa_template_id = "tpl-config";
    await etch_eids("reg-1", signer, "https://bg.test/done", "tpl-stored");
    const [file] = createEtchPacket.mock.calls[0]![0].variables.files;
    expect(file.castEid).toBe("tpl-stored");
  });

  test.each([true, false])(
    "weld_data_create forwards anvil.test_mode=%s",
    async (test_mode) => {
      env.anvil.test_mode = test_mode;
      await weld_data_create("weld-1");
      expect(requestGraphQL).toHaveBeenCalledOnce();
      expect(requestGraphQL.mock.calls[0]![0].variables).toEqual({
        weldEid: "weld-1",
        isTest: test_mode,
      });
    }
  );
});
