import { fileURLToPath } from "node:url";
import { check_env } from "./check-env";
import { scrub_ambient_credentials } from "./scrub-test-env";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

// workerd's module is not installable under node: vitest gets an empty `env`,
// and tests hand a binding to the code that takes one.
export const worker_mock = {
  "cloudflare:workers": here(
    "../.server/__tests__/mocks/cloudflare-workers.ts"
  ),
};

// the vitest block of a member whose tests all run on node. apps/platform
// has a browser project too and writes its own.
export const node_tests = (folders: string[]) => {
  // `vp run` evaluates a member's config outside vitest to read its tasks
  const env = process.env.VITEST ? { ...check_env("test", false) } : {};
  scrub_ambient_credentials(env);
  return {
    environment: "node" as const,
    // check-env.test.ts calls process.chdir(), which throws off the main thread
    pool: "forks" as const,
    setupFiles: [here("./setup-tests-node.ts")],
    include: folders.map((folder) => `${folder}/**/*.test.ts`),
    alias: worker_mock,
    env,
    globals: true,
    // pglite boot exceeds the 5s default.
    testTimeout: 15_000,
    // spies-only: leaves module-scope `vi.fn().mockResolvedValue(...)`
    // implementations intact across tests.
    restoreMocks: true,
  };
};
