import { type ReactNode, useState } from "react";
import { expect, test } from "vitest";
import { render } from "vitest-browser-react";
import { DateField } from "../date-field";
import { RadioTiles } from "../radio-tiles";
import { Combo } from "../select/combo";
import { MultiCombo } from "../select/multi-combo";
import { Select } from "../select/select";
import { FloatingField, FloatingInput } from "./floating-field";
import { Fieldset } from "./form";
import { PasswordInput } from "./password-input";

const noop = () => {};

// UI SDK disables a part itself while its fieldset is disabled, and takes that
// back a moment after the fieldset is enabled again. `Fieldset` hands focus
// back before then, and a form focuses its first wrong field: both would miss
// a control that is still disabled.
test.each<[string, "combobox" | "spinbutton" | "radio" | "textbox", ReactNode]>(
  [
    [
      "Select",
      "combobox",
      <Select
        key="s"
        label="Field"
        value="a"
        options={["a", "b"]}
        option_disp={(o) => o}
        onChange={noop}
      />,
    ],
    [
      "Combo",
      "combobox",
      <Combo
        key="c"
        label="Field"
        value="a"
        options={["a", "b"]}
        on_change={noop}
      />,
    ],
    [
      "MultiCombo",
      "combobox",
      <MultiCombo
        key="m"
        label="Field"
        values={["a"]}
        options={["a", "b"]}
        on_change={noop}
      />,
    ],
    [
      "DateField",
      "spinbutton",
      <DateField key="d" label="Field" value="2026-03-14" onChange={noop} />,
    ],
    [
      "RadioTiles",
      "radio",
      <RadioTiles
        key="r"
        label="Field"
        value="a"
        items={[{ value: "a", label: "A" }]}
      />,
    ],
    [
      "FloatingField",
      "textbox",
      <FloatingField key="f" label="Field" input={<FloatingInput />} />,
    ],
    ["PasswordInput", "textbox", <PasswordInput key="p" label="Field" />],
  ]
)(
  "%s takes focus back as its fieldset is enabled",
  async (_, role, control) => {
    function Host() {
      const [busy, set_busy] = useState(false);
      return (
        <>
          <button type="button" onClick={() => set_busy((b) => !b)}>
            Switch
          </button>
          <Fieldset disabled={busy}>{control}</Fieldset>
        </>
      );
    }
    const screen = await render(<Host />);
    const press = () =>
      (
        screen.getByRole("button", { name: "Switch" }).element() as HTMLElement
      ).click();
    const field = () =>
      (role === "textbox"
        ? screen.getByLabelText("Field", { exact: true }).first()
        : screen.getByRole(role).first()
      ).element() as HTMLElement;

    field().focus();
    expect(document.activeElement).toBe(field());

    press();
    await expect.poll(() => field().matches(":disabled")).toBe(true);
    await expect.poll(() => document.activeElement).toBe(document.body);

    press();
    await expect.poll(() => document.activeElement).toBe(field());
  }
);

test("a required control's label draws the star", async () => {
  const star = (el: Element) => getComputedStyle(el, "::after").content;
  const screen = await render(
    <>
      <Combo
        label="Country"
        value="a"
        options={["a"]}
        on_change={noop}
        required
      />
      <MultiCombo
        label="Causes"
        values={["a"]}
        options={["a"]}
        on_change={noop}
        required
      />
      <FloatingField label="First name" input={<FloatingInput />} required />
      <Combo label="Region" value="a" options={["a"]} on_change={noop} />
    </>
  );
  for (const name of ["Country", "Causes", "First name"])
    expect(star(screen.getByText(name).element()), name).toContain("*");
  expect(star(screen.getByText("Region").element())).toBe("none");
});
