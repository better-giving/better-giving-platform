import { createRoutesStub } from "react-router";
import { expect, test } from "vitest";
import { render } from "vitest-browser-react";
import TermsNonprofits from "#/routes/_app.terms-of-use-npo/route";
import TermsDonors from "#/routes/_app.terms-of-use/route";

const text_of = async (page: () => React.ReactNode) => {
  const Stub = createRoutesStub([{ path: "/", Component: page }]);
  const screen = await render(<Stub />);
  return screen.container.textContent ?? "";
};

test("donors and nonprofits are promised the same grant schedule and default allocation", async () => {
  const pages = [await text_of(TermsNonprofits), await text_of(TermsDonors)];

  const schedules = pages.map(
    (t) => t.match(/Donations allocated for Grant are [^.]+\./)?.[0]
  );
  expect(schedules[0]).toBeDefined();
  expect(schedules[1]).toBe(schedules[0]);
  for (const t of pages)
    expect(t).toContain(
      "made in installments against an approved project budget"
    );

  const defaults = pages.map(
    (t) => t.match(/all donations are allocated to (\w+)\./)?.[1]
  );
  expect(defaults).toEqual(["Grant", "Grant"]);
});
