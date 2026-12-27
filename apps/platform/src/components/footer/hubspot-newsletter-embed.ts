export const HUBSPOT_NEWSLETTER = {
  region: "eu1",
  portal_id: "24900163",
  form_id: "6593339e-cc5d-4375-bd06-560a8c88879c",
  consent_field: "LEGAL_CONSENT.subscription_type_118859752",
  script_src: "https://js-eu1.hsforms.net/forms/embed/v2.js",
} as const;

const DEFAULT_LOAD_TIMEOUT_MS = 10_000;
const DEFAULT_SUBMIT_TIMEOUT_MS = 15_000;
const EMAIL_PLACEHOLDER = "you@nonprofit.org";
const SUBMIT_LABEL = "Submit";
const SUBMITTING_LABEL = "Submitting...";
const STYLE_ATTR = "data-bg-newsletter-style";
const SCRIPT_ATTR = "data-bg-hubspot-v2";

export interface HubspotFormInstance {
  setFieldValue?: (name: string, value: unknown) => void;
  setSubmitText?: (text: string) => void;
}

export interface HubspotCreateOptions {
  region: string;
  portalId: string;
  formId: string;
  target: string;
  formInstanceId?: string;
  css?: string;
  translations?: Record<string, Record<string, unknown>>;
  onFormReady?: (form: unknown) => void;
  onBeforeFormSubmit?: (form: unknown) => void;
  onFormSubmit?: (form: unknown) => void;
  onFormSubmitted?: (form: unknown) => void;
  onFormFailedValidation?: (form: unknown) => void;
  onFormError?: (error?: unknown) => void;
  onFormDefinitionFetchError?: (error?: unknown) => void;
  onRenderError?: (error?: unknown) => void;
}

export interface HubspotFormsApi {
  create: (options: HubspotCreateOptions) => HubspotFormInstance | undefined;
}

declare global {
  interface Window {
    hbspt?: {
      forms?: HubspotFormsApi;
    };
    /** calls waiting for HubSpot's tracking script, which runs them when it starts */
    _hsq?: unknown;
  }
}

export interface HubspotMountCallbacks {
  on_ready: () => void;
  on_submitting: () => void;
  on_submitted: () => void;
  on_validation_failed: () => void;
  on_failed: () => void;
  on_blocked: () => void;
}

let in_flight: Promise<HubspotFormsApi> | null = null;
let instance_seq = 0;

/**
 * Loads HubSpot's v2 forms script once and deduplicates concurrent callers.
 * Failures and timeouts clear the cached promise and remove the broken tag so
 * "Retry loading form" can attempt a fresh load.
 */
