import { createRoutesStub, Outlet } from "react-router";
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import type { IReg } from "@/reg/schema";
import Success from "./success";

const unsigned: IReg = {
  id: "6f1c2b7e-3f0a-4a53-9f0b-0d6f1f1f7a01",
  r_id: "applicant@example.com",
  status: "02",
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
  o_bank_id: "999",
  o_bank_statement: "https://example.com/bank.pdf",
  fsa_released_at: "2026-01-02T00:00:00.000Z",
  o_fsa_signing_url: "https://anvil.test/sign",
};

const signed: IReg = {
  ...unsigned,
  o_fsa_signed_doc_url: "https://example.com/signed.pdf",
};

/** @param read - the application as each load finds it */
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
        { path: "5", Component: () => <p>summary</p> },
      ],
    },
  ]);
  return render(
    <Stub initialEntries={[`/register/${unsigned.id}/sign-result`]} />
  );
};

afterEach(async () => {
  vi.useRealTimers();
  await cleanup();
});

test("holds Continue until the signature is saved, then says what is next and opens the summary", async () => {
  let reg = unsigned;
  const read = vi.fn(() => reg);
  const screen = await open(read);

  await expect
    .element(screen.getByRole("button", { name: "Saving your signature" }))
    .toBeDisabled();
  await expect
    .element(screen.getByRole("link", { name: "Continue" }))
    .not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("heading"))
    .toHaveTextContent("Fiscal Sponsorship Agreement signed");

  // a recheck that finds it unsaved must lead to another
  await vi.waitFor(() => expect(read.mock.calls.length).toBeGreaterThan(1), {
    timeout: 6000,
  });
  const next = screen.getByRole("status").getByText(/Everything is signed/);
  await expect.element(next).not.toBeInTheDocument();
  reg = signed;
  await expect.element(next, { timeout: 8000 }).toBeVisible();
  await screen.getByRole("link", { name: "Continue" }).click();
  await expect.element(screen.getByText("summary")).toBeVisible();
});

test("a draft signed before review came first goes on to its bank step", async () => {
  const screen = await open(() => ({
    ...signed,
    status: "01",
    fsa_released_at: null,
    o_bank_id: undefined,
    o_bank_statement: undefined,
  }));

  await expect
    .element(screen.getByRole("link", { name: "Continue" }))
    .toHaveAttribute("href", `/register/${unsigned.id}/4`);
  await expect
    .element(screen.getByText(/Everything is signed/))
    .not.toBeInTheDocument();
});

test("a project with its W-9 still to sign isn't told everything is signed", async () => {
  const screen = await open(() => ({ ...signed, o_type: "us-model-c" }));

  await expect
    .element(screen.getByRole("heading"))
    .toHaveTextContent("Fiscal Sponsorship Agreement signature saved");
  expect(screen.getByText(/Everything is signed/).query()).toBeNull();
});

test("stops rechecking after a minute and lets the applicant go on", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const read = vi.fn(() => unsigned);
  const screen = await open(read);
  const saving = screen.getByRole("button", { name: "Saving your signature" });
  const gave_up = screen
    .getByRole("status")
    .getByText(/taking longer than usual to save/);
  await expect.element(saving).toBeDisabled();

  await vi.advanceTimersByTimeAsync(59_000);
  await expect.element(saving).toBeDisabled();
  await expect.element(gave_up).not.toBeInTheDocument();
  await vi.advanceTimersByTimeAsync(1_000);

  await expect.element(gave_up).toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "Continue" }))
    .toBeVisible();

  const reads = read.mock.calls.length;
  expect(reads).toBeGreaterThan(1);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(read).toHaveBeenCalledTimes(reads);
});
