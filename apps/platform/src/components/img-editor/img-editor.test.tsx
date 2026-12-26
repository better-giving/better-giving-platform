import { AskHost } from "@better-giving/ui";
import { useController, useForm } from "react-hook-form";
import { safeParse } from "valibot";
import { afterEach, describe, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";
import { upload_value } from "#/components/upload/types";
import { ImgEditor } from "./img-editor";
import type { IImgEditor, ImgSpec } from "./types";

const upload_mock = vi.hoisted(() => vi.fn());
vi.mock("#/helpers/upload-file", () => ({ uploadFile: upload_mock }));

const report_mock = vi.hoisted(() => vi.fn());
vi.mock("@/errors/report", () => ({ report_error: report_mock }));

/** a 1x1 gif, in place of a request out of the test browser */
const { PIXEL, PIXEL_BYTES } = vi.hoisted(() => {
  const base64 = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
  return {
    PIXEL: `data:image/gif;base64,${base64}`,
    PIXEL_BYTES: Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)),
  };
});

// a crop needs a decoded image and a canvas: this stand-in saves its file as
// `cropped-<name>`, so a test can tell it from the file it was given
vi.mock("./img-cropper", () => ({
  ImgCropper: (props: {
    open: boolean;
    input: File;
    resolve: (f?: File) => void;
    on_closed: () => void;
  }) => {
    const answer = (file?: File) => {
      props.resolve(file);
      // stands in for the exit-complete a real dialog fires; without it the
      // ask sits mounted until its backstop
      props.on_closed();
    };
    if (!props.open) return null;
    return (
      <div role="dialog" aria-label={`Crop ${props.input.name}`}>
        <button
          type="button"
          onClick={() =>
            answer(
              new File([PIXEL_BYTES], `cropped-${props.input.name}`, {
                type: "image/gif",
              })
            )
          }
        >
          Save crop
        </button>
        <button type="button" onClick={() => answer()}>
          Close crop
        </button>
      </div>
    );
  },
}));

const NEW_URL = "https://uploads.test/u/new-0123456789abcdef.png";

const spec: ImgSpec = {
  types: ["image/jpeg", "image/png"],
  aspect: [4, 1],
  max_size: 5e6,
};

interface IForm extends Partial<IImgEditor> {
  saved?: string;
  /** puts Save a few screens below the field */
  tall?: boolean;
  on_save?: (image: string) => void;
}

/** the field in a form, as every caller has it, with a required text field added
 * below */
function EditorForm({
  saved = "",
  required = false,
  tall = false,
  on_save = () => {},
  ...props
}: IForm) {
  const { control, handleSubmit, register, reset } = useForm({
    defaultValues: { image: saved, title: "" },
  });
  const { field, fieldState } = useController({
    control,
    name: "image",
    rules: {
      validate: (v) =>
        safeParse(upload_value({ required }), v).issues?.[0].message ?? true,
    },
  });
  return (
    <form onSubmit={handleSubmit((fv) => on_save(fv.image))}>
      <ImgEditor
        ref={field.ref}
        label="Banner"
        required={required}
        add="Add banner"
        spec={spec}
        value={field.value}
        saved={saved}
        on_change={field.onChange}
        error={fieldState.error?.message}
        {...props}
      />
      <input aria-label="Title" {...register("title", { required: true })} />
      {tall && <div style={{ height: 3000 }} />}
      <button type="submit">Save</button>
      <button type="button" onClick={() => reset()}>
        Reset
      </button>
      <AskHost />
    </form>
  );
}

const png = (name = "photo.png", bytes = 3) =>
  new File([new Uint8Array(bytes)], name, { type: "image/png" });

type TScreen = Awaited<ReturnType<typeof render>>;

const pick = (screen: TScreen, file: File) =>
  userEvent.upload(
    screen.container.querySelector<HTMLInputElement>("input[type='file']")!,
    file
  );

