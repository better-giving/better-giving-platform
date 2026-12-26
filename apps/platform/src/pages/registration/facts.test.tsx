import { createRoutesStub } from "react-router";
import { describe, expect, test } from "vitest";
import { render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";
import type { IReg } from "@/reg";
import { Facts } from "./facts";

const RID = "0f8fad5b-d9cb-469f-a165-70867728950e";

const facts = (reg: Partial<IReg>) => {
  const Stub = createRoutesStub([
    {
      path: "/register/:reg_id/5",
      Component: () => <Facts reg={{ id: RID, ...reg } as IReg} />,
    },
  ]);
  return render(<Stub initialEntries={[`/register/${RID}/5`]} />);
};

type Screen = Awaited<ReturnType<typeof facts>>;

/** the value beside a label */
const value_of = (screen: Screen, label: string) =>
  screen.getByText(label, { exact: true }).element().closest("dt")!
    .nextElementSibling!;

describe("Facts", () => {
  // the rejection mail asks for the application to be put right and resubmitted
  test("offers a rejected application the identity form", async () => {
    const screen = await facts({ status: "04", o_type: "501c3" });

    await expect
      .element(screen.getByRole("link", { name: "Change organization type" }))
      .toHaveAttribute("href", `/register/${RID}/identity`);
  });

  test("shows a U.S. applicant's EIN the way the IRS writes it", async () => {
    const screen = await facts({
      status: "01",
      o_type: "501c3",
      o_ein: "094417263",
    });

    await expect.element(screen.getByText("09-4417263")).toBeVisible();
    expect(screen.getByText("Country").query()).toBeNull();
  });

  test("shows an international applicant's country and uppercase number", async () => {
    const screen = await facts({
      status: "01",
      o_type: "other",
      o_hq_country: "Cambodia",
      o_registration_number: "cg072152017",
    });

    await expect.element(screen.getByText("Cambodia")).toBeVisible();
    expect(value_of(screen, "Registration number").textContent).toBe(
      "CG072152017"
    );
    expect(screen.getByText("EIN").query()).toBeNull();
  });

  test("a row with no type says so and can be corrected", async () => {
    const screen = await facts({ status: "01" });

    await expect.element(screen.getByText("Not set")).toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: "Change organization type" }))
      .toBeVisible();
  });

  test.each<[NonNullable<IReg["o_type"]>, string, string[]]>([
    ["501c3", "U.S. 501(c)(3) nonprofit", ["EIN"]],
    [
      "other",
      "Organization based outside the U.S.",
      ["Country", "Registration number"],
    ],
  ])(
    "a %s row leaves out what it doesn't have",
    async (o_type, type, labels) => {
      const screen = await facts({ status: "01", o_type });

      await expect.element(screen.getByText(type)).toBeVisible();
      for (const label of labels) {
        expect(screen.getByText(label, { exact: true }).query()).toBeNull();
      }
    }
  );

  test("asks a U.S. applicant filed as international for their type", async () => {
    const screen = await facts({
      status: "01",
      o_type: "other",
      o_hq_country: "United States",
      o_registration_number: "abc123",
    });

    await expect
      .element(
        screen.getByRole("link", { name: "Choose your organization type" })
      )
      .toHaveAttribute("href", `/register/${RID}/identity`);
    expect(value_of(screen, "Country").textContent).toBe("United States");
    expect(screen.getByText("Registration number").query()).toBeNull();
  });

  test("gives the reference, and says what it's for on focus", async () => {
    const screen = await facts({ status: "01", o_type: "501c3" });

    await expect.element(screen.getByText(RID)).toBeVisible();
    const help = screen.getByRole("button", { name: "What is this?" });
    // read out with the tip closed too
    await expect
      .element(help)
      .toHaveAccessibleDescription(
        "Enter this reference on the registration page to resume your application."
      );
    // past Change
    await userEvent.tab();
    await userEvent.tab();
    await expect.element(help).toHaveFocus();
    await expect
      .element(screen.getByRole("tooltip"))
      .toHaveTextContent(
        "Enter this reference on the registration page to resume your application."
      );
  });
});
