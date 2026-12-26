import { Link, createRoutesStub } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";
import { layer_ready, settle_frames } from "#/__tests__/fixtures/layer-ready";
import type { HubspotCreateOptions } from "./hubspot-newsletter-embed";
import { NewsletterForm } from "./newsletter-form";

const EXPECTED_REGION = "eu1";
const EXPECTED_PORTAL_ID = "24900163";
const EXPECTED_FORM_ID = "6593339e-cc5d-4375-bd06-560a8c88879c";
const EXPECTED_CONSENT_FIELD = "LEGAL_CONSENT.subscription_type_118859752";

type StubMode =
  | "ready"
  | "ready-iframe"
  | "fetch-error"
  | "render-error"
  | "throw"
  | "manual";

interface HarnessMount {
  options: HubspotCreateOptions;
  form: HTMLFormElement;
  iframe: HTMLIFrameElement | null;
  email: HTMLInputElement;
  consent: HTMLInputElement;
  consent_box: HTMLDivElement;
  submit: HTMLInputElement;
  set_field_value: ReturnType<typeof vi.fn>;
  set_submit_text: ReturnType<typeof vi.fn>;
  /** what HubSpot's form could read as it was created */
  cookies: string;
  trigger_ready: () => void;
  trigger_fetch_error: () => void;
}

function build_form_markup(doc: Document): {
  form: HTMLFormElement;
  email: HTMLInputElement;
  consent: HTMLInputElement;
  consent_box: HTMLDivElement;
  submit: HTMLInputElement;
} {
  const form = doc.createElement("form");
  form.className = "hs-form hs-custom-style";
  form.innerHTML = `
    <div class="hs-form-field">
      <label for="hs-email">Please enter your email address to join our newsletter mailing list.<span class="hs-form-required">*</span></label>
      <div class="input"><input id="hs-email" name="email" type="email" class="hs-input" required /></div>
    </div>
    <div class="legal-consent-container">
      <label><input type="checkbox" name="${EXPECTED_CONSENT_FIELD}" /> I agree to receive newsletters from Better Giving</label>
    </div>
    <div class="hs_submit"><div class="actions"><input type="submit" class="hs-button" value="Submit" /></div></div>
  `;
  return {
    form,
    email: form.querySelector<HTMLInputElement>('input[name="email"]')!,
    consent: form.querySelector<HTMLInputElement>(
      `input[name="${EXPECTED_CONSENT_FIELD}"]`
    )!,
    consent_box: form.querySelector<HTMLDivElement>(
      ".legal-consent-container"
    )!,
    submit: form.querySelector<HTMLInputElement>('input[type="submit"]')!,
  };
}

/**
 * Installs a synthetic `window.hbspt.forms.create` that renders the published
 * HubSpot DOM structure (in-document or inside a same-origin iframe) so user
 * flows exercise the embed wiring without hitting HubSpot's network.
 */
function install_hubspot_stub(mode: StubMode = "ready") {
  const mounts: HarnessMount[] = [];
  let current_mode = mode;

  const create = vi.fn((options: HubspotCreateOptions) => {
    if (current_mode === "throw") {
      throw new Error("create threw synchronously");
    }

    const target = document.querySelector<HTMLElement>(options.target);
    const set_field_value = vi.fn();
    // Pure spy (no DOM side effect) so DOM fallback assertions remain independent
    const set_submit_text = vi.fn();

    let iframe: HTMLIFrameElement | null = null;
    let owner_doc: Document = document;
    if (current_mode === "ready-iframe" && target) {
      iframe = document.createElement("iframe");
      target.appendChild(iframe);
      owner_doc = iframe.contentDocument!;
    }

    const { form, email, consent, consent_box, submit } =
      build_form_markup(owner_doc);

    const mount_dom = () => {
      if (iframe?.contentDocument) {
        iframe.contentDocument.body.appendChild(form);
        // Simulate jQuery-wrapped `[HTMLFormElement]` from cross-realm iframe
        options.onFormReady?.({ 0: form, length: 1 });
      } else {
        target?.appendChild(form);
        options.onFormReady?.(form);
      }
    };

    const mount: HarnessMount = {
      options,
      form,
      iframe,
      email,
      consent,
      consent_box,
      submit,
      set_field_value,
      set_submit_text,
      cookies: document.cookie,
      trigger_ready: mount_dom,
      trigger_fetch_error: () =>
        options.onFormDefinitionFetchError?.(new Error("blocked")),
    };
    mounts.push(mount);

    if (current_mode !== "manual") {
      queueMicrotask(() => {
        if (current_mode === "fetch-error") {
          options.onFormDefinitionFetchError?.(new Error("blocked"));
          return;
        }
        if (current_mode === "render-error") {
          options.onRenderError?.(new Error("render failed"));
          return;
        }
        mount_dom();
      });
    }

    return {
      setFieldValue: set_field_value,
      setSubmitText: set_submit_text,
    };
  });

  vi.stubGlobal("hbspt", { forms: { create } });

  return {
    create,
    mounts,
    set_mode: (next: StubMode) => {
      current_mode = next;
    },
  };
}

