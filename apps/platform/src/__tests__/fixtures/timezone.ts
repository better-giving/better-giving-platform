import { cdp } from "vitest/browser";

/** runs `fn` with chromium's clock in `timezoneId`, restoring the host zone on exit */
export async function with_timezone<T>(
  timezoneId: string,
  fn: () => Promise<T>
): Promise<T> {
  await cdp().send("Emulation.setTimezoneOverride", { timezoneId });
  try {
    return await fn();
  } finally {
    await cdp().send("Emulation.setTimezoneOverride", { timezoneId: "" });
  }
}
