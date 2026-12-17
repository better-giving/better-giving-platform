import { createContext } from "react";

export interface ISentryConfig {
  dsn: string | null;
  environment?: string;
}

export const SentryConfigContext = createContext<ISentryConfig | null>(null);

export function read_sentry_meta(): ISentryConfig {
  if (typeof document === "undefined") {
    return { dsn: null, environment: undefined };
  }
  const dsn =
    document
      .querySelector?.('meta[name="sentry-dsn"]')
      ?.getAttribute("content")
      ?.trim() || null;
  const environment =
    document
      .querySelector?.('meta[name="sentry-environment"]')
      ?.getAttribute("content")
      ?.trim() || undefined;
  return { dsn, environment };
}