async function pick_and_crop(screen: TScreen, file = png()) {
  await pick(screen, file);
  await screen.getByRole("button", { name: "Save crop" }).click();
}

const button = (screen: TScreen, name: string) =>
  screen.getByRole("button", { name, exact: true });
/** the empty box, whose name ends in the field's star or "(optional)" */
const empty_box = (screen: TScreen) =>
  screen.getByRole("button", { name: /^Banner/ });
const shown = (screen: TScreen) =>
  screen.container.querySelector("img")?.getAttribute("src");
/** what the form would send */
async function saved_image(screen: TScreen, on_save: ReturnType<typeof vi.fn>) {
  on_save.mockClear();
  await screen.getByLabelText("Title").fill("A title");
  await button(screen, "Save").click();
  await vi.waitFor(() => expect(on_save).toHaveBeenCalledOnce());
  return on_save.mock.calls[0][0];
}

afterEach(() => {
  upload_mock.mockReset();
  report_mock.mockReset();
});

describe("ImgEditor", () => {
  test("a picked picture is cropped, uploaded as a public image and held", async () => {
    upload_mock.mockResolvedValue(NEW_URL);
    const on_save = vi.fn();
    const screen = await render(<EditorForm on_save={on_save} />);

    await pick_and_crop(screen);

    await expect.element(button(screen, "Replace Banner")).toBeVisible();
    const [file, kind] = upload_mock.mock.calls[0];
    expect(file.name).toBe("cropped-photo.png");
    expect(kind).toBe("image");
    expect(await saved_image(screen, on_save)).toBe(NEW_URL);
  });

  test("closing the cropper uploads nothing and keeps the picture", async () => {
    const screen = await render(<EditorForm saved={PIXEL} />);

    await pick(screen, png());
    await button(screen, "Close crop").click();

    await expect.element(button(screen, "Replace Banner")).toBeVisible();
    expect(shown(screen)).toBe(PIXEL);
    expect(upload_mock).not.toHaveBeenCalled();
  });

  test("a field with no shape of its own uploads the file as picked", async () => {
    upload_mock.mockResolvedValue(NEW_URL);
    const screen = await render(
      <EditorForm spec={{ types: spec.types, max_size: spec.max_size }} />
    );

    await pick(screen, png());

    await expect.element(button(screen, "Replace Banner")).toBeVisible();
    expect(upload_mock.mock.calls[0][0].name).toBe("photo.png");
    expect(button(screen, "Crop Banner").query()).toBeNull();
  });

  test("Crop starts over from the file as it was picked, after a retry too", async () => {
    upload_mock
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(NEW_URL);
    const screen = await render(<EditorForm />);
    await pick_and_crop(screen);
    await button(screen, "Try again").click();

    await button(screen, "Crop Banner").click();

    await expect
      .element(screen.getByRole("dialog", { name: "Crop photo.png" }))
      .toBeVisible();
  });

  test.each(["closed cropper", "cancelled upload", "failed upload"])(
    "after a %s, Crop still opens the file the held picture was cut from",
    async (exit) => {
      upload_mock.mockResolvedValueOnce(NEW_URL);
      const screen = await render(<EditorForm />);
      await pick_and_crop(screen, png("a.png"));
      await vi.waitFor(() => expect(shown(screen)).toMatch(/^blob:/));

      if (exit === "failed upload") {
        upload_mock.mockRejectedValue(new Error("offline"));
      } else upload_mock.mockReturnValue(new Promise(() => {}));
      await pick(screen, png("b.png"));
      if (exit === "closed cropper") {
        await button(screen, "Close crop").click();
      } else await button(screen, "Save crop").click();
      if (exit === "cancelled upload") await button(screen, "Cancel").click();
      if (exit === "failed upload") {
        await expect.element(button(screen, "Try again")).toBeVisible();
      }

      await button(screen, "Crop Banner").click();
      await expect
        .element(screen.getByRole("dialog", { name: "Crop a.png" }))
        .toBeVisible();
      // the browser's own copy, not the stored file fetched back
      expect(shown(screen)).toMatch(/^blob:/);
    }
  );

  test.each([
    {
      case: "wrong type",
      file: new File(["<svg/>"], "logo.svg", { type: "image/svg+xml" }),
      message: "logo.svg is not a JPEG or PNG file.",
    },
    {
      case: "too large",
      file: png("harbor-van.png", 8.4e6),
      message: "harbor-van.png is 8.4 MB, over the 5 MB limit.",
    },
  ])(
    "a refused file ($case) is answered with the rule it broke, and the picture stays",
    async ({ file, message }) => {
      const screen = await render(<EditorForm saved={PIXEL} />);
      const input = screen.container.querySelector("input[type='file']")!;
      // a picker set to "All files" offers types outside `accept`
      input.removeAttribute("accept");

      await pick(screen, file);

      await expect.element(screen.getByText(message)).toBeVisible();
      expect(shown(screen)).toBe(PIXEL);
      expect(upload_mock).not.toHaveBeenCalled();
    }
  );

  test("a failed first upload of a required picture holds the save until Try again gets through", async () => {
    upload_mock.mockRejectedValueOnce(new Error("offline"));
    const on_save = vi.fn();
    const screen = await render(<EditorForm required on_save={on_save} />);
    await pick_and_crop(screen);
    await expect.element(screen.getByText("The upload failed.")).toBeVisible();
    expect(report_mock).toHaveBeenCalledOnce();

    await screen.getByLabelText("Title").fill("A title");
    await button(screen, "Save").click();
    await expect.element(empty_box(screen)).toHaveFocus();
    expect(on_save).not.toHaveBeenCalled();

    upload_mock.mockResolvedValue(NEW_URL);
    await button(screen, "Try again").click();
    await expect.element(button(screen, "Replace Banner")).toBeVisible();
    expect(upload_mock.mock.calls[1][0]).toBe(upload_mock.mock.calls[0][0]);
    expect(await saved_image(screen, on_save)).toBe(NEW_URL);
  });

  test("a failed upload of a picture the form can go without doesn't hold the save", async () => {
    upload_mock.mockRejectedValue(new Error("offline"));
    const on_save = vi.fn();
    const screen = await render(<EditorForm on_save={on_save} />);
    await pick_and_crop(screen);
    await expect.element(button(screen, "Try again")).toBeVisible();

    expect(await saved_image(screen, on_save)).toBe("");
  });

  test("a failed replacement leaves the picture it was meant to replace", async () => {
    upload_mock.mockRejectedValue(new Error("offline"));
    const on_save = vi.fn();
    const screen = await render(<EditorForm saved={PIXEL} on_save={on_save} />);

    await pick_and_crop(screen);

    await expect.element(screen.getByText("The upload failed.")).toBeVisible();
    expect(shown(screen)).toBe(PIXEL);
    expect(await saved_image(screen, on_save)).toBe(PIXEL);
  });

  test.each(["Cancel", "Reset"])(
    "%s mid-upload brings the saved picture back, whenever the upload ends",
    async (way_out) => {
      let finish!: (url: string) => void;
      upload_mock.mockReturnValue(
        new Promise<string>((resolve) => {
          finish = resolve;
        })
      );
      const on_save = vi.fn();
      const screen = await render(
        <EditorForm saved={PIXEL} on_save={on_save} />
      );
      await pick_and_crop(screen);
      await expect.element(button(screen, "Cancel")).toBeVisible();

      await button(screen, way_out).click();
      finish(NEW_URL);

      await expect.element(button(screen, "Replace Banner")).toBeVisible();
      expect(upload_mock.mock.calls[0][2].aborted).toBe(true);
      expect(await saved_image(screen, on_save)).toBe(PIXEL);
    }
  );

  test("Cancel is not reported as a failure", async () => {
    // the browser's own answer to an aborted request
    upload_mock.mockImplementation(
      (_file: File, _kind: string, signal: AbortSignal) =>
        new Promise((_, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason));
        })
    );
    const on_save = vi.fn();
    const screen = await render(<EditorForm saved={PIXEL} on_save={on_save} />);
    await pick_and_crop(screen);

    await button(screen, "Cancel").click();

    await expect.element(button(screen, "Replace Banner")).toBeVisible();
    expect(await saved_image(screen, on_save)).toBe(PIXEL);
    expect(screen.getByText("The upload failed.").query()).toBeNull();
    expect(report_mock).not.toHaveBeenCalled();
  });

  test("a first picture can be taken back", async () => {
    upload_mock.mockResolvedValue(NEW_URL);
    const on_save = vi.fn();
    const screen = await render(<EditorForm on_save={on_save} />);
    await pick_and_crop(screen);

    await button(screen, "Remove Banner").click();

    await expect.element(empty_box(screen)).toHaveFocus();
    expect(await saved_image(screen, on_save)).toBe("");
  });

  test("a form that is saving disables Replace and Remove", async () => {
    const held = await render(<EditorForm saved={PIXEL} clearable disabled />);
    await expect.element(button(held, "Replace Banner")).toBeDisabled();
    await expect.element(button(held, "Remove Banner")).toBeDisabled();
  });

  test("a form that is saving takes Try again away", async () => {
    upload_mock.mockRejectedValue(new Error("offline"));
    const failed = await render(<EditorForm />);
    await pick_and_crop(failed);
    await expect.element(button(failed, "Try again")).toBeVisible();
    await failed.rerender(<EditorForm disabled />);
    await expect.element(button(failed, "Try again")).not.toBeInTheDocument();
  });

  test("Remove on a new picture goes back to the saved one, and focus stays in the field", async () => {
    upload_mock.mockResolvedValue(NEW_URL);
    const on_save = vi.fn();
    const screen = await render(<EditorForm saved={PIXEL} on_save={on_save} />);
    // a form that has to keep a picture offers no Remove on the saved one
    await expect.element(button(screen, "Replace Banner")).toBeVisible();
    expect(button(screen, "Remove Banner").query()).toBeNull();
    await pick_and_crop(screen);

    await button(screen, "Remove Banner").click();

    await expect.element(button(screen, "Replace Banner")).toHaveFocus();
    expect(shown(screen)).toBe(PIXEL);
    expect(await saved_image(screen, on_save)).toBe(PIXEL);
  });

  test("a form that can go without a picture lets the saved one be removed", async () => {
    const on_save = vi.fn();
    const screen = await render(
      <EditorForm saved={PIXEL} clearable on_save={on_save} />
    );

    await button(screen, "Remove Banner").click();

    await expect.element(empty_box(screen)).toHaveFocus();
    expect(await saved_image(screen, on_save)).toBe("");
  });

  test("a picture that no longer loads is named, and can be replaced", async () => {
    const screen = await render(
      <EditorForm saved="/gone/river-0123456789abcdef.png" />
    );

    await expect.element(screen.getByText("river.png")).toBeVisible();
    await expect.element(button(screen, "Replace Banner")).toBeEnabled();
    expect(shown(screen)).toBeUndefined();
  });

  test("the empty field says what it takes and the best size to bring", async () => {
    const screen = await render(<EditorForm />);
    await expect
      .element(empty_box(screen))
      .toHaveAccessibleDescription(
        /JPEG or PNG.*Up to 5 MB.*Best at 1584 × 396 px/
      );
  });

  test("a save with no picture goes to the field, ahead of an invalid one below", async () => {
    const screen = await render(<EditorForm required tall />);

    await button(screen, "Save").click();

    await expect.element(empty_box(screen)).toHaveFocus();
    await expect
      .element(empty_box(screen))
      .toHaveAccessibleDescription(/^required/);
    await expect
      .element(screen.getByText("Banner", { exact: true }))
      .toBeInViewport();
  });
});
