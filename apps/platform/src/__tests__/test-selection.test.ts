import { existsSync } from "node:fs";
import { afterEach, describe, expect, test, vi } from "vitest";
import vite_config from "../../vite.config";

const { blacksmith } = vi.hoisted(() => ({ blacksmith: vi.fn() }));
vi.mock("@useblacksmith/vitest", () => ({ default: blacksmith }));

// loads the config with its plugins and returns the test task's cache setting.
async function load_task_cache() {
  const config =
    typeof vite_config === "function"
      ? vite_config({ command: "serve", mode: "test" })
      : vite_config;
  if (config instanceof Promise) {
    throw new Error("expected synchronous vite config");
  }
  // the plugin is imported on use, so its options exist once this settles.
  await Promise.all(config.plugins ?? []);
  const task = config.run?.tasks?.["task:test"];
  if (!task || typeof task !== "object" || !("cache" in task)) {
    throw new Error("expected a task:test object with a cache setting");
  }
  return task.cache;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("test selection", () => {
  // a cached pass covers only the files its tests opened, so replaying one
  // would skip the tests a later change needs.
  test("task:test is never replayed from cache in ci", async () => {
    vi.stubEnv("GITHUB_ACTIONS", "true");
    expect(await load_task_cache()).toBe(false);
  });

  test("a local run keeps the task cache and never starts the plugin", async () => {
    vi.stubEnv("GITHUB_ACTIONS", undefined);
    expect(await load_task_cache()).toMatchObject({ env: expect.any(Array) });
    expect(blacksmith).not.toHaveBeenCalled();
  });

  // main's full run catches a test a branch wrongly skipped.
  test.each([
    ["refs/heads/main", true],
    ["refs/heads/main-fix", false],
  ])("%s runs every test: %s", async (ref, all) => {
    vi.stubEnv("GITHUB_ACTIONS", "true");
    vi.stubEnv("GITHUB_REF", ref);
    await load_task_cache();
    expect(blacksmith).toHaveBeenCalledWith(
      expect.objectContaining({ runAllTests: all })
    );
  });

  // the plugin ignores a rule whose test file is gone, so a rename would drop it.
  test("every rule for one test file names a file that exists", async () => {
    vi.stubEnv("GITHUB_ACTIONS", "true");
    await load_task_cache();
    const files = Object.keys(
      blacksmith.mock.lastCall?.[0].dependencies
    ).filter((key) => !key.includes("*"));
    expect(files).not.toEqual([]);
    expect(
      files.filter(
        (file) => !existsSync(new URL(`../../${file}`, import.meta.url))
      )
    ).toEqual([]);
  });
});
