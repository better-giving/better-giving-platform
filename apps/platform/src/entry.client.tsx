// react-router framework client entry — path is fixed at `src/entry.client.tsx`.
// rr discovers it via convention; default export not required, the module body
// runs at hydration time. only `import.meta.env.VITE_*` vars are exposed to
// client code (vite inlines them at build); other process.env values are not
// available here.
// docs:
//   rr entry.client:  https://reactrouter.com/api/framework-conventions/entry.client.tsx
//   vite client env:  https://vite.dev/guide/env-and-mode
//   sentry browser:   https://docs.sentry.io/platforms/javascript/guides/react-router/
import { StrictMode, startTransition } from "react";
import { hydrateRoot } from "react-dom/client";
import { HydratedRouter } from "react-router/dom";
import { report_error } from "#/errors/report";
import { read_sentry_meta, SentryConfigContext } from "#/errors/sentry-config";
import { init_client_sentry } from "#/errors/sentry.client";

export function hydrate_client() {
  const sentry_config = read_sentry_meta();
  // report whenever the server emits a sentry-dsn meta tag for this deployment.
  if (sentry_config.dsn) {
    init_client_sentry(sentry_config.dsn, sentry_config.environment);
  }

  startTransition(() => {
    hydrateRoot(
      document,
      <StrictMode>
        <SentryConfigContext value={sentry_config}>
          <HydratedRouter />
        </SentryConfigContext>
      </StrictMode>,
      {
        // a render that throws under any error boundary: it never reaches the
        // window `error` listener. not react-router's `onError`, which also
        // gets loader errors the server has reported, and misses a crash when
        // the root error page crashes too
        onCaughtError: (error, { componentStack }) =>
          report_error(error, { componentStack }),
      }
    );
  });
}

hydrate_client();
