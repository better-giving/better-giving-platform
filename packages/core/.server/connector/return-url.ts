type Env = {
  CONNECTOR_RETURN_URL?: string;
};

/** Return the configured HTTP(S) connector return URL, or fail if absent or invalid. */
export function connector_return_url(env: Env = process.env): string {
  const configured = env.CONNECTOR_RETURN_URL?.trim();
  if (configured && is_http_url(configured)) return configured;
  throw new Error("CONNECTOR_RETURN_URL must be an http(s) URL");
}

function is_http_url(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.username || url.password) return false;
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}