export function load_hubspot_v2(
  timeout_ms = DEFAULT_LOAD_TIMEOUT_MS
): Promise<HubspotFormsApi> {
  if (window.hbspt?.forms?.create) {
    return Promise.resolve(window.hbspt.forms);
  }
  if (in_flight) return in_flight;

  const promise = new Promise<HubspotFormsApi>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[${SCRIPT_ATTR}]`
    );
    existing?.remove();

    const script = document.createElement("script");
    script.src = HUBSPOT_NEWSLETTER.script_src;
    script.async = true;
    script.charset = "utf-8";
    script.setAttribute(SCRIPT_ATTR, "true");

    let settled = false;
    const finish = (ok: boolean, reason?: string) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      script.onload = null;
      script.onerror = null;
      if (ok && window.hbspt?.forms?.create) {
        in_flight = null;
        resolve(window.hbspt.forms);
        return;
      }
      in_flight = null;
      script.remove();
      reject(new Error(reason ?? "HubSpot forms script unavailable"));
    };

    const timer = window.setTimeout(
      () => finish(false, "HubSpot forms script timed out"),
      timeout_ms
    );

    script.onload = () => {
      if (window.hbspt?.forms?.create) {
        finish(true);
      } else {
        finish(false, "HubSpot forms global missing after load");
      }
    };
    script.onerror = () => finish(false, "HubSpot forms script blocked");

    document.head.appendChild(script);
  });

  in_flight = promise;
  return promise;
}

function is_form_element(value: unknown): value is HTMLFormElement {
  return (
    value != null &&
    typeof value === "object" &&
    "tagName" in value &&
    (value as { tagName?: unknown }).tagName === "FORM"
  );
}

/** Handles both a raw HTMLFormElement and a jQuery-like `[HTMLFormElement]`, including across same-origin iframes. */
function resolve_form_element(raw: unknown): HTMLFormElement | null {
  if (is_form_element(raw)) return raw;
  if (raw && typeof raw === "object" && 0 in raw) {
    const first = (raw as { 0?: unknown })[0];
    if (is_form_element(first)) return first;
  }
  return null;
}

function absolutize_css_urls(css_text: string, base_url: string): string {
  return css_text.replace(
    /url\(\s*(['"]?)([^)'"]+)\1\s*\)/g,
    (match, quote: string, raw_url: string) => {
      if (/^(?:data:|https?:|\/\/)/i.test(raw_url)) return match;
      try {
        return `url(${quote}${new URL(raw_url, base_url).href}${quote})`;
      } catch {
        return match;
      }
    }
  );
}

function collect_font_face_rules(): string {
  const rules: string[] = [];
  for (const sheet of document.styleSheets) {
    try {
      const base_url = sheet.href ?? document.baseURI;
      for (const rule of sheet.cssRules) {
        if (rule instanceof CSSFontFaceRule) {
          rules.push(absolutize_css_urls(rule.cssText, base_url));
        }
      }
    } catch {
      // cross-origin stylesheets throw SecurityError on cssRules access
    }
  }
  return rules.join("\n");
}

function build_form_css(scope: string | null): string {
  const root = window.getComputedStyle(document.documentElement);
  const body = window.getComputedStyle(document.body);
  const tok = (name: string, fallback: string) =>
    root.getPropertyValue(name).trim() || fallback;

  const font_body =
    tok("--font-body", "") || body.fontFamily || "system-ui, sans-serif";
  const gray_12 = tok("--gray-12", "#1a2029");
  const gray_11 = tok("--gray-11", "#5a6675");
  const gray_3 = tok("--gray-3", "#eef2f6");
  const primary = tok("--primary", "#1e6dab");
  const primary_hover = tok("--primary-hover", "#195c91");
  const primary_fg = tok("--primary-fg", "#ffffff");
  const ring = tok("--ring", "#2d89c8");
  const input_border = tok("--input", "#b8c4d0");
  const input_hover = tok("--input-hover", "#8fa3b8");
  const surface = tok("--surface", "#ffffff");
  const hairline = tok("--hairline", "#d9e2ec");
  const destructive = tok("--destructive", "#cc1926");
  const destructive_fg = tok("--destructive-subtle-fg", "#b81d18");
  const radius = tok("--radius", "6px");

  const prefix = scope ? `${scope} ` : "";
  const doc_reset = scope
    ? ""
    : `${collect_font_face_rules()}
*, *::before, *::after { box-sizing: border-box; }
html, body {
  margin: 0 !important;
  padding: 0 !important;
  width: 100% !important;
  background: transparent !important;
  color: ${gray_12} !important;
  font-family: ${font_body} !important;
  -webkit-font-smoothing: antialiased;
}`;

  return `${doc_reset}
${prefix}.hbspt-form,
${prefix}form.hs-form,
${prefix}form.hs-form.hs-custom-style {
  display: grid !important;
  gap: 1rem !important;
  width: 100% !important;
  max-width: 100% !important;
  margin: 0 !important;
  padding: ${scope ? "0" : "4px"} !important;
  background: transparent !important;
  font-family: ${font_body} !important;
}
${prefix}form.hs-form fieldset,
${prefix}form.hs-form.hs-custom-style fieldset {
  width: 100% !important;
  max-width: 100% !important;
  margin: 0 !important;
  padding: 0 !important;
  border: 0 !important;
}
${prefix}form.hs-form .hs-form-field,
${prefix}form.hs-form.hs-custom-style .hs-form-field {
  width: 100% !important;
  margin: 0 !important;
  padding: 0 !important;
  display: grid !important;
  gap: 0.375rem !important;
}
${prefix}form.hs-form .hs-form-field > label,
${prefix}form.hs-form.hs-custom-style .hs-form-field label:not(.hs-error-msg) {
  display: block !important;
  float: none !important;
  width: auto !important;
  margin: 0 !important;
  padding: 0 !important;
  font-family: ${font_body} !important;
  font-size: 0.875rem !important;
  line-height: 1.43 !important;
  font-weight: 500 !important;
  color: ${gray_12} !important;
}
${prefix}form.hs-form .hs-form-required {
  color: ${destructive_fg} !important;
  margin-left: 0.25rem !important;
}
${prefix}form.hs-form .input,
${prefix}form.hs-form.hs-custom-style .input {
  margin: 0 !important;
  width: 100% !important;
}
${prefix}form.hs-form input[type="email"].hs-input,
${prefix}form.hs-form input[type="text"].hs-input,
${prefix}form.hs-form.hs-custom-style input[type="email"].hs-input,
${prefix}form.hs-form.hs-custom-style input[type="text"].hs-input {
  display: block !important;
  width: 100% !important;
  max-width: 100% !important;
  min-height: 2.625rem !important;
  height: auto !important;
  margin: 0 !important;
  padding: 0.625rem 0.75rem !important;
  font-family: ${font_body} !important;
  font-size: 0.875rem !important;
  line-height: 1.43 !important;
  font-weight: 400 !important;
  color: ${gray_12} !important;
  background-color: ${surface} !important;
  border: 1px solid ${input_border} !important;
  border-radius: ${radius} !important;
  box-shadow: none !important;
  outline: 0;
  transition: border-color 150ms cubic-bezier(0.23, 1, 0.32, 1);
}
@media (pointer: coarse) {
  ${prefix}form.hs-form input[type="email"].hs-input,
  ${prefix}form.hs-form input[type="text"].hs-input,
  ${prefix}form.hs-form.hs-custom-style input[type="email"].hs-input,
  ${prefix}form.hs-form.hs-custom-style input[type="text"].hs-input {
    font-size: max(16px, 1rem) !important;
    line-height: 1.375 !important;
  }
}
${prefix}form.hs-form input[type="email"].hs-input::placeholder,
${prefix}form.hs-form input[type="text"].hs-input::placeholder {
  color: ${gray_11} !important;
  opacity: 1 !important;
}
${prefix}form.hs-form input[type="email"].hs-input:hover:not(:disabled):not([readonly]),
${prefix}form.hs-form input[type="text"].hs-input:hover:not(:disabled):not([readonly]) {
  border-color: ${input_hover} !important;
}
${prefix}form.hs-form input[type="email"].hs-input:focus-visible,
${prefix}form.hs-form input[type="text"].hs-input:focus-visible {
  outline: 2px solid ${ring} !important;
  outline-offset: 2px !important;
}
${prefix}form.hs-form input[type="email"].hs-input.error,
${prefix}form.hs-form input[type="text"].hs-input.error {
  border-color: ${destructive} !important;
}
${prefix}form.hs-form input[type="email"].hs-input[readonly],
${prefix}form.hs-form input[type="text"].hs-input[readonly],
${prefix}form.hs-form input[type="email"].hs-input:disabled,
${prefix}form.hs-form input[type="text"].hs-input:disabled {
  background-color: ${gray_3} !important;
  border-color: ${hairline} !important;
  color: ${gray_11} !important;
  cursor: not-allowed !important;
}
${prefix}form.hs-form ul.hs-error-msgs {
  list-style: none !important;
  margin: 0.25rem 0 0 !important;
  padding: 0 !important;
  display: grid !important;
  gap: 0.25rem !important;
}
${prefix}form.hs-form ul.hs-error-msgs label,
${prefix}form.hs-form .hs_error_rollup label {
  margin: 0 !important;
  padding: 0 !important;
  font-family: ${font_body} !important;
  font-size: 0.75rem !important;
  line-height: 1.4 !important;
  font-weight: 500 !important;
  color: ${destructive_fg} !important;
}
${prefix}form.hs-form .hs_error_rollup {
  margin: 0 !important;
}
${prefix}form.hs-form .hs_recaptcha {
  margin: 0 !important;
  max-width: 100% !important;
  overflow-x: auto !important;
}
${prefix}form.hs-form .hs_recaptcha .input {
  margin: 0 !important;
}
${prefix}form.hs-form .hs_submit {
  margin: 0 !important;
}
${prefix}form.hs-form .hs_submit .actions {
  margin: 0 !important;
  padding: 0 !important;
  text-align: left !important;
}
${prefix}form.hs-form .hs-button,
${prefix}form.hs-form.hs-custom-style .hs-button {
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
  width: auto !important;
  min-height: 2.5rem !important;
  padding: 0.5rem 1.5rem !important;
  margin: 0 !important;
  font-family: ${font_body} !important;
  font-size: 0.875rem !important;
  line-height: 1.43 !important;
  font-weight: 700 !important;
  color: ${primary_fg} !important;
  background: ${primary} !important;
  border: 1px solid transparent !important;
  border-radius: ${radius} !important;
  text-shadow: none !important;
  box-shadow: none !important;
  cursor: pointer !important;
  transition: background-color 150ms cubic-bezier(0.23, 1, 0.32, 1), transform 150ms cubic-bezier(0.23, 1, 0.32, 1);
}
${prefix}form.hs-form .hs-button:hover:not(:disabled):not([aria-disabled="true"]),
${prefix}form.hs-form.hs-custom-style .hs-button:hover:not(:disabled):not([aria-disabled="true"]) {
  background: ${primary_hover} !important;
  border-color: transparent !important;
}
${prefix}form.hs-form .hs-button:active:not(:disabled):not([aria-disabled="true"]),
${prefix}form.hs-form.hs-custom-style .hs-button:active:not(:disabled):not([aria-disabled="true"]) {
  transform: translateY(1px);
}
${prefix}form.hs-form .hs-button:focus-visible,
${prefix}form.hs-form.hs-custom-style .hs-button:focus-visible {
  outline: 2px solid ${ring} !important;
  outline-offset: 2px !important;
}
${prefix}form.hs-form .hs-button[aria-disabled="true"],
${prefix}form.hs-form.hs-custom-style .hs-button[aria-disabled="true"],
${prefix}form.hs-form .hs-button:disabled,
${prefix}form.hs-form.hs-custom-style .hs-button:disabled {
  background: ${gray_3} !important;
  color: ${gray_11} !important;
  border-color: ${hairline} !important;
  cursor: not-allowed !important;
}
${prefix}form.hs-form .legal-consent-container,
${prefix}.submitted-message {
  display: none !important;
}
@media (prefers-reduced-motion: reduce) {
  ${prefix}form.hs-form input[type="email"].hs-input,
  ${prefix}form.hs-form input[type="text"].hs-input,
  ${prefix}form.hs-form .hs-button {
    transition: none !important;
  }
}
`;
}

function style_hubspot_form(form_el: HTMLFormElement, target_id: string) {
  const doc = form_el.ownerDocument;
  if (doc) {
    const is_iframe = doc !== document;
    const selector = is_iframe
      ? `style[${STYLE_ATTR}]`
      : `style[${STYLE_ATTR}="${target_id}"]`;
    let style = doc.head.querySelector<HTMLStyleElement>(selector);
    if (!style) {
      style = doc.createElement("style");
      style.setAttribute(STYLE_ATTR, is_iframe ? "true" : target_id);
      doc.head.appendChild(style);
    }
    style.textContent = build_form_css(is_iframe ? null : `#${target_id}`);
  }

  const email = form_el.querySelector<HTMLInputElement>('input[name="email"]');
  if (email) {
    email.placeholder = EMAIL_PLACEHOLDER;
    email.setAttribute("autocomplete", "email");
  }

  const consent_container = form_el.querySelector<HTMLElement>(
    ".legal-consent-container"
  );
  if (consent_container) {
    consent_container.setAttribute("aria-hidden", "true");
    consent_container.style.display = "none";
    for (const focusable of consent_container.querySelectorAll<HTMLElement>(
      "input, a, button, [tabindex]"
    )) {
      focusable.tabIndex = -1;
    }
  }
}

