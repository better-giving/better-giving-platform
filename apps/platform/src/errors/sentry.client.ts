import * as Sentry from "@sentry/react-router";
import { client_integrations } from "./integrations";
import { redact } from "./redact";
import { report_error, report_unhandled } from "./report";

let initialized = false;

/** Idempotent browser Sentry setup; safe to call both before hydration and
 * after an SPA recovery from a 404 or root-loader error. */
export function init_client_sentry(dsn: string, environment?: string): void {
  const clean_dsn = dsn.trim();
  if (!clean_dsn || initialized) return;
  initialized = true;

  Sentry.init({
    dsn: clean_dsn,
    environment: environment?.trim() || undefined,
    sendDefaultPii: false,
    tracesSampleRate: 0,
    // the request url, breadcrumbs and messages can all carry a photo-upload or reset token
    beforeSend: (event) => redact(event),
    integrations: client_integrations,
  });

  window.addEventListener("unhandledrejection", (e) => {
    report_unhandled(e.reason);
  });
  window.addEventListener("error", (e) => {
    report_error(e.error ?? e.message, {
      filename: e.filename,
      lineno: e.lineno,
      colno: e.colno,
    });
  });
}
