import { ADDRESS, EIN, LEGAL_NAME } from "@better-giving/brand";
import { HttpResponse, http } from "msw";
import { afterEach, describe, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { mailto_fields } from "#/__tests__/fixtures/mailto";
import { TurnstileProvider } from "#/components/turnstile";
import { mswWorker } from "#/setup-tests-browser";
import { emails } from "@/constants/common";
import { base_url } from "@/constants/env";
import type { IraQcdDonationDetails } from "../types";
import { IraQcdCheckout } from "./ira-qcd";

const PROFILE_URL = "https://test.example.com/org/20";

const don_mock = vi.hoisted(() => ({
  recipient: { id: "20", name: "Boys & Girls Club #7 (100% volunteer)" },
  source: "bg-marketplace",
  mode: "live",
  config: null as {
    campaign_name?: string;
    campaign_url?: string;
  } | null,
  base_url: "https://test.example.com",
}));
const don_set_mock = vi.hoisted(() => vi.fn());
vi.mock("../context", () => ({
  use_donation: vi
    .fn()
    .mockReturnValue({ don: don_mock, don_set: don_set_mock }),
}));
const NAME = don_mock.recipient.name;

// 100 + a 10% tip → the custodian is asked for $110.00
const fv: IraQcdDonationDetails = {
  amount: "100",
  tip: "",
  tip_format: "10",
  custodian: "Fidelity",
};

describe("ira qcd checkout", () => {
  afterEach(() => {
    don_mock.recipient.name = NAME;
    don_mock.config = null;
    window.turnstile = undefined;
  });

  test("a recipient named with &, # and % reaches the custodian email whole", async () => {
    const screen = await render(<IraQcdCheckout {...fv} />);

    const email = screen.getByRole("link", { name: /generate email/i });
    await expect.element(email).toHaveAttribute("href");
    const fields = mailto_fields((email.element() as HTMLAnchorElement).href);

    expect(fields.get("subject")).toBe(
      `IRA charitable donation to Better Giving supporting ${NAME}`
    );
    expect(fields.get("body")?.split("\r\n")).toEqual(
      expect.arrayContaining([
        `I would like to request a Qualified Charitable Distribution (QCD) from my IRA to support ${NAME} (${PROFILE_URL}).`,
        `Payee name: ${LEGAL_NAME}`,
        `EIN: ${EIN}`,
        `Mailing address: ${ADDRESS}`,
        `Reference: ${NAME} (${PROFILE_URL})`,
        "Amount: $110.00",
        "Thank you.",
      ])
    );
    expect(fields.get("cc")).toBe(emails.hi);
  });

  test("a campaign stays on the transfer line and the nonprofit stays in the terms", async () => {
    don_mock.recipient.name = "Harbor Nonprofit Inc.";
    don_mock.config = {
      campaign_name: "Winter Drive",
      campaign_url: "https://test.example.com/org/harbor/winter",
    };
    const screen = await render(<IraQcdCheckout {...fv} />);

    const reference = screen.getByText("Reference:", { exact: true });
    expect(
      (reference.element() as HTMLElement).parentElement?.textContent
    ).toContain("Winter Drive");
    const project = screen.getByText("Project URL:", { exact: true });
    expect(
      (project.element() as HTMLElement).parentElement?.textContent
    ).toContain("/org/harbor/winter");
    const terms = screen.getByText(/as a recommendation for Harbor Nonprofit/);
    await expect.element(terms).toBeVisible();
    await expect
      .element(terms)
      .toMatchTextContent(
        "100% of your donation is tax-deductible to the extent allowed by US law. Your donation is made to Better Giving, a US 501(c)(3) charity, as a recommendation for Harbor Nonprofit Inc. Better Giving makes the final decision and may grant it to another eligible charity."
      );
    await expect
      .element(terms.getByRole("link", { name: "Terms of Service" }))
      .toHaveAttribute("href", `${base_url}/terms-of-use/`);
    await expect
      .element(terms.getByRole("link", { name: "Privacy Policy" }))
      .toHaveAttribute("href", `${base_url}/privacy-policy/`);
  });

  const refuse = (body: object) =>
    mswWorker.use(
      http.post("*/api/donation-notifications", () =>
        HttpResponse.json(body, { status: 400 })
      )
    );
  const notify = (screen: Awaited<ReturnType<typeof render>>) =>
    screen
      .getByRole("button", { name: /i've submitted my ira request/i })
      .click();

  test("a custodian the server refuses says why, and Edit custodian goes back to the form", async () => {
    const reason = "Enter the firm's name, not a web address";
    refuse({ ok: false, errors: { custodian: reason } });
    const screen = await render(<IraQcdCheckout {...fv} />);

    await notify(screen);
    const edit = screen.getByRole("button", { name: "Edit custodian" });
    await expect.element(edit).toHaveFocus();
    await expect
      .element(screen.getByText(`IRA provider / custodian: ${reason}`))
      .toBeVisible();
    expect(screen.getByText(/something went wrong/i).query()).toBeNull();

    await edit.click();
    const set = don_set_mock.mock.calls.at(-1)?.[0];
    expect(set({ ...don_mock, method: "ira_qcd" })).toMatchObject({
      ira_qcd: { step: "form", fv },
    });
  });

  test("a refusal naming no field keeps the generic error", async () => {
    refuse({ ok: false });
    const screen = await render(<IraQcdCheckout {...fv} />);

    await notify(screen);
    await expect
      .element(screen.getByText(/something went wrong/i))
      .toBeVisible();
    expect(
      screen.getByRole("button", { name: "Edit custodian" }).query()
    ).toBeNull();
  });

  test("a 403 security check refusal shows an alert, resets Turnstile, and retries with the fresh token", async () => {
    let cb: ((t: string) => void) | undefined;
    let seq = 0;
    const reset = vi.fn(() => cb?.(`tok_${++seq}`));
    window.turnstile = {
      render: vi.fn((_el, opts) => {
        cb = opts.callback;
        cb?.(`tok_${++seq}`);
        return "w-ira";
      }),
      reset,
      remove: vi.fn(),
    };

    const received_tokens: string[] = [];
    mswWorker.use(
      http.post("*/api/donation-notifications", async ({ request }) => {
        const body = (await request.json()) as { turnstile_token?: string };
        received_tokens.push(body.turnstile_token ?? "");
        return received_tokens.length === 1
          ? HttpResponse.json(
              { ok: false, error: "Security check failed. Try again." },
              { status: 403 }
            )
          : HttpResponse.json({ ok: true }, { status: 200 });
      })
    );

    const screen = await render(
      <TurnstileProvider site_key="0xTEST">
        <IraQcdCheckout {...fv} />
      </TurnstileProvider>
    );
    await vi.waitFor(() => expect(seq).toBe(1));
    expect(window.turnstile.render).toHaveBeenCalledWith(
      expect.any(HTMLElement),
      expect.objectContaining({ action: "donation-notification" })
    );
    await notify(screen);

    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Security check failed. Try again.");
    await vi.waitFor(() => expect(reset).toHaveBeenCalledWith("w-ira"));
    const retry = screen.getByRole("button", {
      name: /i've submitted my ira request/i,
    });
    await expect.element(retry).toBeEnabled();

    await retry.click();
    await expect
      .element(screen.getByText(/thanks! we'll look out for it/i))
      .toBeVisible();
    expect(received_tokens).toEqual(["tok_1", "tok_2"]);
  });
});
