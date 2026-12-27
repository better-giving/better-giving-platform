# emails

React Email templates as a pure component library, workspace member `emails` (private). `src/` only — templates + shared components, no build tooling, no deploy.

- **platform** imports it via `workspace:*` — the package exports raw source (`exports: "./src/index.ts"`), so there's no build/`dist`; platform's compiler transpiles the `.tsx`. `src/index.ts` is the barrel (`export * as <name>` per template + `export type * from "./types"`).
- external deps are only `react` + `react-email` (the primitives). No `next`/`@react-email/ui` — that preview toolchain lives in the `emails-preview` member.
- **error copy**: a **quoted reason** — text relayed from elsewhere, a processor's error message or a reviewer's rejection reason — renders as `ErrorBand` (`src/components/error-band.tsx`), never bare coloured text. Inline emphasis on a number or phrase inside a sentence we wrote stays coloured text.
- **facts**: a label and its value are a `KeyValue`, never text joined with colons, bullets or parentheses; what qualifies the value goes in its `note`, and `KeyValues` spaces a run of them. an amount shown with its currency code goes through `src/components/amount.tsx`, which sets every code but USD as a tinted chip; a dollar-only figure is written with `$`. an id is a `Code`, a pretty-utc date a `UtcDate`, a line of a sum a `SumLine`; a label drawn outside those takes a `TextColon`, which keeps "label: value" in the text part. a table of records sets its own cells. `format_amount` is for subjects, which are plain text. the donation receipt is the exception, by the owner's choice: its facts are lines of text, a bold label, a colon and the value (`Row` in `src/templates/donation-receipt.tsx`), a program is a small gray line under its nonprofit, its amounts are text with no chip, a non-usd one followed by its worth in dollars in gray, and its date is plain text. its ids are still `Code`s. no lint rule or test sweeps for these.
- **previewing templates** lives in the sibling `emails-preview` member (`pnpm dev:emails-preview`), which depends on this package and renders each template. See `emails-preview/CLAUDE.md`.

## Code Style

- casing: `snake_case` (vars/fns), `PascalCase` (components), `kebab-case` (filenames)
- component props: declare a named interface (`IFoo`)
