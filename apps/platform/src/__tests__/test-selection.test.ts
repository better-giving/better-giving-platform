import { afterEach, describe, expect, test, vi } from "vitest";
import { selects_tests, test_selection } from "../../utils/test-selection";
import vite_config from "../../vite.config";

const { blacksmith } = vi.hoisted(() => ({ blacksmith: vi.fn() }));
vi.mock("@useblacksmith/vitest", () => ({ default: blacksmith }));

function test_task_cache() {
  const config =
    typeof vite_config === "function"
      ? vite_config({ command: "serve", mode: "test" })
      : vite_config;
  if (config instanceof Promise) {
    throw new Error("expected synchronous vite config");
  }
  const task = config.run?.tasks?.["task:test"];
  if (!task || typeof task !== "object" || !("cache" in task)) {
    throw new Error("expected a task:test object with a cache setting");
  }
  return task.cache;
}

afterEach(() => {
  vi.unstubAllEnvs();
  blacksmith.mockReset();
});

describe("test selection", () => {
  // a cached pass covers only the files its tests opened, so replaying one
  // would skip the tests a later change needs.
  test("task:test is never replayed from cache in ci", () => {
    vi.stubEnv("GITHUB_ACTIONS", "true");
    expect(test_task_cache()).toBe(false);
  });

  test("a local run keeps the task cache and picks no tests", () => {
    vi.stubEnv("GITHUB_ACTIONS", undefined);
    expect(selects_tests()).toBe(false);
    expect(test_task_cache()).toMatchObject({ env: expect.any(Array) });
    expect(blacksmith).not.toHaveBeenCalled();
  });

  // main's `test` check holds production deploys.
  test.each([
    ["refs/heads/main", true],
    ["refs/heads/main-fix", false],
  ])("%s runs every test: %s", async (ref, all) => {
    vi.stubEnv("GITHUB_REF", ref);
    await test_selection();
    expect(blacksmith).toHaveBeenCalledWith(
      expect.objectContaining({ runAllTests: all })
    );
  });
});
