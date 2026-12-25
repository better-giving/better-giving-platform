import { useState } from "react";
import { describe, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";
import type { TTipFormat } from "../types";
import { TipField } from "./tip-field";

vi.mock("../context", () => ({
  use_donation: vi.fn().mockReturnValue({
    don: { base_url: "https://test.example.com" },
    don_set: vi.fn(),
  }),
}));

describe("tip field", () => {
  test("the icon-only custom option is named, and picking it asks for a custom tip", async () => {
    const tip_format_changed = vi.fn();
    const screen = await render(
      <TipField
        checked
        checked_changed={() => {}}
        tip_format="10"
        tip_format_changed={tip_format_changed}
        custom_tip={undefined}
        nudge={false}
      />
    );

    const custom = screen.getByRole("radio", {
      name: "Custom amount",
      exact: true,
    });
    await expect.element(custom).not.toBeChecked();
    await custom.click({ force: true });
    expect(tip_format_changed).toHaveBeenCalledWith("custom");
  });

  test("from the keyboard, the switch turns the tip on and the arrows pick a percent", async () => {
    // the pairing the form keeps: off is "none", on starts at 15%
    function Held() {
      const [format, set_format] = useState<TTipFormat>("none");
      return (
        <TipField
          checked={format !== "none"}
          checked_changed={(on) => set_format(on ? "15" : "none")}
          tip_format={format}
          tip_format_changed={set_format}
          custom_tip={undefined}
          nudge={false}
        />
      );
    }
    const screen = await render(<Held />);
    const tip = screen.getByRole("switch", {
      name: "Support free fundraising tools",
    });
    const pct = (name: string) => screen.getByRole("radio", { name });

    // with the tip off no percent is picked, and Tab still reaches them
    await userEvent.tab();
    await expect.element(tip).toHaveFocus();
    await userEvent.tab();
    await expect.element(pct("10%")).toHaveFocus();
    await expect.element(tip).not.toBeChecked();

    await userEvent.tab({ shift: true });
    await userEvent.keyboard(" ");
    await expect.element(tip).toBeChecked();
    await expect.element(pct("15%")).toBeChecked();

    await userEvent.tab();
    await expect.element(pct("15%")).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(pct("20%")).toBeChecked();
    await expect.element(pct("20%")).toHaveFocus();
  });
});
