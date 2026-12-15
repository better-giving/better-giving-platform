type Env = {
  CONNECTOR_RETURN_URL?: string;
};

export const PRODUCTION_RETURN_URL =
  "https://app.connect.better.giving/connect/return";

/**
 * The return URL is declared, not derived from the stage: the deploy config
 * sets `CONNECTOR_RETURN_URL` and production declares the real app, so a
 * dashboard value cannot move the browser off it. A missing or non-http(s)
 * value falls back to the production constant.
 */
export function connector_return_url(env: Env = process.env): string {
  const configured = env.CONNECTOR_RETURN_URL?.trim();
  if (configured && is_http_url(configured)) return configured;
  return PRODUCTION_RETURN_URL;
}

function is_http_url(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}
