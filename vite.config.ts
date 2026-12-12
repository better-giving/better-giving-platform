// the workspace root's config: lint (oxlint), format (oxfmt) and the staged-file
// hook. vp reads `lint` and `fmt` from here for every member (a member's own
// block is ignored), so a rule or an ignore for one member is an override with a
// root-relative glob, never a block in that member's vite.config.ts.
// the shared task definitions stay in vite.tasks.ts: members import their
// helpers, and a member importing this file would drag its lint and staged
// blocks into every `vp run` task-graph read.
import { readFileSync } from "node:fs";
import { defineConfig } from "vite-plus";

// every file the design registry installed into @better-giving/ui. the
// registry owns them and `bg-design diff --check` keeps them identical to its
// copy, so neither lint nor format may touch them.
const registry = JSON.parse(
  readFileSync(new URL("./packages/ui/bg-design.json", import.meta.url), "utf8")
) as { dir: string; items: Record<string, { files: Record<string, string> }> };
const registry_owned = Object.values(registry.items).flatMap((item) =>
  Object.keys(item.files).map((file) => `packages/ui/${registry.dir}/${file}`)
);

// paths no tool should touch: generated, vendored or served as-is, and
// artifacts a build writes.
const generated = [
  ...registry_owned,
  "**/package.json",
  "**/*.{md,mdx,yaml,yml,html}",
  "**/*.svg",
  "packages/ui/src/styles/themes/**",
  "apps/platform/public/scripts/**",
  "apps/platform/src/scripts/**/*.json",
  "apps/platform/.server/pg/migrations/**",
  "apps/platform/public/mockServiceWorker.js",
  "apps/platform/src/types/sanity.types.ts",
  "apps/platform/public/.well-known/**",
  "apps/platform/public/funding.json",
  "apps/blog/.sanity/**",
  "apps/blog/dist/**",
  "apps/emails-preview/.react-email/**",
  "packages/chariot/src/generated/**",
  "packages/chariot/dist/**",
  "packages/paypal/src/generated/**",
  "packages/paypal/dist/**",
  "packages/paypal/specs/**",
  "packages/crypto/dist/**",
  "packages/crypto/src/generated/tokens/**",
  "packages/stocks/dist/**",
  "packages/stocks/src/generated/**",
  "packages/ui/dist/**",
];

// paths Oxfmt would still reformat (Biome kept multi-line export lists and a
// different import order inside a line). take an entry off as its directory is
// reformatted. each entry is at most 80 files, and they do not overlap.
const not_yet_formatted = [
  "apps/platform/src/routes/**",
  "apps/platform/src/{components,pages,__tests__,types,.server,hooks,errors,constants}/**",
  "apps/platform/src/*.ts",
  "apps/platform/{.server,lib}/**",
  "apps/platform/{react-router,cloudflare}.config.ts",
  "apps/docs/cloudflare.config.ts",
  "packages/ui/src/**",
  "packages/{paypal,brand}/src/**",
  "apps/design-sync/.design-sync/**",
  ".claude/skills/verify-platform/scripts/**",
];

