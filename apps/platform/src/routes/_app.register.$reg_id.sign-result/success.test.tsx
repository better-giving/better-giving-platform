import { createRoutesStub, Outlet } from "react-router";
import { beforeEach, expect, test } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import Success from "./success";

const reg = {
  id: "6f1c2b7e-3f0a-4a53-9f0b-0d6f1f1f7a01",
  o_fsa_signed_doc_url: null as string | null,
};

beforeEach(async () => {
  await cleanup();
});

test("offers Continue to banking only once the signature is saved", async () => {
  let loads = 0;
  const Stub = createRoutesStub([
    {
      id: "routes/_app.register.$reg_id",
      path: "/register/:reg_id",
      Component: Outlet,
      loader: () => ({
        reg: {
          ...reg,
          // saved by the time the page asks again
          o_fsa_signed_doc_url:
            loads++ === 0 ? null : "https://example.com/signed.pdf",
        },
        connect_routing: false,
      }),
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
  const screen = await render(
    <Stub initialEntries={[`/register/${reg.id}/sign-result`]} />
  );

  await expect
    .element(screen.getByRole("heading", { name: "Saving your signature" }))
    .toBeVisible();
  expect(screen.getByRole("link").elements()).toHaveLength(0);

  await expect
    .element(screen.getByRole("link", { name: "Continue" }), { timeout: 8000 })
    .toHaveAttribute("href", `/register/${reg.id}/4`);
});
