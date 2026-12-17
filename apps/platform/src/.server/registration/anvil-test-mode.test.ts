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
  docs: {
    o_legal_entity_type: "Nonprofit",
    o_project_description: "Clean water",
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
      await etch_eids("reg-1", signer, "https://bg.test/done");
      expect(createEtchPacket).toHaveBeenCalledOnce();
      expect(createEtchPacket.mock.calls[0]![0].variables.isTest).toBe(
        test_mode
      );
    }
  );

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
