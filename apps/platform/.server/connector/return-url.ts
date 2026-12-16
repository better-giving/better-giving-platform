type Env = {
  CONNECTOR_RETURN_URL?: string;
};

export const PRODUCTION_RETURN_URL =
  "https://app.connect.better.giving/connect/return";

/** Use the production address unless the deployment supplies an HTTP or HTTPS URL. */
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
