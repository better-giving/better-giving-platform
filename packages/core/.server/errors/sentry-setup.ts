import { redact } from "@/errors/redact";
import { scrub_event } from "@/errors/scrub-event";
import { sentry, stage } from "$/env";
import { init, requestDataIntegration } from "./sentry";

/** error reporting for the server, on whenever SENTRY_DSN is configured for
 * this deployment. entry.server.tsx calls it for the pages and
 * apps/partner-api/src/app.ts for the partner api, which loads without
 * entry.server */
export function setup_sentry(): void {
  if (sentry.dsn) {
    init({
      dsn: sentry.dsn,
      environment: stage?.trim() || undefined,
      sendDefaultPii: false,
      tracesSampleRate: 0,
      // cookies are a session; dropping them here also drops the `cookie` header.
      // a body is a sign-in password or a donor's details. headers stay on
      // because the SDK keeps all of them or none, so `scrub_event` decides
      // which values survive
      integrations: [
        requestDataIntegration({
          include: { cookies: false, data: false },
        }),
      ],
      // the request url, breadcrumbs and messages can all carry a photo-upload or reset token;
      // the request's headers, cookies and query carry proxy secrets and sessions
      beforeSend: (event) => redact(scrub_event(event)),
      beforeSendTransaction: (event) => redact(scrub_event(event)),
    });
  }
}
