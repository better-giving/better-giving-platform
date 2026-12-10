import { Toaster } from "@better-giving/ui";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { BareBookmarkBtn, BookmarkBtn } from "./bookmark-btn";

const user_mock = vi.hoisted(() => ({ current: null as unknown }));
const toggle_mock = vi.hoisted(() => vi.fn());
vi.mock("#/hooks/use-user", async () => {
  // stateful, as the real hook is: the heart flips at once, a refused save
  // (`toggle_mock` answers false) or a thrown one puts it back
  const { useState } = await import("react");
  return {
    use_user: () => {
      const [user, set_user] = useState(user_mock.current as any);
      return {
        user,
        toggle_bookmark: async (n: { id: number }, u: any) => {
          const saved = u.bookmarks.some((b: { id: number }) => b.id === n.id);
          set_user({
            ...u,
            bookmarks: saved
              ? u.bookmarks.filter((b: { id: number }) => b.id !== n.id)
              : [...u.bookmarks, n],
          });
          try {
            const ok = await toggle_mock(n, u);
            if (!ok) set_user(u);
            return ok;
          } catch (err) {
            set_user(u);
            throw err;
          }
        },
      };
    },
  };
});

beforeEach(() => {
  toggle_mock.mockResolvedValue(true);
});

afterEach(async () => {
  await cleanup();
  user_mock.current = null;
  toggle_mock.mockReset();
});

const npo = { id: 7, name: "Acme Relief" };
const btn = (entry = "/org/acme") => (
  <MemoryRouter initialEntries={[entry]}>
    <Toaster>
      <BookmarkBtn npo={npo} />
    </Toaster>
  </MemoryRouter>
);

describe("favorites heart", () => {
  it("sends a signed-out visitor to log in and back to the page they were on", async () => {
    const screen = await render(btn("/org/acme?ref=share"));
    const fav = screen.getByRole("link", {
      name: "Add to favorites",
      exact: true,
    });
    await expect
      .element(fav)
      .toHaveAttribute("href", "/login?redirect=%2Forg%2Facme%3Fref%3Dshare");
    expect(screen.getByRole("button").query()).toBeNull();
  });

  it("announces its saved state under one name, and pressing it toggles", async () => {
    const user = { bookmarks: [] };
    user_mock.current = user;
    const screen = await render(btn());
    const fav = screen.getByRole("button", {
      name: "Add to favorites",
      exact: true,
    });
    await expect.element(fav).toHaveAttribute("aria-pressed", "false");

    await fav.click();
    expect(toggle_mock).toHaveBeenCalledWith(npo, user);

    user_mock.current = { bookmarks: [npo] };
    await screen.rerender(btn());
    await expect.element(fav).toHaveAttribute("aria-pressed", "true");
  });

  describe("heart pop", () => {
    // the pop is the heart's transition class; only a press that saves earns it
    const heart = (screen: Awaited<ReturnType<typeof render>>) =>
      screen.getByRole("button").element().querySelector("svg") as SVGElement;

    it("a heart already saved on load stays still", async () => {
      user_mock.current = { bookmarks: [npo] };
      const screen = await render(btn());
      await expect
        .element(screen.getByRole("button"))
        .toHaveAttribute("aria-pressed", "true");
      expect(heart(screen).getAttribute("class")).toContain("fill-destructive");
      expect(heart(screen).getAttribute("class")).not.toContain("starting:");
    });

    it("pressing to save pops the filled heart in; pressing to unsave does not", async () => {
      user_mock.current = { bookmarks: [] };
      const screen = await render(btn());
      const button = screen.getByRole("button");

      await button.click();
      await expect.element(button).toHaveAttribute("aria-pressed", "true");
      expect(heart(screen).getAttribute("class")).toContain("fill-destructive");
      expect(heart(screen).getAttribute("class")).toContain(
        "starting:scale-75"
      );

      await button.click();
      await expect.element(button).toHaveAttribute("aria-pressed", "false");
      expect(heart(screen).getAttribute("class")).not.toContain(
        "fill-destructive"
      );
      expect(heart(screen).getAttribute("class")).not.toContain("starting:");
    });
  });

  describe("a save that fails", () => {
    const pressed = (screen: Awaited<ReturnType<typeof render>>) =>
      screen.getByRole("button", { name: "Add to favorites", exact: true });

    it("puts the heart back and says the save didn't take", async () => {
      user_mock.current = { bookmarks: [] };
      toggle_mock.mockResolvedValueOnce(false);
      const screen = await render(btn());

      await pressed(screen).click();
      await expect
        .element(
          screen.getByText(
            "Couldn't save Acme Relief to your favorites. Try again.",
            { exact: true }
          )
        )
        .toBeVisible();
      await expect
        .element(pressed(screen))
        .toHaveAttribute("aria-pressed", "false");
      await expect.element(pressed(screen)).toBeEnabled();
    });

    it("puts a removed heart back and says it didn't come off", async () => {
      user_mock.current = { bookmarks: [npo] };
      toggle_mock.mockResolvedValueOnce(false);
      const screen = await render(btn());

      await pressed(screen).click();
      await expect
        .element(
          screen.getByText(
            "Couldn't remove Acme Relief from your favorites. Try again.",
            { exact: true }
          )
        )
        .toBeVisible();
      await expect
        .element(pressed(screen))
        .toHaveAttribute("aria-pressed", "true");
    });

    it("gives the button back when the request throws, and says so", async () => {
      user_mock.current = { bookmarks: [] };
      // an unhandled rejection from the click handler fails the run
      toggle_mock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
      const screen = await render(btn());

      await pressed(screen).click();
      await expect
        .element(
          screen.getByText(
            "Couldn't save Acme Relief to your favorites. Try again.",
            { exact: true }
          )
        )
        .toBeVisible();
      await expect.element(pressed(screen)).toBeEnabled();
      await expect
        .element(pressed(screen))
        .toHaveAttribute("aria-pressed", "false");
    });
  });
});

describe("header heart", () => {
  it("steps its ink on hover", async () => {
    user_mock.current = { bookmarks: [] };
    const screen = await render(
      <MemoryRouter>
        <BareBookmarkBtn npo={npo} />
      </MemoryRouter>
    );
    const fav = screen.getByRole("button", {
      name: "Favorite Acme Relief",
      exact: true,
    });
    const ink = () =>
      getComputedStyle(fav.element().querySelector("svg")!).color;
    await expect.element(fav).toBeVisible();
    const rest = ink();

    await fav.hover();
    await expect.poll(ink).not.toBe(rest);
  });
});
