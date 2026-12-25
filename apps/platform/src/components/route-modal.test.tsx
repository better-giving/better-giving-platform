import { useState } from "react";
import { createRoutesStub, Outlet } from "react-router";
import { describe, expect, test } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";
import { layer_ready } from "#/__tests__/fixtures/layer-ready";
import { RouteModal } from "./route-modal";

function Modal() {
  return (
    <RouteModal classes="bg-popover p-4">
      <h3>Refund preview</h3>
      <p>modal body</p>
    </RouteModal>
  );
}

function stub(Child = Modal) {
  return createRoutesStub([
    {
      path: "/parent",
      Component: () => (
        <div>
          <p>parent route</p>
          <Outlet />
        </div>
      ),
      children: [
        {
          path: "child",
          Component: Child,
          HydrateFallback: () => null,
        },
      ],
    },
  ]);
}

describe("RouteModal", () => {
  test("renders children inside a portal", async () => {
    const Stub = stub();
    const screen = await render(<Stub initialEntries={["/parent/child"]} />);
    await expect.element(screen.getByText("modal body")).toBeVisible();
    await expect.element(screen.getByText("parent route")).toBeVisible();
  });

  test("is named by its first heading, or by an explicit title", async () => {
    const Stub = stub();
    const screen = await render(<Stub initialEntries={["/parent/child"]} />);
    await expect
      .element(
        screen.getByRole("dialog", { name: "Refund preview", exact: true })
      )
      .toBeVisible();
    await cleanup();

    const Titled = stub(() => (
      <RouteModal title="Edit allocation">
        <p>modal body</p>
      </RouteModal>
    ));
    const titled = await render(<Titled initialEntries={["/parent/child"]} />);
    await expect
      .element(
        titled.getByRole("dialog", { name: "Edit allocation", exact: true })
      )
      .toBeVisible();
  });

  test("while busy, Escape leaves it open; once not busy, Escape closes it", async () => {
    function Busy() {
      const [busy, set_busy] = useState(false);
      return (
        <RouteModal busy={busy}>
          <h3>Refund preview</h3>
          <button type="button" onClick={() => set_busy((b) => !b)}>
            {busy ? "Settle" : "Hold"}
          </button>
          <p>modal body</p>
        </RouteModal>
      );
    }
    const Stub = stub(Busy);
    const screen = await render(<Stub initialEntries={["/parent/child"]} />);
    const press = (name: string) =>
      (screen.getByRole("button", { name }).element() as HTMLElement).click();

    await expect.element(screen.getByText("modal body")).toBeVisible();
    await layer_ready();
    press("Hold");
    await expect
      .element(screen.getByRole("button", { name: "Settle" }))
      .toBeVisible();
    await userEvent.keyboard("{Escape}");
    await userEvent.keyboard("{Escape}");
    await expect.element(screen.getByText("modal body")).toBeVisible();

    press("Settle");
    await expect
      .element(screen.getByRole("button", { name: "Hold" }))
      .toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect
      .element(screen.getByText("modal body"))
      .not.toBeInTheDocument();
  });

  test("Escape closes by navigating to parent (default '..')", async () => {
    const Stub = stub();
    const screen = await render(<Stub initialEntries={["/parent/child"]} />);
    await expect.element(screen.getByText("modal body")).toBeVisible();
    await layer_ready();
    await userEvent.keyboard("{Escape}");
    await expect
      .element(screen.getByText("modal body"))
      .not.toBeInTheDocument();
    await expect.element(screen.getByText("parent route")).toBeVisible();
  });
});
