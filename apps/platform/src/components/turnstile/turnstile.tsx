import {
  createContext,
  type PropsWithChildren,
  useContext,
  useEffect,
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
  callback: (token: string) => void;
  "expired-callback": () => void;
  "error-callback": () => void;
  "timeout-callback": () => void;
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
const SCRIPT_TIMEOUT_MS = 15_000;

let script_promise: Promise<TurnstileApi | null> | null = null;

/** Clears the cached loader promise (for browser unit tests). */
export function _reset_turnstile_loader() {
  script_promise = null;
}

function load_turnstile(): Promise<TurnstileApi | null> {
  if (typeof window === "undefined") return Promise.resolve(null);
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (script_promise) return script_promise;

  script_promise = new Promise<TurnstileApi | null>((resolve) => {
    const finish = (api: TurnstileApi | null) => {
      clearTimeout(timer);
      if (!api) script_promise = null;
      resolve(api);
    };

    const timer = window.setTimeout(() => finish(null), SCRIPT_TIMEOUT_MS);

    const existing = document.querySelector<HTMLScriptElement>(
      `script[src^="${SCRIPT_PREFIX}"]`
    );
    if (existing) {
      if (window.turnstile) {
        finish(window.turnstile);
        return;
      }
      existing.addEventListener(
        "load",
        () => finish(window.turnstile ?? null),
        {
          once: true,
        }
      );
      existing.addEventListener("error", () => finish(null), { once: true });
      return;
    }

    const script = document.createElement("script");
    script.src = TURNSTILE_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.addEventListener("load", () => finish(window.turnstile ?? null), {
      once: true,
    });
    script.addEventListener(
      "error",
      () => {
        script.remove();
        finish(null);
      },
      { once: true }
    );
    document.head.appendChild(script);
  });

  return script_promise;
}

export interface TurnstileProps {
  /** Action label reported to Turnstile analytics and verified server-side. */
  action: string;
  /** Called whenever a token is minted or cleared. */
  on_token?: (token: string) => void;
  /** Change this value after a non-redirect submission to mint a fresh single-use token. */
  reset_key?: unknown;
  /** Defer loading the widget until true (e.g. footer newsletter focus). Defaults to true. */
  active?: boolean;
  /** Optional site key override; defaults to TurnstileProvider's site key. */
  site_key?: string;
  theme?: "light" | "dark" | "auto";
  classes?: string;
}

/**
 * Cloudflare Turnstile managed widget in `interaction-only` mode.
 *
 * Invisible for normal visitors (zero extra vertical space when not prompting);
 * expands cleanly if Cloudflare requests an interactive check. Always renders
 * a hidden `cf-turnstile-response` input so plain Form/fetcher.Form posts carry
 * the token automatically, and also notifies `on_token` for JSON / RHF forms.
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
  on_token_ref.current = on_token;

  const [token, set_token] = useState("");
  const initialized_reset_ref = useRef(false);

  const publish = (next: string) => {
    set_token(next);
    on_token_ref.current?.(next);
  };

  useEffect(() => {
    if (!active || !site_key) return;
    let cancelled = false;

    void load_turnstile().then((api) => {
      if (cancelled || !api || !container_ref.current) return;
      const id = api.render(container_ref.current, {
        sitekey: site_key,
        action,
        appearance: "interaction-only",
        theme,
        size: "flexible",
        "refresh-expired": "auto",
        callback: (next) => {
          if (!cancelled) publish(next);
        },
        "expired-callback": () => {
          if (!cancelled) publish("");
        },
        "error-callback": () => {
          if (!cancelled) publish("");
        },
        "timeout-callback": () => {
          if (!cancelled) publish("");
        },
      });
      widget_id_ref.current = id;
    });

    return () => {
      cancelled = true;
      const id = widget_id_ref.current;
      widget_id_ref.current = null;
      if (id && window.turnstile) {
        try {
          window.turnstile.remove(id);
        } catch {
          // widget already torn down
        }
      }
    };
  }, [active, site_key, action, theme]);

  useEffect(() => {
    if (!initialized_reset_ref.current) {
      initialized_reset_ref.current = true;
      return;
    }
    const id = widget_id_ref.current;
    if (!id || !window.turnstile) return;
    set_token("");
    on_token_ref.current?.("");
    try {
      window.turnstile.reset(id);
    } catch {
      // ignore if widget is mid-unmount
    }
  }, [reset_key]);

  if (!site_key) return null;

  return (
    <>
      <input type="hidden" name={TURNSTILE_FIELD} value={token} />
      <div ref={container_ref} className={classes} />
    </>
  );
}
