// runs only the tests a change affects, on github actions (blacksmith runners).
// the plugin records which files and functions each test file used and compares
// the checkout with the last record. `main` runs every test, so one a branch
// wrongly skipped still fails there. that run also saves the record branches
// start from.

export const selects_tests = () => process.env.GITHUB_ACTIONS === "true";

// what a test uses that the plugin cannot see, relative to apps/platform.
// in node tests a relative `import.meta.glob`, an `fs` read and a node child
// process are tracked without a rule. these are not: a glob from the project
// root, a file added to a glob a browser test loads, a stylesheet that
// `src/index.css` imports and a file the browser fetches.
const untracked: Record<string, string | string[]> = {
  "src/components/chrome/public-chrome.test.ts": "src/routes/**",
  "src/__tests__/openapi/spec.test.ts": [
    "src/routes/**",
    "../partner-api/src/routes/**",
  ],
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
