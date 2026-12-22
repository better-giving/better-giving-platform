import { createRoutesStub, Outlet } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import type { IReg } from "@/reg/schema";
import Success from "./success";

const unsigned: IReg = {
  id: "6f1c2b7e-3f0a-4a53-9f0b-0d6f1f1f7a01",
  r_id: "applicant@example.com",
  status: "01",
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
  o_type: "other",
  o_hq_country: "Canada",
  o_registration_number: "abc123",
  r_first_name: "Jane",
  r_last_name: "Doe",
  o_name: "Test Org",
  r_org_role: "ceo",
  rm: "search-engines",
  o_website: "https://example.com",
  o_designation: "Charity",
  r_proof_of_identity: "https://example.com/id.pdf",
  o_proof_of_reg: "https://example.com/reg.pdf",
  o_project_description: "aid work",
  o_legal_entity_type: "Nonprofit Corporation",
  o_fsa_signing_url: "https://anvil.test/sign",
};

const signed: IReg = {
  ...unsigned,
  o_fsa_signed_doc_url: "https://example.com/signed.pdf",
};

/** @param read - the application as a load finds it */
const open = (read: () => IReg) => {
  const Stub = createRoutesStub([
    {
      id: "routes/_app.register.$reg_id",
      path: "/register/:reg_id",
      Component: Outlet,
      loader: () => ({ reg: read(), connect_routing: false }),
      HydrateFallback: () => null,
      children: [
        {
          path: "sign-result",
          Component: () => (
            <Success
              action="signerComplete"
              signerStatus="completed"
              documentGroupStatus="completed"
              documentGroupEid="group-1"
              signerEid="signer-1"
              etchPacketEid="packet-1"
            />
          ),
        },
      ],
    },
  ]);
  return render(
    <Stub initialEntries={[`/register/${unsigned.id}/sign-result`]} />
  );
};

beforeEach(async () => {
  await cleanup();
});

afterEach(() => {
  vi.useRealTimers();
});

test("offers Continue to banking only once the signature is saved", async () => {
  let reg = unsigned;
  const screen = await open(() => reg);

  const status = screen.getByRole("status");
  await expect
    .element(status.getByRole("heading", { name: "Saving your signature" }))
    .toBeVisible();
  expect(screen.getByRole("link").elements()).toHaveLength(0);

  reg = signed;
  await expect
    .element(screen.getByRole("link", { name: "Continue" }), { timeout: 8000 })
    .toHaveAttribute("href", `/register/${unsigned.id}/4`);
  await expect
    .element(status.getByRole("heading", { name: "successfully saved" }))
    .toBeVisible();
});

test("continues to the summary when banking is already done", async () => {
  const screen = await open(() => ({
    ...signed,
    o_bank_id: "999",
    o_bank_statement: "https://example.com/bank.pdf",
  }));

  await expect
    .element(screen.getByRole("link", { name: "Continue" }))
    .toHaveAttribute("href", `/register/${unsigned.id}/5`);
});

test("offers a way out when saving takes too long", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const screen = await open(() => unsigned);
  await expect
    .element(screen.getByRole("heading", { name: "Saving your signature" }))
    .toBeVisible();
  expect(screen.getByRole("link").elements()).toHaveLength(0);

  await vi.advanceTimersByTimeAsync(30_000);

  await expect
    .element(screen.getByRole("link", { name: "hi@better.giving" }))
    .toHaveAttribute("href", "mailto:hi@better.giving");
});