/**
 * Satisfies HubSpot's required communication-consent checkbox on submission
 * while keeping the modal copy on the "By submitting, you agree..." notice.
 * No network request happens until the visitor completes reCAPTCHA and submits.
 */
function apply_consent(
  form_el: HTMLFormElement,
  instance: HubspotFormInstance | undefined
) {
  instance?.setFieldValue?.(HUBSPOT_NEWSLETTER.consent_field, true);

  const checkbox = form_el.querySelector<HTMLInputElement>(
    `input[type="checkbox"][name="${HUBSPOT_NEWSLETTER.consent_field}"]`
  );
  if (checkbox && !checkbox.checked) {
    checkbox.click();
  }
}

/**
 * Uses `readOnly` on email and `aria-disabled` on Submit (paired with the
 * capture `submit` guard) rather than `disabled = true`, so focus never drops
 * to `<body>` and HubSpot's serializer never omits `email`.
 */
function set_form_submitting(
  form_el: HTMLFormElement | null,
  instance: HubspotFormInstance | undefined,
  submitting: boolean
) {
  const label = submitting ? SUBMITTING_LABEL : SUBMIT_LABEL;
  instance?.setSubmitText?.(label);
  if (!form_el) return;

  if (submitting) {
    form_el.setAttribute("aria-busy", "true");
  } else {
    form_el.removeAttribute("aria-busy");
  }

  const email = form_el.querySelector<HTMLInputElement>('input[name="email"]');
  if (email) email.readOnly = submitting;

  const submit = form_el.querySelector<HTMLInputElement | HTMLButtonElement>(
    'input[type="submit"], button[type="submit"]'
  );
  if (submit) {
    if (submitting) {
      submit.setAttribute("aria-disabled", "true");
    } else {
      submit.removeAttribute("aria-disabled");
    }
    if (submit instanceof HTMLInputElement) {
      submit.value = label;
    } else {
      submit.textContent = label;
    }
  }
}

