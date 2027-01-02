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

    const hook = plugin.generateBundle;
    expect(typeof hook).toBe("function");
    if (typeof hook !== "function") return;

    const emitFile = vi.fn();
    Reflect.apply(hook, { environment: { name: "ssr" }, emitFile }, []);
    expect(emitFile).not.toHaveBeenCalled();

    Reflect.apply(hook, { environment: { name: "client" }, emitFile }, []);
    expect(emitFile).toHaveBeenCalledExactlyOnceWith({
      type: "asset",
      fileName: "_headers",
      source: "/*\n  X-Robots-Tag: noindex, nofollow\n",
    });
  });
});