const TRACKING_COOKIES = ["hubspotutk", "__hstc", "__hssc", "__hssrc"];

/** leaves the cookies HubSpot's tracking script sets on an ordinary page */
const track_earlier = (max_age = 60) => {
  for (const name of TRACKING_COOKIES) {
    // oxlint-disable-next-line unicorn/no-document-cookie -- the form reads these cookies
    document.cookie = `${name}=earlier-visit; path=/; max-age=${max_age}`;
  }
};

function make_stub() {
  return createRoutesStub([
    {
      path: "/about-us",
      Component: NewsletterForm,
      HydrateFallback: () => null,
    },
    {
      path: "/",
      Component: () => (
        <div>
          <Link to="/other">Go elsewhere</Link>
          <NewsletterForm />
        </div>
      ),
      HydrateFallback: () => null,
    },
    {
      path: "/other",
      Component: () => (
        <div>
          <p>Other page</p>
          <NewsletterForm />
        </div>
      ),
      HydrateFallback: () => null,
    },
  ]);
}

afterEach(() => {
  vi.unstubAllGlobals();
  track_earlier(0);
  delete window._hsq;
  for (const s of document.querySelectorAll("script[data-bg-hubspot-v2]")) {
    s.remove();
  }
});

describe("newsletter modal flow", () => {
  test("mounts HubSpot only on open, applies consent on submit, locks dialog while submitting, and confirms", async () => {
    const hs = install_hubspot_stub("ready");
    const Stub = make_stub();
    const screen = await render(<Stub />);

    expect(hs.create).not.toHaveBeenCalled();

    await screen
      .getByRole("button", { name: "Subscribe to our newsletter" })
      .click();

    await expect
      .element(screen.getByRole("heading", { name: "Stay in the loop" }))
      .toBeVisible();

    await vi.waitFor(() => {
      expect(hs.mounts).toHaveLength(1);
      expect(hs.mounts[0].email.placeholder).toBe("you@nonprofit.org");
    });

    const m = hs.mounts[0];
    expect(m.options.region).toBe(EXPECTED_REGION);
    expect(m.options.portalId).toBe(EXPECTED_PORTAL_ID);
    expect(m.options.formId).toBe(EXPECTED_FORM_ID);

    // Consent checkbox is hidden from visitors, removed from tab order, and set true
    expect(m.consent_box.getAttribute("aria-hidden")).toBe("true");
    expect(m.consent_box.style.display).toBe("none");
    expect(m.consent.tabIndex).toBe(-1);
    expect(m.consent.checked).toBe(true);
    expect(m.set_field_value).toHaveBeenCalledWith(
      EXPECTED_CONSENT_FIELD,
      true
    );

    // Re-asserts consent on native submit and onBeforeFormSubmit if cleared
    m.consent.checked = false;
    m.set_field_value.mockClear();
    m.form.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(m.consent.checked).toBe(true);
    expect(m.set_field_value).toHaveBeenCalledWith(
      EXPECTED_CONSENT_FIELD,
      true
    );

    m.consent.checked = false;
    m.set_field_value.mockClear();
    m.options.onBeforeFormSubmit?.(m.form);
    expect(m.consent.checked).toBe(true);
    expect(m.set_field_value).toHaveBeenCalledWith(
      EXPECTED_CONSENT_FIELD,
      true
    );

    // Privacy notice links to /privacy-policy in a new tab so typed email stays intact
    const privacy = screen.getByRole("link", { name: "Privacy Policy" });
    await expect.element(privacy).toBeVisible();
    await expect.element(privacy).toHaveAttribute("href", "/privacy-policy");
    await expect.element(privacy).toHaveAttribute("target", "_blank");
    await expect.element(privacy).toHaveAttribute("rel", "noopener noreferrer");

    // Submitting locks controls, updates both API and DOM submit label, and holds Escape/backdrop
    await layer_ready();
    m.email.value = "ops@nonprofit.org";
    m.options.onFormSubmit?.(m.form);

    await vi.waitFor(() => {
      expect(m.form.getAttribute("aria-busy")).toBe("true");
      expect(m.submit.getAttribute("aria-disabled")).toBe("true");
      expect(m.submit.value).toBe("Submitting...");
      expect(m.set_submit_text).toHaveBeenCalledWith("Submitting...");
      expect(m.email.readOnly).toBe(true);
    });
    await expect
      .element(screen.getByRole("button", { name: "Close" }))
      .toBeDisabled();

    await userEvent.keyboard("{Escape}");
    document
      .querySelector<HTMLElement>('[data-part="backdrop"]')
      ?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    await settle_frames();
    await expect.element(screen.getByRole("dialog")).toBeVisible();

    // Duplicate native submit while in flight is cancelled and stops later listeners
    const downstream = vi.fn();
    m.form.addEventListener("submit", downstream);
    const dup = new Event("submit", { cancelable: true });
    m.form.dispatchEvent(dup);
    expect(dup.defaultPrevented).toBe(true);
    expect(downstream).not.toHaveBeenCalled();

    // Provider confirmation swaps to the plain Confirmed view (no heading, no Done button)
    m.options.onFormSubmitted?.(m.form);

    await expect.element(screen.getByText("You’re subscribed")).toBeVisible();
    await expect
      .element(
        screen.getByText(
          "Future Better Giving newsletters will arrive in your inbox. You can unsubscribe anytime from any email."
        )
      )
      .toBeVisible();
    await expect
      .element(screen.getByRole("heading", { name: "Stay in the loop" }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Done" }))
      .not.toBeInTheDocument();
  });

  test("injects Platform iframe stylesheet across same-origin iframe boundary", async () => {
    const hs = install_hubspot_stub("ready-iframe");
    const Stub = make_stub();
    const screen = await render(<Stub />);

    await screen
      .getByRole("button", { name: "Subscribe to our newsletter" })
      .click();

    await vi.waitFor(() => {
      expect(hs.mounts).toHaveLength(1);
      expect(hs.mounts[0].email.placeholder).toBe("you@nonprofit.org");
    });

    const m = hs.mounts[0];
    const injected =
      m.iframe?.contentDocument?.head.querySelector<HTMLStyleElement>(
        "style[data-bg-newsletter-style]"
      );
    expect(injected).not.toBeNull();
    expect(injected?.textContent).toContain("form.hs-form.hs-custom-style");
    expect(injected?.textContent).toContain(".legal-consent-container");
    expect(m.consent.checked).toBe(true);
  });

  test("preserves entered email on validation or submission failure and allows retry to confirmation", async () => {
    const hs = install_hubspot_stub("ready");
    const Stub = make_stub();
    const screen = await render(<Stub />);

    await screen
      .getByRole("button", { name: "Subscribe to our newsletter" })
      .click();
    await vi.waitFor(() => {
      expect(hs.mounts).toHaveLength(1);
      expect(hs.mounts[0].email.placeholder).toBe("you@nonprofit.org");
    });

    const m = hs.mounts[0];
    m.email.value = "director@harborfoodbank.org";

    // Validation failure unlocks controls without losing the typed email
    m.options.onFormSubmit?.(m.form);
    m.options.onFormFailedValidation?.(m.form);
    await vi.waitFor(() => {
      expect(m.form.hasAttribute("aria-busy")).toBe(false);
      expect(m.submit.hasAttribute("aria-disabled")).toBe(false);
      expect(m.submit.value).toBe("Submit");
      expect(m.set_submit_text).toHaveBeenLastCalledWith("Submit");
      expect(m.email.readOnly).toBe(false);
      expect(m.email.value).toBe("director@harborfoodbank.org");
    });

    // Submission failure shows the recovery banner and preserves email
    m.options.onFormSubmit?.(m.form);
    m.options.onFormError?.(new Error("network"));

    await expect
      .element(
        screen.getByText(
          "Unable to subscribe right now. Check your connection and try again."
        )
      )
      .toBeVisible();
    expect(m.form.hasAttribute("aria-busy")).toBe(false);
    expect(m.email.readOnly).toBe(false);
    expect(m.email.value).toBe("director@harborfoodbank.org");
    expect(m.submit.hasAttribute("aria-disabled")).toBe(false);
    expect(m.submit.value).toBe("Submit");

    // Retrying clears the alert and confirms on provider success
    m.options.onFormSubmit?.(m.form);
    await expect
      .element(
        screen.getByText(
          "Unable to subscribe right now. Check your connection and try again."
        )
      )
      .not.toBeInTheDocument();

    m.options.onFormSubmitted?.(m.form);
    await expect.element(screen.getByText("You’re subscribed")).toBeVisible();
  });

  test.each(["fetch-error", "render-error", "throw"] as const)(
    "shows blocked recovery on %s and retries cleanly",
    async (failure_mode) => {
      const hs = install_hubspot_stub(failure_mode);
      const Stub = make_stub();
      const screen = await render(<Stub />);

      await screen
        .getByRole("button", { name: "Subscribe to our newsletter" })
        .click();

      await expect
        .element(screen.getByText("Newsletter form could not load"))
        .toBeVisible();
      await expect
        .element(screen.getByRole("heading", { name: "Stay in the loop" }))
        .not.toBeInTheDocument();

      hs.set_mode("ready");
      const retry = screen.getByRole("button", { name: "Retry loading form" });
      (retry.element() as HTMLElement).click();

      await expect
        .element(screen.getByRole("heading", { name: "Stay in the loop" }))
        .toBeVisible();
      await vi.waitFor(() => {
        const latest = hs.mounts.at(-1);
        expect(latest?.email.placeholder).toBe("you@nonprofit.org");
      });
    }
  );

  test("handles blocked script tag, cleans it up, and loads a fresh script on retry", async () => {
    vi.stubGlobal("hbspt", undefined);
    const appended_srcs: string[] = [];
    const real_append = document.head.appendChild.bind(document.head);
    vi.spyOn(document.head, "appendChild").mockImplementation(
      <T extends Node>(node: T): T => {
        if (
          node instanceof HTMLScriptElement &&
          node.hasAttribute("data-bg-hubspot-v2")
        ) {
          appended_srcs.push(node.src);
          // Neutralize real network load in Chromium so error/load events stay deterministic
          node.removeAttribute("src");
        }
        return real_append(node);
      }
    );

    const Stub = make_stub();
    const screen = await render(<Stub />);

    await screen
      .getByRole("button", { name: "Subscribe to our newsletter" })
      .click();

    let first_script: HTMLScriptElement | null = null;
    await vi.waitFor(() => {
      first_script = document.querySelector<HTMLScriptElement>(
        "script[data-bg-hubspot-v2]"
      );
      expect(first_script).not.toBeNull();
    });
    expect(appended_srcs).toEqual([
      "https://js-eu1.hsforms.net/forms/embed/v2.js",
    ]);

    // Simulate tracker blocker rejecting the script request
    first_script!.onerror?.(new Event("error"));

    await expect
      .element(screen.getByText("Newsletter form could not load"))
      .toBeVisible();
    expect(document.querySelector("script[data-bg-hubspot-v2]")).toBeNull();

    // Retry appends a fresh script tag; missing global on load also falls back cleanly
    (
      screen
        .getByRole("button", { name: "Retry loading form" })
        .element() as HTMLElement
    ).click();

    let second_script: HTMLScriptElement | null = null;
    await vi.waitFor(() => {
      second_script = document.querySelector<HTMLScriptElement>(
        "script[data-bg-hubspot-v2]"
      );
      expect(second_script).not.toBeNull();
    });

    second_script!.onload?.(new Event("load"));
    await expect
      .element(screen.getByText("Newsletter form could not load"))
      .toBeVisible();
    expect(document.querySelector("script[data-bg-hubspot-v2]")).toBeNull();

    // Final retry succeeds once the script populates window.hbspt
    (
      screen
        .getByRole("button", { name: "Retry loading form" })
        .element() as HTMLElement
    ).click();

    let third_script: HTMLScriptElement | null = null;
    await vi.waitFor(() => {
      third_script = document.querySelector<HTMLScriptElement>(
        "script[data-bg-hubspot-v2]"
      );
      expect(third_script).not.toBeNull();
    });

    const hs = install_hubspot_stub("ready");
    third_script!.onload?.(new Event("load"));

    await vi.waitFor(() => {
      expect(hs.mounts).toHaveLength(1);
      expect(hs.mounts[0].email.placeholder).toBe("you@nonprofit.org");
    });
  });

  test("ignores stale callbacks after mid-load close and never duplicates forms across reopen or navigation", async () => {
    const hs = install_hubspot_stub("manual");
    const Stub = make_stub();
    const screen = await render(<Stub />);

    await screen
      .getByRole("button", { name: "Subscribe to our newsletter" })
      .click();
    await vi.waitFor(() => expect(hs.mounts).toHaveLength(1));

    // Close while still loading, then fire stale callbacks -> dialog stays closed
    (
      screen.getByRole("button", { name: "Close" }).element() as HTMLElement
    ).click();
    await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
    hs.mounts[0].trigger_fetch_error();
    hs.mounts[0].trigger_ready();
    await settle_frames();
    await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();

    // Reopen in ready mode -> exactly one form mounted
    hs.set_mode("ready");
    await screen
      .getByRole("button", { name: "Subscribe to our newsletter" })
      .click();
    await vi.waitFor(() => {
      expect(hs.mounts).toHaveLength(2);
      expect(document.querySelectorAll("form.hs-form")).toHaveLength(1);
    });

    // Navigating while open closes the modal and removes the form cleanly
    const nav_link =
      document.querySelector<HTMLAnchorElement>('a[href="/other"]');
    expect(nav_link).not.toBeNull();
    nav_link?.click();
    await expect.element(screen.getByText("Other page")).toBeVisible();
    await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
    expect(document.querySelectorAll("form.hs-form")).toHaveLength(0);
  });

  test("keeps the modal open while a body-appended reCAPTCHA challenge is active and restores Escape afterward", async () => {
    const hs = install_hubspot_stub("ready");
    const Stub = make_stub();
    const screen = await render(<Stub />);

    await screen
      .getByRole("button", { name: "Subscribe to our newsletter" })
      .click();
    await vi.waitFor(() => {
      expect(hs.mounts).toHaveLength(1);
      expect(hs.mounts[0].email.placeholder).toBe("you@nonprofit.org");
    });
    await layer_ready();

    const challenge_wrap = document.createElement("div");
    const challenge_frame = document.createElement("iframe");
    challenge_frame.title = "recaptcha challenge expires in two minutes";
    challenge_wrap.appendChild(challenge_frame);
    document.body.appendChild(challenge_wrap);

    try {
      await vi.waitFor(() => {
        expect(challenge_wrap.style.pointerEvents).toBe("auto");
      });

      await userEvent.keyboard("{Escape}");
      await settle_frames();
      await expect.element(screen.getByRole("dialog")).toBeVisible();

      // Google starts hiding the wrapper with a 0.3s transition (inline opacity: 0
      // before computed opacity reaches 0) -> immediately resets pointerEvents and restores Escape
      challenge_wrap.style.transition = "opacity 300ms linear";
      challenge_wrap.style.opacity = "0";
      await vi.waitFor(() => {
        expect(challenge_wrap.style.pointerEvents).toBe("");
      });
      await userEvent.keyboard("{Escape}");
      await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
    } finally {
      challenge_wrap.remove();
    }
  });

  test("on a donation page, hides HubSpot's tracking cookies from the form and leaves nothing for its tracking script", async () => {
    const hs = install_hubspot_stub("ready");
    track_earlier();
    const Stub = make_stub();
    const screen = await render(<Stub initialEntries={["/about-us"]} />);
    await screen
      .getByRole("button", { name: "Subscribe to our newsletter" })
      .click();
    await vi.waitFor(() => {
      expect(hs.mounts[0]?.email.placeholder).toBe("you@nonprofit.org");
    });
    expect(hs.mounts[0].cookies).not.toContain("earlier-visit");

    window._hsq = [["trackFormView", EXPECTED_FORM_ID]];
    await layer_ready();
    await userEvent.keyboard("{Escape}");
    await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
    expect(window._hsq).toBeUndefined();
  });

  test("on an ordinary page, leaves HubSpot's tracking as the visitor accepted it", async () => {
    const hs = install_hubspot_stub("ready");
    track_earlier();
    const Stub = make_stub();
    const screen = await render(<Stub />);
    await screen
      .getByRole("button", { name: "Subscribe to our newsletter" })
      .click();
    await vi.waitFor(() => {
      expect(hs.mounts[0]?.email.placeholder).toBe("you@nonprofit.org");
    });
    for (const name of TRACKING_COOKIES) {
      expect(hs.mounts[0].cookies).toContain(`${name}=earlier-visit`);
    }

    const queue = [["trackFormView", EXPECTED_FORM_ID]];
    window._hsq = queue;
    await layer_ready();
    await userEvent.keyboard("{Escape}");
    await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
    expect(window._hsq).toBe(queue);
  });
});