/**
 * HubSpot's form reads the cookies of HubSpot's tracking script and sends them
 * with a sign-up. Removes them, whichever level of the domain holds them.
 */
function clear_hubspot_tracking_cookies() {
  const labels = window.location.hostname.split(".");
  const domains = labels.map((_, i) => `; domain=${labels.slice(i).join(".")}`);
  for (const name of ["hubspotutk", "__hstc", "__hssc", "__hssrc"]) {
    for (const domain of ["", ...domains]) {
      // oxlint-disable-next-line unicorn/no-document-cookie -- cookieStore is missing in older browsers
      document.cookie = `${name}=; max-age=0; path=/${domain}`;
    }
  }
}

/**
 * Mounts the live HubSpot newsletter form inside a dedicated child node of
 * `container` and returns a cleanup function that detaches it and prevents
 * stale callbacks or duplicate embeds across modal toggles and route changes.
 */
export function mount_hubspot_newsletter_form(
  container: HTMLElement,
  callbacks: HubspotMountCallbacks,
  opts?: {
    load_timeout_ms?: number;
    submit_timeout_ms?: number;
    /** keeps the sign-up apart from what HubSpot tracked on other pages */
    untracked?: boolean;
  }
): () => void {
  const load_timeout_ms = opts?.load_timeout_ms ?? DEFAULT_LOAD_TIMEOUT_MS;
  const submit_timeout_ms =
    opts?.submit_timeout_ms ?? DEFAULT_SUBMIT_TIMEOUT_MS;
  let disposed = false;
  let ready = false;
  let submitting = false;
  let form_el: HTMLFormElement | null = null;
  let instance: HubspotFormInstance | undefined;
  let remove_submit_guard: (() => void) | null = null;
  let submit_timer: number | undefined;

  const instance_id = String(++instance_seq);
  const target_id = `bg-newsletter-hs-${instance_id}`;
  const target = document.createElement("div");
  target.id = target_id;
  container.replaceChildren(target);

  const ready_timer = window.setTimeout(() => {
    if (!disposed && !ready) {
      callbacks.on_blocked();
    }
  }, load_timeout_ms);

  const clear_ready_timer = () => {
    window.clearTimeout(ready_timer);
  };

  const clear_submit_timer = () => {
    if (submit_timer !== undefined) {
      window.clearTimeout(submit_timer);
      submit_timer = undefined;
    }
  };

  const finish_submitting = (next: "ready" | "failed") => {
    clear_submit_timer();
    submitting = false;
    set_form_submitting(form_el, instance, false);
    if (next === "failed") {
      callbacks.on_failed();
    } else {
      callbacks.on_validation_failed();
    }
  };

  load_hubspot_v2(load_timeout_ms)
    .then((forms) => {
      if (disposed) return;
      try {
        if (opts?.untracked) clear_hubspot_tracking_cookies();
        instance = forms.create({
          region: HUBSPOT_NEWSLETTER.region,
          portalId: HUBSPOT_NEWSLETTER.portal_id,
          formId: HUBSPOT_NEWSLETTER.form_id,
          target: `#${target_id}`,
          formInstanceId: instance_id,
          css: "",
          translations: {
            en: {
              required: "required",
              invalidEmail: "enter a valid email address",
              invalidEmailFormat: "enter a valid email address",
            },
          },
          onFormReady: (raw) => {
            if (disposed) return;
            ready = true;
            clear_ready_timer();
            form_el = resolve_form_element(raw);
            if (form_el) {
              style_hubspot_form(form_el, target_id);
              apply_consent(form_el, instance);
              const on_submit = (event: Event) => {
                if (submitting) {
                  event.preventDefault();
                  event.stopImmediatePropagation();
                  return;
                }
                if (form_el) apply_consent(form_el, instance);
              };
              const on_submit_click = (event: MouseEvent) => {
                if (!submitting) return;
                const el = event.target;
                if (
                  el instanceof HTMLElement &&
                  el.closest('input[type="submit"], button[type="submit"]')
                ) {
                  event.preventDefault();
                  event.stopImmediatePropagation();
                }
              };
              form_el.addEventListener("submit", on_submit, true);
              form_el.addEventListener("click", on_submit_click, true);
              remove_submit_guard = () => {
                form_el?.removeEventListener("submit", on_submit, true);
                form_el?.removeEventListener("click", on_submit_click, true);
              };
            }
            callbacks.on_ready();
          },
          onBeforeFormSubmit: (raw) => {
            if (disposed) return;
            const el = resolve_form_element(raw) ?? form_el;
            if (el) apply_consent(el, instance);
          },
          onFormSubmit: (raw) => {
            if (disposed) return;
            const el = resolve_form_element(raw) ?? form_el;
            if (el) {
              form_el = el;
              apply_consent(el, instance);
            }
            submitting = true;
            set_form_submitting(form_el, instance, true);
            clear_submit_timer();
            submit_timer = window.setTimeout(() => {
              if (!disposed && submitting) {
                finish_submitting("failed");
              }
            }, submit_timeout_ms);
            callbacks.on_submitting();
          },
          onFormSubmitted: () => {
            if (disposed) return;
            clear_submit_timer();
            submitting = false;
            callbacks.on_submitted();
          },
          onFormFailedValidation: (raw) => {
            if (disposed) return;
            const el = resolve_form_element(raw) ?? form_el;
            if (el) form_el = el;
            finish_submitting("ready");
          },
          onFormError: () => {
            if (disposed) return;
            if (!ready) {
              clear_ready_timer();
              callbacks.on_blocked();
              return;
            }
            finish_submitting("failed");
          },
          onFormDefinitionFetchError: () => {
            if (disposed) return;
            clear_ready_timer();
            callbacks.on_blocked();
          },
          onRenderError: () => {
            if (disposed) return;
            clear_ready_timer();
            callbacks.on_blocked();
          },
        });
        // If a provider invokes onFormReady synchronously inside create(),
        // `instance` is assigned only after create() returns.
        if (ready && form_el && instance) {
          apply_consent(form_el, instance);
        }
      } catch {
        clear_ready_timer();
        callbacks.on_blocked();
      }
    })
    .catch(() => {
      if (disposed) return;
      clear_ready_timer();
      callbacks.on_blocked();
    });

  return () => {
    disposed = true;
    clear_ready_timer();
    clear_submit_timer();
    remove_submit_guard?.();
    remove_submit_guard = null;
    document.head
      .querySelector<HTMLStyleElement>(`style[${STYLE_ATTR}="${target_id}"]`)
      ?.remove();
    target.remove();
    // the form queued its views and clicks here, for a tracking script that
    // starts on a later page
    if (opts?.untracked) delete window._hsq;
  };
}