export default defineConfig({
  fmt: {
    // biome's formatter options, spelled out: 2-space indent, 80 columns,
    // double quotes, semicolons, es5 trailing commas.
    useTabs: false,
    tabWidth: 2,
    printWidth: 80,
    singleQuote: false,
    semi: true,
    trailingComma: "es5",
    arrowParens: "always",
    bracketSpacing: true,
    objectWrap: "preserve",
    endOfLine: "lf",
    insertFinalNewline: true,
    sortPackageJson: false,
    ignorePatterns: [...generated, ...not_yet_formatted],
    sortImports: {
      newlinesBetween: false,
      // biome's order: packages, then the three aliases in this order, then
      // relative paths farthest first.
      customGroups: [
        { groupName: "alias_hash", elementNamePattern: ["#/**"] },
        { groupName: "alias_at", elementNamePattern: ["@/**"] },
        { groupName: "alias_dollar", elementNamePattern: ["$/**"] },
      ],
      groups: [
        "builtin",
        "external",
        "alias_hash",
        "alias_at",
        "alias_dollar",
        "parent",
        "sibling",
        "index",
        "style",
        "unknown",
      ],
    },
  },
  lint: {
    // type-aware rules and `typeCheck` stay off: tsrs does not resolve this
    // repo's tsconfig `paths` aliases (TS2307 on `#/`, `$/`, `@/`), and every
    // member's `typecheck` task runs tsc, which does.
    options: { typeAware: false, typeCheck: false },
    // biome's recommended groups map to oxlint's correctness category (its
    // default), with the react and a11y plugin rules biome ran as well.
    plugins: ["typescript", "react", "jsx-a11y", "oxc", "import", "unicorn"],
    categories: { correctness: "error" },
    rules: {
      // the automatic jsx runtime needs no React in scope
      "react/react-in-jsx-scope": "off",
      "typescript/no-explicit-any": "off",
      "react/no-array-index-key": "off",
      "typescript/no-non-null-assertion": "off",
      "typescript/consistent-type-imports": [
        "warn",
        { disallowTypeAnnotations: false },
      ],
      // jsx-a11y rules Biome's a11y set had no counterpart for. each flags markup the a11y review already settled: an explicit
      // role where no native element carries the same semantics, a control
      // named by an `aria-label` the rule cannot trace, `aria-invalid` on the
      // native radio input.
      "jsx-a11y/prefer-tag-over-role": "off",
      "jsx-a11y/control-has-associated-label": "off",
      "jsx-a11y/role-supports-aria-props": "off",
      // the drop zone's drag handlers sit on a label
      "jsx-a11y/no-noninteractive-element-interactions": "off",
      // oxlint's React Compiler rules: the app does not run the compiler, so
      // their findings are not defects here.
      "react/refs": "off",
      "react/purity": "off",
      "react/immutability": "off",
      "react/set-state-in-effect": "off",
      "react/globals": "off",
      "react/incompatible-library": "off",
      "react/preserve-manual-memoization": "off",
      "react-hooks/exhaustive-deps": "warn",
      "react/rules-of-hooks": "off",
      // Biome's noDangerouslySetInnerHtml and noDocumentCookie
      "react/no-danger": "error",
      "unicorn/no-document-cookie": "error",
      // the other unicorn rules the plugin brings have no Biome counterpart
      "unicorn/no-useless-spread": "off",
      "unicorn/no-useless-fallback-in-spread": "off",
      "unicorn/no-invalid-fetch-options": "off",
      "unicorn/no-empty-file": "off",
      "unicorn/prefer-string-starts-ends-with": "off",
      // names starting with `_` and a destructure's rest siblings are exempt
      "no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          ignoreRestSiblings: true,
        },
      ],
    },
    ignorePatterns: [...generated],
  },
  // what the pre-commit hook (.vite-hooks/pre-commit -> `vp staged`) runs on
  // the staged files. a command gets the matched paths appended.
  //
  // blog-types (schema.json, types.ts, queries.ts) are committed artifacts,
  // regenerated manually out of band: pnpm --filter blog schema && typegen.
  // there is no drift guard: forgetting to regen ships stale types until the
  // next run.
  //
  // each member is type-checked under its own tsconfig, because the repo root
  // has none (only tsconfig.base.json), so tsc-files is anchored with -p. the
  // built members (paypal, chariot, crypto, stocks) have no hook: their build
  // in `vp run` and CI is the type gate, and vp check below still covers their
  // staged files.
  staged: {
    // format + lint, fixing in place
    "*.{ts,tsx,css}": "vp check --fix",
    // blog-types has no standalone tsconfig: its query overloads only mean
    // anything in platform's program, so it is checked under platform's
    // (jsx, paths, react-router types).
    "{apps/platform/**/*.{ts,tsx},packages/types/blog/**/*.ts}":
      "pnpm exec tsc-files -p apps/platform/tsconfig.json",
    // sanity: jsx=preserve, dom lib
    "apps/blog/**/*.{ts,tsx}": "pnpm exec tsc-files -p apps/blog/tsconfig.json",
    // jsx=react-jsx, dom lib
    "packages/emails/**/*.{ts,tsx}":
      "pnpm exec tsc-files -p packages/emails/tsconfig.json",
    "apps/emails-preview/**/*.{ts,tsx}":
      "pnpm exec tsc-files -p apps/emails-preview/tsconfig.json",
    // source-only member, dom lib, jsx=react-jsx
    "packages/ui/**/*.{ts,tsx}":
      "pnpm exec tsc-files -p packages/ui/tsconfig.json",
    // the previews are compiled by esbuild, which does not typecheck: a
    // preview passing a prop the component dropped builds, renders, and
    // silently shows less than it should. this is the only thing that
    // catches it before it reaches the design project.
    "apps/design-sync/**/*.{ts,tsx}":
      "pnpm exec tsc-files -p apps/design-sync/tsconfig.json",
    // extends the base, no dom/jsx
    "packages/brand/**/*.{ts,tsx}":
      "pnpm exec tsc-files -p packages/brand/tsconfig.json",
    // colors.ts mirrors colors.css and themes/default.css (the registry copies
    // in packages/ui) by hand-run generation, not a build step, so this is the
    // only thing enforcing they stay in lockstep at commit time. the staged
    // paths land in $1.. and are unused.
    "{packages/brand/**/*.{ts,css},packages/ui/src/styles/colors.css,packages/ui/src/styles/themes/*.css}":
      "sh -c 'pnpm --filter @better-giving/brand test' sh",
  },
});
