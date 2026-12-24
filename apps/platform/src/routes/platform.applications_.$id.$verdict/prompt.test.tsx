import { createRoutesStub, Link, Outlet } from "react-router";
import { CacheRoute, createClientLoaderCache } from "remix-client-cache";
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
      path: "/platform/applications/:id",
      Component: () => (
        <Outlet
          context={{
            o_name: "Acme Relief",
            o_bank_id: review.o_bank_id ?? "",
            o_type: review.o_type,
          }}
        />
      ),
      children: [{ path: ":verdict", Component: Prompt }],
    },
  ]);
  return render(
    <Stub initialEntries={[`/platform/applications/r1/${verdict}`]} />
  );
};

const first_answers = {
  o_type: "us-model-c",
  status: "02",
  o_name: "River cleanup",
  r_first_name: "Maria",
  r_last_name: "Lopez",
  updated_at: "2026-12-24T09:00:00Z",
} as IReg;
const resubmitted = {
  ...first_answers,
  r_first_name: "Daniel",
  r_last_name: "Okafor",
  updated_at: "2026-12-24T10:00:00Z",
} as IReg;

/** staff read the first answers, go back to the list and open the application
 * again, now from the client cache. `id` is unique per test: the cache is
 * module-wide and keyed by url */
const reopen_from_cache = async (id: string, latest: Promise<IReg>) => {
  const posted = vi.fn();
  const server_loader = vi.fn(async () => ({ reg: await latest }));
  server_loader.mockResolvedValueOnce({ reg: first_answers });
  const client_loader = createClientLoaderCache();
  const Stub = createRoutesStub([
    {
      path: "/platform/applications",
      Component: () => <Link to={`/platform/applications/${id}`}>Open</Link>,
    },
    {
      id: "routes/platform.applications_.$id",
      path: "/platform/applications/:id",
      loader: (args) => client_loader({ ...args, serverLoader: server_loader }),
      Component: CacheRoute(({ loaderData }: { loaderData: { reg: IReg } }) => (
        <Loaded
          {...loaderData.reg}
          bank={null}
          bank_unavailable={false}
          approvable
        />
      )),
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
  await screen.getByRole("link", { name: "Open" }).click();
  await expect.element(screen.getByText("Maria Lopez")).toBeVisible();
  await screen.getByRole("link", { name: "Back" }).click();
  await screen.getByRole("link", { name: "Open" }).click();
  return { screen, posted };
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

  test("a missing U.S. template keeps the agreement unsent", async () => {
    const screen = await render_prompt("release");
    await expect
      .element(screen.getByText(/template isn't set up yet/))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Send agreement" }))
      .toBeDisabled();
    expect(screen.getByText("Waiting for signature").query()).toBeNull();
  });

  test("staff send the agreement for the application they reviewed", async () => {
    const reg = {
      id: "r1",
      o_type: "us-model-c",
      status: "02",
      o_name: "River cleanup",
      updated_at: "2026-12-24T09:00:00Z",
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
          <Loaded {...reg} bank={null} bank_unavailable={false} approvable />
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
    await expect.element(screen.getByText("Under review")).toBeVisible();
    await screen.getByRole("link").click();
    const send = screen.getByRole("link", { name: "Send agreement" });
    await expect
      .element(send)
      .toHaveAttribute("href", "/platform/applications/r1/release");
    expect(screen.getByRole("link", { name: "Approve" }).query()).toBeNull();
    await send.click();
    await expect
      .element(screen.getByText(/legal review of this agreement is complete/))
      .toBeVisible();
    await screen.getByRole("button", { name: "Send agreement" }).click();
    await vi.waitFor(() =>
      expect(posted).toHaveBeenCalledWith({
        updated_at: "2026-12-24T09:00:00Z",
      })
    );
  });

  test("a reopened application is sent its agreement at the resubmitted version it displays", async () => {
    const { screen, posted } = await reopen_from_cache(
      "resubmitted-before-prompt",
      Promise.resolve(resubmitted)
    );
    await expect.element(screen.getByText("Daniel Okafor")).toBeVisible();

    await screen.getByRole("link", { name: "Send agreement" }).click();
    await screen.getByRole("button", { name: "Send agreement" }).click();

    await vi.waitFor(() =>
      expect(posted).toHaveBeenCalledWith({
        updated_at: "2026-12-24T10:00:00Z",
      })
    );
  });

  test("answers that arrive under the open prompt are not sent an agreement unread", async () => {
    let arrive!: (reg: IReg) => void;
    const { screen, posted } = await reopen_from_cache(
      "resubmitted-under-prompt",
      new Promise<IReg>((resolve) => {
        arrive = resolve;
      })
    );
    await screen.getByRole("link", { name: "Send agreement" }).click();
    await expect
      .element(screen.getByText(/legal review of this agreement is complete/))
      .toBeVisible();
    arrive(resubmitted);
    await expect.element(screen.getByText("Daniel Okafor")).toBeVisible();

    await screen.getByRole("button", { name: "Send agreement" }).click();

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
