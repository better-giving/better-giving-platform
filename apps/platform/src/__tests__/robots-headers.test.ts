import { describe, expect, test, vi } from "vitest";
import { robots_headers } from "../../plugins/robots-headers";

describe("robots_headers vite plugin", () => {
  test("returns false when disabled", () => {
    expect(robots_headers(false)).toBe(false);
  });

  test("emits _headers with X-Robots-Tag: noindex, nofollow for client builds only", () => {
    const plugin = robots_headers(true);
    expect(plugin).not.toBe(false);
    if (!plugin) return;

    const emitFile = vi.fn();
    const hook = plugin.generateBundle as (this: {
      environment: { name: string };
      emitFile: typeof emitFile;
    }) => void;

    hook.call({ environment: { name: "ssr" }, emitFile });
    expect(emitFile).not.toHaveBeenCalled();

    hook.call({ environment: { name: "client" }, emitFile });
    expect(emitFile).toHaveBeenCalledExactlyOnceWith({
      type: "asset",
      fileName: "_headers",
      source: "/*\n  X-Robots-Tag: noindex, nofollow\n",
    });
  });
});
