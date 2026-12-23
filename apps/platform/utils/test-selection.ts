// runs only the tests a change affects, on github actions (blacksmith runners).
// the plugin records which files and functions each test file used and compares
// the checkout with the last record. `main` runs every test, because its `test`
// check holds production deploys; that run also saves the record branches
// start from.

export const selects_tests = () => process.env.GITHUB_ACTIONS === "true";

// what a test uses that the plugin cannot see, relative to apps/platform.
// in node tests a relative `import.meta.glob`, an `fs` read and a node child
// process are tracked without a rule. a glob from the project root, any glob a
// browser test loads, a stylesheet that `src/index.css` imports and a file the
// browser fetches are not.
const untracked: Record<string, string | string[]> = {
  "src/components/chrome/public-chrome.test.ts": "src/routes/**",
  ".server/openapi/spec.test.ts": "src/routes/**",
  "**/*.test.tsx": [
    "src/**/*.css",
    "../../packages/ui/src/**/*.css",
    "../../packages/ui/src/styles/fonts/**",
    "public/mockServiceWorker.js",
  ],
};

// imported on use, so a build or a local run never loads the plugin.
export const test_selection = () =>
  import("@useblacksmith/vitest").then(({ default: blacksmith }) =>
    blacksmith({
      runAllTests: process.env.GITHUB_REF === "refs/heads/main",
      dependencies: untracked,
    })
  );
