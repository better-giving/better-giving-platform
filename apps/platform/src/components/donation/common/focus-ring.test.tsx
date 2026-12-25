import type { CSSProperties } from "react";
import { describe, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";
import { ContinueBtn } from "./continue-btn";
import { CpfToggle } from "./cpf-toggle";
import { Frequency } from "./frequency";
import { TipField } from "./tip-field";

vi.mock("../context", () => ({
  use_donation: vi.fn().mockReturnValue({
    don: { base_url: "https://test.example.com" },
    don_set: vi.fn(),
  }),
}));

async function tab_to(part: Element) {
  for (let i = 0; i < 20 && document.activeElement !== part; i++) {
    await userEvent.tab();
  }
  expect(document.activeElement).toBe(part);
  // the switches' transition-colors eases outline-color too; the style read
  // starts it, so its animation exists to await before the ring is read
  void getComputedStyle(part).outlineColor;
  await Promise.all(part.getAnimations().map((a) => a.finished));
}

const ring = (el: Element) => {
  const s = getComputedStyle(el);
  return {
    style: s.outlineStyle,
    width: s.outlineWidth,
    color: s.outlineColor,
    offset: s.outlineOffset,
  };
};

describe("donation form controls under keyboard focus", () => {
  test("the tip switch, fee switch and frequency options ring like the tip radios", async () => {
    const screen = await render(
      <div id="donation-container">
        <TipField
          checked={false}
          checked_changed={() => {}}
          tip_format="10"
          tip_format_changed={() => {}}
          custom_tip={undefined}
          nudge={false}
        />
        <CpfToggle checked={false} checked_changed={() => {}} />
        <Frequency opts={undefined} value="one-time" onChange={() => {}} />
      </div>
    );

    const tip_switch = screen.getByRole("switch", {
      name: "Support free fundraising tools",
    });
    const tip_radio = screen.getByRole("radio", { name: "10%" });
    const fee_switch = screen.getByRole("switch", {
      name: "Cover 3rd party processing fees",
    });
    const freq_option = screen.getByRole("radio", { name: "Give once" });

    // document order, so each is one forward tab run from the last
    const rings = [];
    for (const part of [tip_switch, tip_radio, fee_switch, freq_option]) {
      await tab_to(part.element());
      rings.push(ring(part.element()));
    }

    const [switch_ring, radio_ring, fee_ring, freq_ring] = rings;
    expect(radio_ring).toMatchObject({ style: "solid", width: "2px" });
    expect(switch_ring).toEqual(radio_ring);
    expect(fee_ring).toEqual(radio_ring);
    expect(freq_ring).toEqual(radio_ring);
  });

  test("the donate button rings in the org's colour, as the fields around it do", async () => {
    const org = "rgb(200, 0, 100)";
    const screen = await render(
      <div
        id="donation-container"
        style={{ "--form-primary": org } as CSSProperties}
      >
        <input aria-label="Amount" className="outline-ring" />
        <ContinueBtn />
      </div>
    );

    await userEvent.tab();
    const field = screen.getByLabelText("Amount").element();
    await expect.element(screen.getByLabelText("Amount")).toHaveFocus();

    await userEvent.tab();
    const button = screen.getByRole("button", { name: "Continue" });
    await expect.element(button).toHaveFocus();
    expect(ring(button.element())).toMatchObject({
      style: "solid",
      color: org,
    });
    expect(ring(button.element()).color).toBe(
      getComputedStyle(field).outlineColor
    );
  });
});
