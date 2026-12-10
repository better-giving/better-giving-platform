import { Toaster } from "@better-giving/ui";
import { MemoryRouter } from "react-router";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { BareBookmarkBtn } from "#/components/bookmark-btn";

const npo = { id: 7, name: "Acme Relief" };

afterEach(async () => {
  await cleanup();
  vi.unstubAllGlobals();
});

/** `/api/me` answers the viewer on GET; the bookmark POST answers `post` */
function stub_api(post: () => Promise<Response>) {
  const posts: FormData[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== "POST") {
        return new Response(JSON.stringify({ bookmarks: [] }));
      }
      posts.push(init.body as FormData);
      return post();
    })
  );
  return posts;
}

const mount = () =>
  render(
    // a fresh cache per test, so no viewer carries over
    <SWRConfig value={{ provider: () => new Map() }}>
      <MemoryRouter>
        <Toaster>
          <BareBookmarkBtn npo={npo} />
        </Toaster>
      </MemoryRouter>
    </SWRConfig>
  );

describe("toggle_bookmark", () => {
  it("fills the heart at once and puts it back when the server turns the save down", async () => {
    let answer!: (r: Response) => void;
    const posts = stub_api(
      () => new Promise<Response>((resolve) => (answer = resolve))
    );
    const screen = await mount();
    const fav = screen.getByRole("button", {
      name: "Favorite Acme Relief",
      exact: true,
    });
    await expect.element(fav).toHaveAttribute("aria-pressed", "false");

    await fav.click();
    await expect.element(fav).toHaveAttribute("aria-pressed", "true");
    expect(posts).toHaveLength(1);
    expect(Object.fromEntries(posts[0])).toEqual({
      intent: "toggle-bookmark",
      action: "add",
      npo_id: "7",
    });

    answer(new Response(null, { status: 500 }));
    await expect.element(fav).toHaveAttribute("aria-pressed", "false");
    await expect
      .element(
        screen.getByText(
          "Couldn't save Acme Relief to your favorites. Try again.",
          { exact: true }
        )
      )
      .toBeVisible();
  });

  it("puts the heart back when the request never reaches the server", async () => {
    stub_api(() => Promise.reject(new TypeError("Failed to fetch")));
    const screen = await mount();
    const fav = screen.getByRole("button", {
      name: "Favorite Acme Relief",
      exact: true,
    });
    await expect.element(fav).toHaveAttribute("aria-pressed", "false");

    await fav.click();
    await expect.element(fav).not.toHaveAttribute("aria-busy", "true");
    await expect.element(fav).toHaveAttribute("aria-pressed", "false");
  });

  it("keeps the heart filled when the server takes the save", async () => {
    stub_api(async () => new Response(null, { status: 200 }));
    const screen = await mount();
    const fav = screen.getByRole("button", {
      name: "Favorite Acme Relief",
      exact: true,
    });
    await expect.element(fav).toHaveAttribute("aria-pressed", "false");

    await fav.click();
    await expect.element(fav).not.toHaveAttribute("aria-busy", "true");
    await expect.element(fav).toHaveAttribute("aria-pressed", "true");
  });
});
