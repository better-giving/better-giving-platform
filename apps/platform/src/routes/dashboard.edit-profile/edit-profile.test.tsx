import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

// --- mocks ---

const upload_mock = vi.hoisted(() => vi.fn());
vi.mock("#/helpers/upload-file", () => ({ uploadFile: upload_mock }));

// prevent transitive stripe/secrets import (process.env)
vi.mock("./api", () => ({
  loader: vi.fn(),
  action: vi.fn(),
}));

vi.mock("#/.server/toast", () => ({
  dataWithSuccess: vi.fn((_d: unknown, msg: string) => ({ toast: msg })),
}));

vi.mock("remix-client-cache", () => ({
  CacheRoute: (Component: any) => Component,
  createClientLoaderCache: () => undefined,
}));

vi.mock("#/hooks/use-session", () => ({
  use_session: () => ({
    session: undefined,
    is_loading: false,
    revalidate: vi.fn(),
  }),
}));

// mock cropper — it requires canvas and stylesheet
vi.mock("#/components/img-editor/img-cropper", () => ({
  ImgCropper: (props: {
    open: boolean;
    input: File;
    resolve: (f?: File) => void;
    on_closed: () => void;
  }) =>
    props.open ? (
      <div data-testid="mock-cropper">
        <button
          type="button"
          // `on_closed` stands in for the exit-complete a real dialog fires;
          // without it the ask sits mounted until its backstop
          onClick={() => {
            props.resolve(props.input);
            props.on_closed();
          }}
          data-testid="crop-save"
        >
          Save crop
        </button>
      </div>
    ) : null,
}));

// --- imports ---

import { AskHost } from "@better-giving/ui";
import { createRoutesStub, Outlet } from "react-router";
import Page from "./route";

// --- helpers ---

const MOCK_LOADER = {
  db_user: {
    email: "test@example.com",
    first_name: "Jane",
    last_name: "Doe",
    avatar_url: "",
  } as any,
};

const action_spy = vi.hoisted(() => vi.fn());

async function render_page(loader_data = MOCK_LOADER) {
  const Stub = createRoutesStub([
    {
      path: "/dashboard/edit-profile",
      // a layout above the page rather than a wrapper around it: the route
      // component takes `loaderData` as a prop, so wrapping it drops the data.
      // the cropper is raised through `ask` and mounts at `AskHost`.
      Component: () => (
        <>
          <Outlet />
          <AskHost />
        </>
      ),
      HydrateFallback: () => null,
      children: [
        {
          index: true,
          Component: Page,
          loader: () => loader_data,
          action: async ({ request }) => {
            const body = await request.json();
            action_spy(body);
            return { toast: "User profile updated" };
          },
        },
      ],
    },
  ]);

  return await render(<Stub initialEntries={["/dashboard/edit-profile"]} />);
}

function select_file(input: HTMLInputElement, file: File) {
  const dt = new DataTransfer();
  dt.items.add(file);
  Object.defineProperty(input, "files", { value: dt.files });
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

// --- tests ---

afterEach(() => {
  vi.restoreAllMocks();
  action_spy.mockReset();
});

describe("dashboard edit-profile", () => {
  it("renders pre-filled form with submit disabled", async () => {
    const screen = await render_page();

    await expect
      .element(screen.getByLabelText(/first name/i))
      .toHaveDisplayValue("Jane");
    await expect
      .element(screen.getByLabelText(/last name/i))
      .toHaveDisplayValue("Doe");
    await expect
      .element(screen.getByRole("button", { name: /submit changes/i }))
      .toBeDisabled();
  });

  it("avatar upload: select file -> crop -> upload -> submit", async () => {
    let finish!: (url: string) => void;
    upload_mock.mockReturnValue(
      new Promise<string>((resolve) => {
        finish = resolve;
      })
    );
    const screen = await render_page();

    // select a valid image file
    const input = screen.container.querySelector(
      "input[type='file']"
    ) as HTMLInputElement;

    const file = new File(["img"], "avatar.png", { type: "image/png" });
    select_file(input, file);

    // cropper opens
    await expect.element(screen.getByTestId("mock-cropper")).toBeVisible();

    // save crop triggers upload
    await screen.getByTestId("crop-save").click();

    // the profile can't be saved until the upload completes
    await expect
      .element(screen.getByRole("button", { name: "Cancel" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: /submit changes/i }))
      .toBeDisabled();
    finish("https://cdn.example.com/avatar.png");
    await expect
      .element(screen.getByRole("button", { name: /submit changes/i }))
      .toBeEnabled();

    // submit
    await screen.getByRole("button", { name: /submit changes/i }).click();

    // action receives avatar_url
    await vi.waitFor(() => {
      expect(action_spy).toHaveBeenCalledWith({
        avatar_url: "https://cdn.example.com/avatar.png",
      });
    });
  });

  it("avatar upload failure shows the error and leaves nothing to submit", async () => {
    upload_mock.mockRejectedValue(new Error("upload failed"));
    const screen = await render_page();

    const input = screen.container.querySelector(
      "input[type='file']"
    ) as HTMLInputElement;

    const file = new File(["img"], "avatar.png", { type: "image/png" });
    select_file(input, file);

    // crop and save
    await expect.element(screen.getByTestId("mock-cropper")).toBeVisible();
    await screen.getByTestId("crop-save").click();

    await expect.element(screen.getByText("The upload failed.")).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: /submit changes/i }))
      .toBeDisabled();
  });

  it("text field edit + submit sends only dirty fields", async () => {
    const screen = await render_page();

    await expect.element(screen.getByLabelText(/first name/i)).toBeVisible();

    const first_name = screen.getByLabelText(/first name/i);
    await first_name.clear();
    await first_name.fill("Updated");

    await screen.getByRole("button", { name: /submit changes/i }).click();

    await vi.waitFor(() => {
      expect(action_spy).toHaveBeenCalledWith({
        first_name: "Updated",
      });
    });
  });
});
