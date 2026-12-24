import { createRoutesStub, Outlet } from "react-router";
import { describe, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { Table } from "#/routes/platform.applications/table";
import Loaded from "#/routes/platform.applications_.$id/loaded";
import type { IReg, TOrgType } from "@/reg/schema";
import Prompt from "./prompt";

const render_prompt = (
  verdict: string,
  review: { o_bank_id?: string; o_type?: TOrgType } = {}
) => {
  const Stub = createRoutesStub([
    {
      id: "routes/platform.applications_.$id",
      path: "/platform/applications/:id",
      loader: () => ({
        reg: {
          o_name: "Acme Relief",
          o_bank_id: review.o_bank_id ?? "",
          o_type: review.o_type,
        },
      }),
      Component: Outlet,
      HydrateFallback: () => null,
      children: [{ path: ":verdict", Component: Prompt }],
    },
  ]);
  return render(
    <Stub initialEntries={[`/platform/applications/r1/${verdict}`]} />
  );
};

describe("registration approve prompt", () => {
  test("reads 'about to approve', not 'about to approved'", async () => {
    const screen = await render_prompt("approved");

    await expect
      .element(
        screen.getByText(/You are about to approve the\s+Application for/)
      )
      .toBeVisible();
    expect(screen.getByText(/about to approved/).query()).toBeNull();
  });

  test("a rejection reads 'about to reject'", async () => {
    const screen = await render_prompt("rejected", { o_bank_id: "1" });

    await expect
      .element(
        screen.getByText(/You are about to reject the\s+Application for/)
      )
      .toBeVisible();
  });

  test("the status badge calls the starting status Under review", async () => {
    const screen = await render_prompt("approved");

    await expect
      .element(screen.getByText("Under review", { exact: true }))
      .toBeVisible();
    expect(screen.getByText("Pending", { exact: true }).query()).toBeNull();
  });

  test("a missing U.S. agreement keeps signing on hold", async () => {
    const screen = await render_prompt("release");
    await expect
      .element(screen.getByText(/template is not ready/))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Allow signing" }))
      .toBeDisabled();
    expect(screen.getByText("Ready to sign").query()).toBeNull();
  });

  test("staff can allow signing only for the application they reviewed", async () => {
    const reg = {
      id: "r1",
      o_type: "us-model-c",
      status: "01",
      o_name: "River cleanup",
      updated_at: "2026-12-24T09:00:00Z",
      fsa_review_requested_at: "2026-12-24T09:00:00Z",
    } as IReg;
    const posted = vi.fn();
    const Stub = createRoutesStub([
      {
        path: "/platform/applications",
        Component: () => <Table items={[reg]} connect_routing={false} />,
      },
      {
        id: "routes/platform.applications_.$id",
        path: "/platform/applications/:id",
        loader: () => ({ reg }),
        Component: () => (
          <Loaded
            {...reg}
            bank={null}
            bank_unavailable={false}
            approvable={false}
          />
        ),
        children: [
          {
            path: ":verdict",
            Component: Prompt,
            loader: () => ({ template_ready: true }),
            action: async ({ request }) => {
              posted(await request.json());
              return null;
            },
          },
        ],
      },
    ]);
    const screen = await render(
      <Stub initialEntries={["/platform/applications"]} />
    );
    await expect.element(screen.getByText("Agreement review")).toBeVisible();
    await screen.getByRole("link").click();
    const allow = screen.getByRole("link", { name: "Allow signing" });
    await expect
      .element(allow)
      .toHaveAttribute("href", "/platform/applications/r1/release");
    expect(screen.getByRole("link", { name: "Reject" }).query()).toBeNull();
    await allow.click();
    await expect
      .element(screen.getByText(/legal review is complete/))
      .toBeVisible();
    await screen.getByRole("button", { name: "Allow signing" }).click();
    await vi.waitFor(() =>
      expect(posted).toHaveBeenCalledWith({
        updated_at: "2026-12-24T09:00:00Z",
      })
    );
  });

  test("a rejection asks for a reason", async () => {
    const screen = await render_prompt("rejected", { o_bank_id: "40000001" });

    await expect
      .element(screen.getByText("Reason for rejection:"))
      .toBeVisible();
  });

  test("a U.S. project's payouts wait for staff after approval", async () => {
    const screen = await render_prompt("approved", {
      o_bank_id: "40000001",
      o_type: "us-model-c",
    });

    await expect
      .element(screen.getByText(/No money is sent when you approve/))
      .toBeVisible();
    expect(screen.getByText(/immediately payout/).query()).toBeNull();
  });
});
