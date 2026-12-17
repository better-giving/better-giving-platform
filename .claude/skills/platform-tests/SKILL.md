---
name: platform-tests
description: "Use when writing, modifying, or reviewing component tests, integration tests, or route tests in the apps/platform React Router v7 web app. Triggers on *.test.tsx, *.test.ts files."
globs:
  - "apps/platform/{src,lib,.server}/**/*.test.tsx"
  - "apps/platform/{src,lib,.server}/**/*.test.ts"
---

# Platform Tests — Vitest Browser Mode

**Jurisdiction: `apps/platform/`.** Every path in this skill is relative to `apps/platform/`; run the commands from there (`pnpm --filter platform exec …` from the repo root works too).

Two vitest projects, and the **file extension picks the project**: `*.test.ts` runs in the `node` project (forks, no browser — server modules, helpers, PGlite, sweeps), `*.test.tsx` runs in the `browser` project (real headless Chromium via `@vitest/browser` + Playwright, rendered with `vitest-browser-react`). A component test is `.tsx` and earns chromium by rendering; a test that never renders is `.ts`. No jsdom, no happy-dom, no `@testing-library/*` — a jsdom + RTL project was piloted on 5 files 2026-09-06 and reverted: no speedup (chromium amortizes one startup, jsdom pays setup per file), Ark UI's combobox does not type under user-event, and Tailwind 4's stylesheet fails jsdom's CSS parser so `hidden` passes `toBeVisible`.