function is_recaptcha_challenge_root(node: Element): boolean {
  if (!(node instanceof HTMLElement)) return false;
  const frame = node.querySelector<HTMLIFrameElement>(
    'iframe[src*="recaptcha"][src*="bframe"], iframe[title*="recaptcha challenge" i]'
  );
  if (!frame) return false;
  // Google hides the wrapper with a 0.3s opacity/visibility transition; reading
  // inline style first drops the lock as soon as Google starts closing it.
  if (
    node.style.visibility === "hidden" ||
    node.style.display === "none" ||
    node.style.opacity === "0"
  ) {
    return false;
  }
  const style = window.getComputedStyle(node);
  return (
    style.visibility !== "hidden" &&
    style.display !== "none" &&
    style.opacity !== "0"
  );
}

/**
 * Keeps a body-appended Google reCAPTCHA image challenge interactive while the
 * newsletter modal is open: prevents outside clicks/Escape from closing the
 * dialog, restores pointer events over `body`'s dialog lock, and lets Tab and
 * focus reach the challenge iframe past Zag's focus trap.
 */
export function watch_recaptcha_challenge(
  on_present: (present: boolean) => void
): () => void {
  const body = document.body;
  const held = new Set<HTMLElement>();
  let present = false;

  const publish = () => {
    const next = held.size > 0;
    if (next === present) return;
    present = next;
    on_present(next);
  };

  const release = (node: HTMLElement) => {
    if (!held.delete(node)) return;
    node.style.pointerEvents = "";
    publish();
  };

  const inside = (event: Event) => {
    const target = event.target;
    if (!(target instanceof Node)) return false;
    for (const node of held) {
      if (node === target || node.contains(target)) return true;
    }
    return false;
  };

  const on_focus = (event: FocusEvent) => {
    if (inside(event)) event.stopPropagation();
  };

  const on_key = (event: KeyboardEvent) => {
    if (event.key !== "Tab" || held.size === 0) return;
    event.stopPropagation();
  };

  const scan = () => {
    for (const node of [...held]) {
      if (
        !node.isConnected ||
        node.parentElement !== body ||
        !is_recaptcha_challenge_root(node)
      ) {
        release(node);
      }
    }
    for (const child of body.children) {
      if (child instanceof HTMLElement && is_recaptcha_challenge_root(child)) {
        if (!held.has(child)) held.add(child);
        if (child.style.pointerEvents !== "auto") {
          child.style.pointerEvents = "auto";
        }
      }
    }
    publish();
  };

  window.addEventListener("focusin", on_focus, true);
  window.addEventListener("keydown", on_key, true);
  body.addEventListener("transitionend", scan, true);

  const observer = new MutationObserver(scan);
  observer.observe(body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["style", "class", "src", "title"],
  });
  scan();

  return () => {
    observer.disconnect();
    window.removeEventListener("focusin", on_focus, true);
    window.removeEventListener("keydown", on_key, true);
    body.removeEventListener("transitionend", scan, true);
    for (const node of [...held]) release(node);
  };
}
