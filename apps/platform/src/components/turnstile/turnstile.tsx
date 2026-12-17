import {
  createContext,
  type PropsWithChildren,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { TURNSTILE_FIELD, TURNSTILE_SCRIPT_SRC } from "@/turnstile";

interface TurnstileRenderOptions {
  sitekey: string;
  action: string;
  appearance: "interaction-only";
  theme: "light" | "dark" | "auto";
  size: "flexible";
  "refresh-expired": "auto";
  "response-field": false;
  callback: (token: string) => void;
  "expired-callback": () => void;
  "error-callback": () => void;
  "timeout-callback": () => void;
  "before-interactive-callback": () => void;
  "after-interactive-callback": () => void;
}

export interface TurnstileApi {
  render(container: HTMLElement, options: TurnstileRenderOptions): string;
  reset(widget_id: string): void;
  remove(widget_id: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const TurnstileSiteKeyContext = createContext<string | undefined>(undefined);

/** Provides the runtime Turnstile site key from the root loader to all forms. */
export function TurnstileProvider({
  site_key,
  children,
}: PropsWithChildren<{ site_key: string | undefined }>) {
  return (
    <TurnstileSiteKeyContext.Provider value={site_key}>
      {children}
    </TurnstileSiteKeyContext.Provider>
  );
}

const SCRIPT_PREFIX = "https://challenges.cloudflare.com/turnstile/v0/api.js";
export const SCRIPT_TIMEOUT_MS = 15_000;

let script_promise: Promise<TurnstileApi | null> | null = null;

/** Clears the cached loader promise (for browser unit tests). */
export function _reset_turnstile_loader() {
  script_promise = null;
}

function load_turnstile(): Promise<TurnstileApi | null> {
  if (typeof window === "undefined") return Promise.resolve(null);
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (script_promise) return script_promise;

  let settled = false;
  const controller = new AbortController();

  const promise: Promise<TurnstileApi | null> = new Promise((resolve) => {
    let tag: HTMLScriptElement | null = null;

    const finish = (api: TurnstileApi | null, remove_tag = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      controller.abort();
      if (remove_tag && tag && !window.turnstile) tag.remove();
      if (!api && script_promise === promise) script_promise = null;
      resolve(api);
    };

    const timer = window.setTimeout(
      () => finish(null, true),
      SCRIPT_TIMEOUT_MS
    );

    const existing = document.querySelector<HTMLScriptElement>(
      `script[src^="${SCRIPT_PREFIX}"]`
    );
    if (existing) {
      tag = existing;
      if (window.turnstile) {
        finish(window.turnstile);
        return;
      }
      existing.addEventListener(
        "load",
        () => finish(window.turnstile ?? null),
        {
          once: true,
          signal: controller.signal,
        }
      );
      existing.addEventListener("error", () => finish(null, true), {
        once: true,
        signal: controller.signal,
      });
      return;
    }

    const script = document.createElement("script");
    tag = script;
    script.src = TURNSTILE_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.addEventListener(
      "load",
      () => finish(window.turnstile ?? null, !window.turnstile),
      { once: true, signal: controller.signal }
    );
    script.addEventListener("error", () => finish(null, true), {
      once: true,
      signal: controller.signal,
    });
    document.head.appendChild(script);
  });

  script_promise = promise;
  return promise;
}

export interface TurnstileProps {
  /** Action label reported to Turnstile analytics and verified server-side. */
  action: string;
  /** Called whenever a token is minted or cleared. */
  on_token?: (token: string) => void;
  /** Change this value after a non-redirect submission to mint a fresh single-use token. */
  reset_key?: unknown;
  /** Defer loading the widget until true. Defaults to true. */
  active?: boolean;
  /** Optional site key override; defaults to TurnstileProvider's site key. */
  site_key?: string;
  theme?: "light" | "dark" | "auto";
  classes?: string;
}

const OFFSCREEN =
  "fixed top-0 start-0 size-0 overflow-hidden pointer-events-none";

/**
 * Cloudflare Turnstile managed widget in `interaction-only` mode.
 *
 * Kept out of layout flow (without `display: none`) until Cloudflare actually
 * requests an interactive challenge, so forms get zero phantom grid gaps or
 * margin shift during passive verification. Renders one controlled hidden
 * `cf-turnstile-response` input (`response-field: false`) for plain form posts
 * and notifies `on_token` for JSON / remix-hook-form submits.
 */
export function Turnstile({
  action,
  on_token,
  reset_key,
  active = true,
  site_key: site_key_prop,
  theme = "auto",
  classes = "",
}: TurnstileProps) {
  const context_site_key = useContext(TurnstileSiteKeyContext);
  const site_key = site_key_prop ?? context_site_key;

  const container_ref = useRef<HTMLDivElement>(null);
  const widget_id_ref = useRef<string | null>(null);
  const on_token_ref = useRef(on_token);

  useLayoutEffect(() => {
    on_token_ref.current = on_token;
  });

  const [token, set_token] = useState("");
  const [interactive, set_interactive] = useState(false);
  const [load_attempt, set_load_attempt] = useState(0);
  const prev_reset_ref = useRef(reset_key);

  const publish = (next: string) => {
    set_token(next);
    on_token_ref.current?.(next);
  };

  useEffect(() => {
    if (!active || !site_key) {
      publish("");
      set_interactive(false);
      return;
    }
    let cancelled = false;

    void load_turnstile().then((api) => {
      if (cancelled || !api || !container_ref.current) return;
      try {
        const id = api.render(container_ref.current, {
          sitekey: site_key,
          action,
          appearance: "interaction-only",
          theme,
          size: "flexible",
          "refresh-expired": "auto",
          "response-field": false,
          callback: (next) => {
            if (cancelled) return;
            set_interactive(false);
            publish(next);
          },
          "expired-callback": () => {
            if (!cancelled) publish("");
          },
          "error-callback": () => {
            if (cancelled) return;
            set_interactive(false);
            publish("");
          },
          "timeout-callback": () => {
            if (cancelled) return;
            set_interactive(false);
            publish("");
          },
          "before-interactive-callback": () => {
            if (!cancelled) set_interactive(true);
          },
          "after-interactive-callback": () => {
            if (!cancelled) set_interactive(false);
          },
        });
        widget_id_ref.current = id;
      } catch {
        // leave token empty; server-side verify fails closed and user can retry
      }
    });

    return () => {
      cancelled = true;
      const id = widget_id_ref.current;
      widget_id_ref.current = null;
      set_interactive(false);
      publish("");
      if (id && window.turnstile) {
        try {
          window.turnstile.remove(id);
        } catch {
          // widget already torn down
        }
      }
    };
  }, [active, site_key, action, theme, load_attempt]);

  useEffect(() => {
    if (Object.is(prev_reset_ref.current, reset_key)) return;
    prev_reset_ref.current = reset_key;

    set_interactive(false);
    publish("");

    const id = widget_id_ref.current;
    if (!id || !window.turnstile) {
      // If the initial script load failed or timed out, retry loading it now.
      if (active && site_key) set_load_attempt((n) => n + 1);
      return;
    }
    try {
      window.turnstile.reset(id);
    } catch {
      // ignore if widget is mid-unmount
    }
  }, [reset_key, active, site_key]);

  if (!site_key) return null;

  return (
    <>
      <input type="hidden" name={TURNSTILE_FIELD} value={token} />
      <div
        ref={container_ref}
        aria-hidden={!interactive || undefined}
        inert={!interactive || undefined}
        className={interactive ? classes : OFFSCREEN}
      />
    </>
  );
}
