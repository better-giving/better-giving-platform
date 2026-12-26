import { createRoutesStub } from "react-router";
import { describe, expect, test } from "vitest";
import { render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";
import type { IReg, TStatus } from "@/reg";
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
  test.each<TStatus>(["01", "04"])(
    "offers a %s application the identity form",
    async (status) => {
      const screen = await facts({ status, o_type: "501c3" });

      await expect
        .element(screen.getByRole("link", { name: "Change organization type" }))
        .toHaveAttribute("href", `/register/${RID}/identity`);
    }
  );

  test.each<TStatus>(["02", "03"])(
    "keeps a %s application's identity closed",
    async (status) => {
      const screen = await facts({ status, o_type: "501c3" });

      await expect
        .element(screen.getByText("U.S. 501(c)(3) nonprofit"))
        .toBeVisible();
      expect(screen.getByRole("link").query()).toBeNull();
    }
  );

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

  test("leaves out what the row doesn't have", async () => {
    const screen = await facts({ status: "01" });

    await expect.element(screen.getByText("Not set")).toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: "Change organization type" }))
      .toBeVisible();
    for (const label of ["EIN", "Country", "Registration number"]) {
      expect(screen.getByText(label, { exact: true }).query()).toBeNull();
    }
  });

  test("asks a U.S. applicant filed as international for their type", async () => {
    const screen = await facts({
      status: "01",
      o_type: "other",
      o_hq_country: "United States",
    });

    await expect
      .element(
        screen.getByRole("link", { name: "Choose your organization type" })
      )
      .toHaveAttribute("href", `/register/${RID}/identity`);
    expect(value_of(screen, "Country").textContent).toBe("United States");
  });

  test("gives the reference, and says what it's for on focus", async () => {
    const screen = await facts({ status: "01", o_type: "501c3" });

    await expect.element(screen.getByText(RID)).toBeVisible();
    const help = screen.getByRole("button", { name: "What is this?" });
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