Setup is **two** files: `src/setup-tests-browser.ts` (MSW worker, queue event reset) and `src/__tests__/mocks/payment.tsx` (global payment-provider mocks — where a stripe/paypal mock you didn't write comes from).
Config: `vite.config.ts` → `test.browser`. Env comes from `.env.test`.

`check_env` (`utils/check-env.ts`) resolves `.env*` from the platform package
directory, not the launch directory, so a run started anywhere works — the
`.env*` files exist only in `apps/platform`, and a cwd-keyed `loadEnv` silently
found none of them when vitest was started from the repo root. Note process env
beats the file: an `APP_SESSION_SECRET` exported in your shell overrides
`.env.test` for the whole run.

Tests live under `src/`, `lib/` and `.server/`; `jobs/` has only `*.node.test.ts`.

`src/__tests__/fixtures/` is the home for a fixture two or more test files share (seeds, builders, run wrappers) — `settlement.ts` and `funds.ts` are seeds, taking `db` as their first argument. A `vi.mock` factory cannot move there: it is hoisted above every import, so a factory closing over an imported binding hits the TDZ. Mock blocks stay in each test file; take the db and the captured-event array as arguments instead. A seed whose defaults differ per file is wrapped locally (`const seed_npo = (o) => insert_npo(db(), { registration_number: "EIN-FUNDS", ...o })`), which keeps the call sites unchanged.

Two files testing sibling components with the same shape share a **behavior contract** instead: `lead-form-contract.tsx` exports `describe_lead_form(Component, case)`, which each file calls at top level with its own labels, values and error map. A behavior earns a place there only when both files assert it today — what one file asserts alone stays in that file. The same shape across the six donation method forms is `src/components/donation/methods/form-contract.test.tsx`, a `test.each` over the methods for the behaviors every form shares (error surface, amount rehydration, tip default and rehydration); each method's own `form.test.tsx` keeps only what is unique to it.

`src/__tests__/conformance/walk.ts` is the corpus the seven `*-conformance.node.test.ts` sweeps read: `sources_of(import.meta.url)` returns every `.ts`/`.tsx`/`.css` file under `apps/platform/src` and `packages/ui/src` as `{ file, text }`, skipping the caller (which spells its own needles out). Pass a second argument to transform each file's text first — the elevation and motion sweeps blank comments that way, because the token file's prose quotes the very classes they search for.

## Running Tests

Always use `--bail 1` to fail fast on first error:

```bash
# from apps/platform/
pnpm exec vp test run --bail 1 src/path/to/test.test.tsx
```

Every test file imports `{ describe, expect, test, vi }` from `"vitest"` explicitly despite `globals: true` — line 1 of any new file.

`fileParallelism: false` and `testTimeout: 15_000` (`vite.config.ts`), so files run one at a time and a slow flow needs no custom timeout until it passes 15s. A second concurrent vitest run takes the next free port (`api.strictPort: false` in `vite.config.ts`; without it vitest pins 63315 and the second run dies with `Port 63315 is already in use`).

## Rendering

`render()` is async and returns the scoped `screen` object with all locator methods.

```tsx
import { render } from "vitest-browser-react";

const screen = await render(<MyComponent />);
```

**Never** import `screen` from a global — always use the return value of `render()`.

## Locator Queries

Queries are on the `screen` object returned by `render()`. They return **locators** (not DOM elements) that auto-retry on interaction.

| Priority | Query | Use for |
|----------|-------|---------|
| 1 | `screen.getByRole("button", { name: /submit/i })` | buttons, tabs, radios, switches, comboboxes, dialogs, links |
| 2 | `screen.getByLabelText(/first name/i)` | form fields with visible labels |
| 3 | `screen.getByPlaceholder(/enter amount/i)` | inputs without visible labels |
| 4 | `screen.getByText(/please enter/i)` | non-interactive text, validation messages |
| 5 | `screen.getByTestId("donate-methods")` | last resort — no accessible role/label |

Additional locator methods: `getByAltText`, `getByTitle`.

### No `getAllBy*` — use locator methods

There is no `getAllByRole`, `getAllByText`, etc. A single `getBy*` returns a locator that can match multiple elements:

```tsx
// index into matches
screen.getByRole("button", { name: /save/i }).nth(0).click();
screen.getByRole("option").first().click();

// get all as locator array
const links = screen.getByRole("link", { name: /edit/i }).all();

// get all as DOM elements (for length checks, iteration)
screen.getByRole("row").elements().length;

// count via container (alternative)
screen.container.querySelectorAll('[data-testid="incrementer"]').length;
```

### Strict mode — use `{ exact: true }` for ambiguous text

Locators match **substrings** by default (`browser.locators.exact: false` in `vite.config.ts`; vitest 5's own default is exact). `getByText("tip")` matches "tip", "Tips", "Tooltip". Use `{ exact: true }` when the text is common:

```tsx
screen.getByText("tip", { exact: true })
screen.getByText("US", { exact: true }) // avoids matching "USD"
screen.getByRole("heading", { name: "Active", exact: true }) // avoids "Inactive"
```

A wait for a button to return from its pending label is the case that bites: `name: "Submit"` without `exact` already matches "Submitting…", so the wait resolves at once and the test reads state mid-flight.

`exact: true` is **whole-string**, and vitest 4 ignored the option where 5 enforces it — so a prefix written under 4 passed and now fails. `getByText("Car", { exact: true })` does not match a cell reading "Card": pass the whole string, or drop `exact` to match the substring.

### Scoped locators

```tsx
// scoped locator (within equivalent)
const { locator } = await render(<Component />);
await locator.getByRole("button").click();

// or use page.elementLocator for raw DOM scoping
import { page } from "vitest/browser";
const panel = screen.getByRole("tabpanel").element();
page.elementLocator(panel).getByRole("button").click();
```

### Checking element absence

```tsx
// .query() returns element or null (no throw)
const el = screen.getByText("gone").query();
expect(el).toBeNull();

// or negative assertion with auto-retry
await expect.element(screen.getByText("gone")).not.toBeInTheDocument();
```

## Interactions

Call methods **directly on locators**. No `userEvent.setup()` needed.

```tsx
await screen.getByRole("button", { name: /submit/i }).click();
await screen.getByPlaceholder(/amount/i).fill("100");
await screen.getByRole("combobox").clear();
await screen.getByRole("option", { name: /usd/i }).click();
```

Available locator methods: `click()`, `dblClick()`, `tripleClick()`, `fill(text)`, `clear()`, `hover()`, `unhover()`, `selectOptions(values)`, `dropTo(target)`.

For **keyboard input** or special keys, use `userEvent` from vitest:

```tsx
import { userEvent } from "vitest/browser";

await userEvent.keyboard("{Enter}");
await userEvent.tab();
await userEvent.type(element, "text{Enter}");
```

### fill vs type

- `fill(text)` — fast, replaces input value. Use by default.
- `userEvent.type(element, text)` — slow, simulates keystrokes. Use only when you need special key syntax like `{Enter}`, `{Backspace}`, `{Shift}`.

### Combobox pattern

`clear()` then `fill()` works on the editable comboboxes here — `src/components/donation/donor-step.test.tsx:103-105` does exactly that against the country field:

```tsx
await screen.getByRole("combobox", { name: /country/i }).clear();
await screen.getByRole("combobox", { name: /country/i }).fill("Canada");
await screen.getByRole("option", { name: /canada/i }).click();
```

If a specific combobox is genuinely non-editable and `clear()` throws on it, fall back to click + backspace loop — and name that component here when you find one:

```tsx
const combo = screen.getByRole("combobox");
await combo.click();
const val = combo.query()?.getAttribute("value") ?? "";
for (let i = 0; i < val.length; i++) {
  await userEvent.keyboard("{Backspace}");
}
```

### Ark UI dialog Escape race

Ark UI's dismissable layer (zag-js) attaches its document-level `keydown` listener via a deferred `requestAnimationFrame`. A single `userEvent.keyboard("{Escape}")` fired right after render races that registration — flaky pass/fail. Retry the dispatch inside `vi.waitFor` until the modal actually unmounts:

```tsx
await vi.waitFor(() => {
  document.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
  );
  expect(document.body).not.toMatchTextContent("modal body");
});
```

That synthetic event isn't `cancelable`, so zag's `preventDefault()` does nothing: fine for proving a dialog closes, wrong for proving a `busy` dialog *stays open* — it closes anyway and the test goes red for no product reason. For a "stays open" assertion, wait for the layer with `layer_ready()` (`src/__tests__/fixtures/layer-ready.ts`), then press with `userEvent.keyboard("{Escape}")` (or dispatch with `cancelable: true`).

### A press right after a route change

A single press, as a person makes it, is the test. When one press on a new route is swallowed intermittently, the component is carrying state across records: per-record state reset in a `useEffect` (a submit latch, a "sent" flag) lags the new route's paint, so the press lands on the old record's state. That is a product bug, fixed in the component: key it by the record id so the state starts fresh within the render (`src/pages/platform-admin/redeem-requests/prompt.tsx`, `<Content key={tx_id} …>`). A press retried inside `vi.waitFor` passes over exactly the click a person loses.

### Dialog backdrop blocking clicks

Modals are **Ark UI** — `src/components/route-modal.tsx` renders `Dialog.Backdrop` as a `fixed inset-0 z-50` layer, which Playwright's actionability check reads as intercepting pointer events. (Several in-repo test comments call this a "base-ui inert overlay"; Base UI is not a dependency — the attribution is wrong, the technique is right.) For buttons/links inside dialogs, use native DOM click with an `as HTMLElement` cast (`.element()` returns `SVGElement | HTMLElement`):

```tsx
// playwright click blocked by the backdrop:
await screen.getByRole("button", { name: /proceed/i }).click(); // TimeoutError!

// fix: native DOM click bypasses actionability checks
(screen.getByRole("button", { name: /proceed/i }).element() as HTMLElement).click();
```

### Raw DOM access from locators

Locators are not DOM elements. `.element()` returns `SVGElement | HTMLElement` — cast to `HTMLElement` when accessing HTML-specific properties like `.click()`, `.textContent`, `.closest()`, etc.

```tsx
// get raw DOM node — cast when needed
const el = screen.getByRole("button", { name: /save/i }).element() as HTMLElement;
el.parentElement?.querySelector("span");

// async — wrap in vi.waitFor if element may not exist yet
await vi.waitFor(() => {
  const el = screen.getByRole("link", { name: /edit/i }).element();
  expect(el.getAttribute("href")).toContain("/edit");
});
```

## Assertions

Use `expect.element()` for **auto-retrying** DOM assertions. It polls until the condition passes or timeout.

```tsx
await expect.element(screen.getByText("Hello")).toBeVisible();
await expect.element(screen.getByRole("button")).toBeDisabled();
await expect.element(screen.getByRole("radio", { name: /monthly/i })).toBeChecked();
await expect.element(screen.getByRole("combobox")).toHaveValue("USD");
await expect.element(screen.getByPlaceholder(/amount/i)).toHaveValue("");
await expect.element(screen.getByText("gone")).not.toBeInTheDocument();
```

Custom timeout/interval:

```tsx
await expect.element(screen.getByText("slow"), { timeout: 5000 }).toBeVisible();
```

Available matchers: `toBeVisible()`, `toBeInTheDocument()`, `toMatchTextContent()` (substring or regex; `toHaveTextContent()` is exact-equality only), `toHaveAttribute()`, `toHaveClass()`, `toHaveStyle()`, `toBeDisabled()`, `toBeEnabled()`, `toBeChecked()`, `toHaveValue()`, `toHaveDisplayValue()`, `toHaveFocus()`, `toContainHTML()`.

### When to use `vi.waitFor` instead

`expect.element` only works with locators. For non-locator assertions (DOM queries, counts, spy checks):

```tsx
await vi.waitFor(() =>
  expect(screen.container.querySelectorAll('[data-testid="item"]').length).toBe(4)
);

await vi.waitFor(() =>
  expect(don_set_mock).toHaveBeenCalledOnce()
);
```

### No findBy, no waitFor for elements

**Never use `findBy*`** — locators + `expect.element` replace them entirely.
**Never use `waitFor(() => getBy*())`** — `expect.element(getBy*()).toBeVisible()` does the same with auto-retry.

## Route-Aware Rendering

Components using `useLoaderData`, `useActionData`, or route hooks need `createRoutesStub`.

```tsx
import { createRoutesStub } from "react-router";

const Stub = createRoutesStub([
  {
    path: "/register/:regId",
    children: [
      {
        path: "1",
        Component: ContactDetails,
        loader: () => mock_data,
        action: update_action("2"),
      },
      { path: "2", Component: () => <div data-testid="step-2" /> },
    ],
  },
]);
const screen = await render(<Stub initialEntries={[`/register/${id}/1`]} />);
```

### Middleware context

```tsx
const Stub = createRoutesStub([{
  path: "/admin/:id/edit",
  Component: EditPage,
  loader,
  action,
  middleware: [
    async ({ context }, next) => {
      context.set(admin_ctx, npo_id);
      return next();
    },
  ],
}]);

const screen = await render(
  <Stub
    initialEntries={[`/admin/${id}/edit`]}
    future={{ v8_middleware: true }}
  />
);
```

## Module Mocking

Use `vi.hoisted()` for mutable mock values referenced by `vi.mock()`.

```tsx
const setter_mock = vi.hoisted(() => vi.fn());
const state_mock = vi.hoisted(() => ({ value: {} }));

vi.mock("../../context", () => ({
  use_hook: vi.fn().mockImplementation(() => ({
    state: state_mock.value,
    setter: setter_mock,
  })),
}));

// mutate before render
state_mock.value = { /* new state */ };
const screen = await render(<Component />);
```

### DB mock (integration tests)

Proxy-based mock defers property access until `beforeAll` creates the PGLite instance. Paths below are for a test in `src/`; from a test **inside `.server/`** use the relative sibling path instead (`../pg/db`, `../pg/test-utils/pglite`) — see `apps/platform/CLAUDE.md`.

```tsx
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
vi.mock("$/pg/db", () => {
  return {
    db: new Proxy({} as any, {
      get(_, prop) { return test_db.current!.db[prop]; },
    }),
  };
});

beforeAll(async () => {
  const { create_test_db } = await import("$/pg/test-utils/pglite");
  test_db.current = await create_test_db();
});
```

### Two-writer races (dedupe keys, compare-and-set)

A test that two concurrent writes produce one dedupe key passes whenever both land in the same millisecond, whether or not the compare-and-set exists — the keys carry a timestamp. Fake only `Date` and move the clock 1ms on every write through the db proxy, so each writer stamps a different time and only the compare-and-set can collapse them (`src/routes/_app.register.$reg_id._steps.5/submit-action.test.ts`):

```tsx
const test_db = vi.hoisted(() => ({
  current: null as TestDb | null,
  before_update: () => {},
}));
// inside the $/pg/db proxy's get():
if (prop === "update") test_db.before_update();

// in the race test
vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-09-01") });
test_db.before_update = () => vi.setSystemTime(Date.now() + 1);
```

Reset `before_update` to a no-op in `afterEach`. Freezing the clock instead makes the test unable to fail: two writers without the compare-and-set then share one key too.

### Queue mock (integration tests)

Files importing `$/kit/queue` transitively read `process.env` (via `$/env`). Server modules read `process.env.X` at module scope because they also run on node, and vitest defines each `test.env` key only as `import.meta.env.X`. The browser project therefore adds a `process.env.<KEY>` define per key (`vite.config.ts`), so those reads are literals in the bundle — there is no `process` polyfill, and a `process.env: {}` catch-all sits under the per-key defines so a key absent from `env` reads `undefined` rather than throwing `ReferenceError: process is not defined`; this skill typically still mocks the queue itself to assert enqueued payloads:

`$/kit/queue` has **no `queue` export** — its exports are flat and named (`enqueue`, `schedule`, `don_dist`, `DEDUPE_WINDOW_MS`, `in_dedupe_window`). Mock the ones the SUT imports, or use `make_queue_mock` from `#/__tests__/fixtures/queue`:

```tsx
vi.mock("$/kit/queue", () => ({ enqueue: vi.fn() }));

// browser integration tests capturing Cloudflare queue envelopes
vi.mock("$/kit/queue", async () =>
  (await import("#/__tests__/fixtures/queue")).make_queue_mock()
);
```

## Signed cookies — don't mock the secret away

`.server/env.ts` throws at module load if `APP_SESSION_SECRET`,
`APP_COOKIE_SECRET` or `APP_API_ENCRYPTION_KEY` is missing, so consumers read
`app.session_secret` directly and the type is honest. Without that a missing
secret is invisible — `secrets: [undefined]` is a non-empty array, so
react-router reads the cookie as signed, no warning fires, and the miss
surfaces 15s later as `DataError: HMAC key data must not be empty` on a heading
that never renders.

Consequence for tests: a file that imports `$/env` transitively without mocking
it now fails at **import** when a key is unset, not at use. `vi.mock("$/env",
factory)` never evaluates the real module, so files that mock it are unaffected.

Most route tests mock `#/.server/toast` (~20 of them) or `$/env` outright, which
takes them off this path entirely. `src/__tests__/donation-settlement.test.tsx`
and `src/__tests__/fund-donation-settlement.test.tsx` deliberately mock neither
— they are the suite's only real coverage of cookie signing in the browser.
Leave them unmocked.

## MSW in Browser Mode

Global handlers in `src/setup-tests-browser.ts` via `setupWorker` (not `setupServer`).

Override per test with `mswWorker.use(handler)` — `setup-tests-browser.ts:67-68` calls `resetHandlers()` in `afterEach`, so overrides don't leak:

```tsx
import { mswWorker } from "#/setup-tests-browser";

mswWorker.use(don_intents_error_handler);
```

Reach for a fetch spy only when the call bypasses MSW (`src/__tests__/registration.test.tsx:221` is the in-repo case):

```tsx
vi.spyOn(globalThis, "fetch").mockImplementationOnce(() =>
  Promise.resolve(Response.json({ error: "slug taken" }, { status: 400 }))
);
```

### Queue event capture

```tsx
import { clear_queue_events, get_queue_events } from "#/__tests__/fixtures/queue";

// assert queue jobs fired
const events = get_queue_events();
expect(events).toContainEqual(
  expect.objectContaining({ id: "reg-updated" })
);
```

## Integration Test Principles

**Assert via UI, not DB** — in route/page integration tests, the rendered page IS the proof and a direct DB query is redundant. Query-level tests under `.server/pg/queries/` assert rows directly; that's their job.

**After submit**: wait for loader revalidation:
```tsx
await expect.element(screen.getByDisplayValue("New tagline")).toBeVisible();
await vi.waitFor(() =>
  expect(screen.getByRole("button", { name: /submit/i }).element()).toBeDisabled()
);
```

**Cross-page verification**: use `cleanup` from `vitest-browser-react`, render the consumer page, assert updated values:
```tsx
import { cleanup, render } from "vitest-browser-react";

// after asserting page A...
await cleanup();
const screen2 = await render(<PageB />);
await expect.element(screen2.getByText("updated")).toBeVisible();
```

## Test Structure: User Flows Over Render Tests

**Before writing any test, exhaust the user flow edge cases.** Map every path: happy path, validation failures, cross-role interactions. Write tests for flows — not isolated renders.

**Never write standalone "renders X" tests.** Every assertion belongs inside a user-flow test. Fold render assertions into the flow: assert structure before acting, assert updates after.

```tsx
// RIGHT: one flow that covers render + interaction
it("user sees balance, transfers, balances update", async () => {
  /* seed, render, assert structure + $1,000, click Transfer,
     fill amount, submit, assert $500 savings + $500 investments */
});
```

**Cross-page flows are highest-value.** Act on page A, `await cleanup()`, render page B, assert.

## Common Mistakes

| Mistake | Fix |
|---------|-----|
| `render(<C />)` without `await` | `const screen = await render(<C />)` |
| global `screen` import | use `screen` from `await render()` return value |
| `getAllByRole` / `getAllByText` | no `getAllBy*` — use `getByRole(...).nth(0)`, `.all()`, `.elements()` |
| `getByText("tip")` matches "Tips" too | add `{ exact: true }` for ambiguous short strings |
| waiting for `name: "Submit"` after a submit | it already matches "Submitting…" — add `exact: true` |
| dedupe race passes with the compare-and-set removed | the writes share a millisecond — tick a faked `Date` 1ms per write (Two-writer races) |
| `userEvent.setup()` + `user.click()` | `locator.click()` directly on the locator |
| `findByRole` / `findByText` | `getByRole` + `expect.element().toBeVisible()` |
| `waitFor(() => getBy*())` | `await expect.element(getBy*()).toBeVisible()` |
| `expect(el).toBeInTheDocument()` | `await expect.element(locator).toBeInTheDocument()` |
| `user.type(input, "text")` | `input.fill("text")` (use `type` only for special keys) |
| `user.clear(combobox)` | `combobox.clear()` then `.fill()` directly on the locator |
| `screen.unmount()` between renders | `await cleanup()` from `vitest-browser-react` — `unmount` leaves stale container divs |
| click inside an Ark UI dialog times out | `(locator.element() as HTMLElement).click()` — native DOM click bypasses the `Dialog.Backdrop` overlay |
| `.parentElement` on a locator | `(locator.element() as HTMLElement).parentElement` — `.element()` returns `SVGElement \| HTMLElement`, cast when needed |
| `.element().click()` TS error | `.element()` returns `SVGElement \| HTMLElement`; cast to `HTMLElement` for `.click()`, `.closest()`, etc. |
| `.not.toBeInTheDocument({ timeout })` | `toBeInTheDocument()` accepts 0 args — put timeout on `expect.element(loc, { timeout })` instead |
| `.map(fn)` on `.elements()` type error | `.elements()` returns `(SVGElement \| HTMLElement)[]` — widen callback param to `Element` or cast |
| `vi.mock("$/kit/queue", () => ({ queue: {…} }))` | no `queue` export — mock the flat named exports (`enqueue`, `don_dist`, …) |
| querying DB directly after a route submit | assert via revalidated UI (query-level tests under `.server/pg/queries/` are the exception) |
| `import "node:crypto"` / `Buffer` | `globalThis.crypto.randomUUID()` / `btoa()`/`atob()` |
| asserting two field errors from one form submit | `valibotResolver` passes `abortPipeEarly: true` unless `criteriaMode: "all"` — only the **first** failing `v.check`/`v.partialCheck` in a pipe reports. Leave one field invalid per submission |
