---
name: platform-tests
description: "Use when writing, modifying, or reviewing component tests, integration tests, or route tests in the apps/platform React Router v8 web app. Triggers on *.test.tsx, *.test.ts files."
globs:
  - "apps/platform/src/**/*.test.tsx"
  - "apps/platform/{src,workers}/**/*.test.ts"
  - "apps/partner-api/{src,workers}/**/*.test.ts"
  - "packages/core/{lib,.server,config}/**/*.test.ts"
  - "apps/platform/jobs/**/*.node.test.ts"
---

# Platform Tests — Vitest Browser Mode

**Jurisdiction: `apps/platform/`.** Every path in this skill is relative to `apps/platform/`, except `$/` (`packages/core/.server/`) and `@/` (`packages/core/lib/`); run commands from there (`pnpm --filter platform exec …` from repo root works too). `packages/core` and `apps/partner-api` have a `node` project only, shared from `packages/core/config/node-tests.ts`; the rules for `*.test.ts` hold there too, run from that member's folder.

Two vitest projects, and the **file extension picks the project**: `*.test.ts` runs in `node` (forks, no browser — server modules, helpers, PGlite, sweeps), `*.test.tsx` runs in `browser` (headless Chromium via `@vitest/browser` + Playwright, rendered with `vitest-browser-react`). A component test is `.tsx` and earns Chromium by rendering; a test that never renders is `.ts`. No jsdom, no happy-dom, no `@testing-library/*` — a jsdom + RTL pilot (2026-09-06) was reverted: no speedup, Ark UI combobox failed to type under user-event, and Tailwind 4's stylesheet broke jsdom's CSS parser so `hidden` passed `toBeVisible`.

Setup files: `src/setup-tests-browser.ts` (MSW worker, queue event reset) and `src/__tests__/mocks/payment.tsx` (global payment-provider mocks — where a Stripe/PayPal mock you didn't write comes from) for `browser`; `src/setup-tests-node.ts` (ambient credential scrubbing and `PageTransitionEvent` polyfill) for `node`. Config: `vite.config.ts` → `test.projects`. Env comes from `.env.test`.

`check_env` (`packages/core/config/check-env.ts`) resolves `.env*` from the platform package directory, not cwd, so runs started from the repo root work. For declared keys, `.env.test` beats exported shell values; `packages/core/config/scrub-test-env.ts` (invoked from `vite.config.ts` and `src/setup-tests-node.ts`) scrubs ambient provider/cloud credentials and optional keys `.env.test` leaves unset so offline tests fail fast instead of reaching live services.

Tests live under `src/` and `workers/`; `jobs/` has only `*.node.test.ts`. Tests that need both the platform's code and the partner API's sit in `src/__tests__/partner-api/`.

`$/__tests__/fixtures/` holds server fixtures shared by two or more test files, and `src/__tests__/fixtures/` the ones only the platform's tests use (`funds.ts` and `settlement.ts` take `db` first). A `vi.mock` factory cannot move there: hoisting lifts it above imports, causing a TDZ error if it closes over an import. Keep `vi.mock` blocks in each test file and pass `db` and captured-event arrays as arguments. Wrap seeds locally when defaults differ per file (`const seed_npo = (o) => insert_npo(db(), { registration_number: "EIN-FUNDS", ...o })`).

Sibling components with the same shape share a **behavior contract** instead: `src/__tests__/fixtures/lead-form-contract.tsx` exports `describe_lead_form(Component, case)`, called at top level with each file's labels, values, and error map. A behavior belongs there only when both files assert it today; single-file behavior stays local. For the six donation method forms, `src/components/donation/methods/form-contract.test.tsx` runs `test.each` over shared behavior (error surface, amount rehydration, tip default and rehydration), while each method's `form.test.tsx` keeps what is unique to it.

`src/__tests__/conformance/walk.ts` feeds declared static conformance gates (`*-conformance.node.test.ts` and boundary fences): `sources_of(import.meta.url)` yields `{ file, text }` for every `.ts`/`.tsx`/`.css` file under `apps/platform/src` and `packages/ui/src`, skipping the caller. Pass a second argument to transform text first (elevation and motion sweeps strip comments because the token file's prose quotes those classes). Behavior tests import and exercise real symbols; reserve `sources_of` and `readFileSync` source scans for declared static conformance gates (never to grep internals, imports, or removed symbols).

## Running Tests

Always use `--bail 1` to fail fast on first error:

```bash
# from apps/platform/
pnpm exec vp test run --bail 1 src/path/to/test.test.tsx
```

Every test file imports `{ describe, expect, test, vi }` from `"vitest"` explicitly despite `globals: true` — line 1 of any new file.

`fileParallelism: false` on `browser` and `testTimeout: 15_000` (`vite.config.ts`), so browser files run serially and slow flows need no custom timeout until past 15s. `api.strictPort: false` lets concurrent vitest runs take the next free port instead of colliding on 63315.

## Rendering

`render()` is async and returns the scoped `screen` object. **Never** import a global `screen` — always use `const screen = await render(<MyComponent />)` from `"vitest-browser-react"`.

## Locator Queries

Queries on `screen` return **locators** (not DOM elements) that auto-retry on interaction.

| Priority | Query | Use for |
|----------|-------|---------|
| 1 | `screen.getByRole("button", { name: /submit/i })` | buttons, tabs, radios, switches, comboboxes, dialogs, links |
| 2 | `screen.getByLabelText(/first name/i)` | form fields with visible labels |
| 3 | `screen.getByPlaceholder(/enter amount/i)` | inputs without visible labels |
| 4 | `screen.getByText(/please enter/i)` | non-interactive text, validation messages |
| 5 | `screen.getByTestId("donate-methods")` | last resort — no accessible role/label |

Also available: `getByAltText`, `getByTitle`.

### No `getAllBy*` — use locator methods

There is no `getAllByRole`, `getAllByText`, etc. A single `getBy*` locator matches multiple elements:

```tsx
screen.getByRole("button", { name: /save/i }).nth(0).click();
screen.getByRole("option").first().click();
const links = screen.getByRole("link", { name: /edit/i }).all();
screen.getByRole("row").elements().length;
screen.container.querySelectorAll('[data-testid="incrementer"]').length;
```

### Strict mode — use `{ exact: true }` for ambiguous text

Locators match **substrings** by default (`browser.locators.exact: false` in `vite.config.ts`; vitest 5's own default is exact). `getByText("tip")` matches "tip", "Tips", "Tooltip". Pass `{ exact: true }` for short or ambiguous strings (`"tip"`, `"US"` vs `"USD"`, `"Active"` vs `"Inactive"`).

Waiting for a button to leave its pending label bites without `exact`: `name: "Submit"` already matches `"Submitting…"`, so the wait resolves mid-flight.

`exact: true` is **whole-string**, and vitest 5 enforces it where v4 ignored it: `getByText("Car", { exact: true })` does not match `"Card"`. Pass the whole string or drop `exact`.

### Scoped locators & checking absence

Use `const { locator } = await render(<Component />)` or `page.elementLocator(panel)` (from `"vitest/browser"`) to scope queries. To assert absence, use `expect(screen.getByText("gone").query()).toBeNull()` (`.query()` returns `null` without throwing) or `await expect.element(screen.getByText("gone")).not.toBeInTheDocument()`.

## Interactions

Call methods **directly on locators** — no `userEvent.setup()` needed: `click()`, `dblClick()`, `tripleClick()`, `fill(text)`, `clear()`, `hover()`, `unhover()`, `selectOptions(values)`, `dropTo(target)`.

For keyboard input or special keys, import `{ userEvent } from "vitest/browser"`: `userEvent.keyboard("{Enter}")`, `userEvent.tab()`, `userEvent.type(element, "text{Enter}")`.

- **`fill(text)`** — fast, replaces input value. Use by default.
- **`userEvent.type(element, text)`** — slow, simulates keystrokes. Use only for special keys (`{Enter}`, `{Backspace}`, `{Shift}`).

### Combobox pattern

`clear()` then `fill()` works on editable comboboxes (`src/components/donation/donor-step.test.tsx:103-105`):

```tsx
await screen.getByRole("combobox", { name: /country/i }).clear();
await screen.getByRole("combobox", { name: /country/i }).fill("Canada");
await screen.getByRole("option", { name: /canada/i }).click();
```

If a combobox is non-editable and `clear()` throws, click it, read `combo.query()?.getAttribute("value") ?? ""`, and send `{Backspace}` in a loop with `userEvent.keyboard` (and name that component here).

### Ark UI dialog Escape race

Ark UI's dismissable layer (zag-js) attaches its document `keydown` listener in a deferred `requestAnimationFrame`. A single `userEvent.keyboard("{Escape}")` right after render races registration and flakes. Retry inside `vi.waitFor` until unmounted:

```tsx
await vi.waitFor(() => {
  document.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
  );
  expect(document.body).not.toMatchTextContent("modal body");
});
```

That synthetic event is not `cancelable`, so zag's `preventDefault()` is a no-op: fine for proving a dialog closes, wrong for proving a `busy` dialog *stays open*. For "stays open" assertions, await `layer_ready()` (`src/__tests__/fixtures/layer-ready.ts`), then press with `userEvent.keyboard("{Escape}")` (or dispatch with `cancelable: true`).

### A press right after a route change

Test a single press, as a person makes it. When one press on a new route is intermittently swallowed, the component is leaking per-record state across routes via a `useEffect` reset (submit latch, "sent" flag) that lags paint. Fix the component by keying it on the record id (`src/pages/platform-admin/redeem-requests/prompt.tsx`, `<Content key={tx_id} …>`). Retrying the press inside `vi.waitFor` masks a click users actually lose.

### Dialog backdrop blocking clicks

Modals are **Ark UI** — `src/components/route-modal.tsx` renders `Dialog.Backdrop` as `fixed inset-0 bg-overlay z-scrim`, which Playwright's actionability check flags as intercepting pointer events. (Older test comments blame a "base-ui inert overlay"; Base UI is not a dependency, though the workaround is right.) For buttons/links inside dialogs, use a native DOM click:

```tsx
(screen.getByRole("button", { name: /proceed/i }).element() as HTMLElement).click();
```

### Raw DOM access from locators

Locators are not DOM elements. `.element()` returns `SVGElement | HTMLElement` — cast to `HTMLElement` for `.click()`, `.textContent`, `.closest()`, `.parentElement`, etc., and wrap in `vi.waitFor` if the node may not exist yet.

## Assertions

Use `await expect.element(locator)` for auto-retrying DOM assertions (`toBeVisible()`, `toBeInTheDocument()`, `toMatchTextContent()` for substring/regex vs exact `toHaveTextContent()`, `toHaveAttribute()`, `toHaveClass()`, `toHaveStyle()`, `toBeDisabled()`, `toBeEnabled()`, `toBeChecked()`, `toHaveValue()`, `toHaveDisplayValue()`, `toHaveFocus()`, `toContainHTML()`). Pass custom timeouts to `expect.element(loc, { timeout: 5000 })`, never to the matcher.

Use `vi.waitFor` for non-locator assertions (raw `screen.container.querySelectorAll` counts, mock/spy call assertions). **Never use `findBy*`** or `waitFor(() => getBy*())` — locators plus `expect.element()` replace both.

## Route-Aware Rendering, Mocking & MSW

Full copy-paste templates for `createRoutesStub`, v8 middleware context (`future={{ v8_middleware: true }}`), `vi.hoisted()` module mocks, PGLite DB proxy, two-writer date-ticking races, queue mocks, MSW overrides, fetch spies, queue event capture, and cross-page integration snippets live in [references/mocking-and-routes.md](references/mocking-and-routes.md). Key rules:

- **DB mock:** defer property access via a `Proxy` over a `vi.hoisted()` ref populated in `beforeAll` via `create_test_db()`. Inside `packages/core/.server/`, import relative sibling paths (`../pg/db`, `../pg/test-utils/pglite`) instead of `$/pg/*`.
- **Two-writer races (dedupe keys, compare-and-set):** concurrent writes in the same millisecond share a timestamped dedupe key even without compare-and-set. Fake only `Date` (`vi.useFakeTimers({ toFake: ["Date"], … })`) and advance 1ms on each `update` through the DB proxy (reset in `afterEach`). Freezing the clock makes the test unable to fail.
- **Queue mock:** `vite.config.ts` injects per-key `process.env.<KEY>` defines plus a `process.env: {}` catch-all for browser tests (no `process` polyfill), so importing `$/kit/queue` works without `ReferenceError`, though tests typically mock `$/kit/queue` to assert payloads. `$/kit/queue` has **no `queue` export** — mock its flat named exports (`enqueue`, `schedule`, `don_dist`, `DEDUPE_WINDOW_MS`, `in_dedupe_window`) or use `make_queue_mock` from `#/__tests__/fixtures/queue`.
- **MSW in Browser Mode:** global handlers live in `src/setup-tests-browser.ts` via `setupWorker` (not `setupServer`), reset in `afterEach`. Override per test with `mswWorker.use(handler)`. Reach for `vi.spyOn(globalThis, "fetch")` only when a call bypasses MSW (`src/__tests__/registration.test.tsx`).

## Signed Cookies — Don't Mock the Secret Away

`$/env-site` throws at module load if `APP_SESSION_SECRET`, `APP_COOKIE_SECRET` or `NOWPAYMENTS_IPN_SECRET` is missing, and `$/env` does if `APP_API_ENCRYPTION_KEY` is, so consumers read `session_secret` directly. Without that guard, `secrets: [undefined]` lets React Router treat the cookie as signed and fails 15s later with `DataError: HMAC key data must not be empty` on a missing heading.

Consequence: a file importing either module transitively without mocking it fails at **import** when one of its keys is unset; `vi.mock("$/env", factory)` or `vi.mock("$/env-site", factory)` bypasses evaluation. Most route tests mock `#/.server/toast` or `$/env`. `src/__tests__/donation-settlement.test.tsx` and `src/__tests__/fund-donation-settlement.test.tsx` deliberately mock neither — they are the suite's only real browser coverage of cookie signing. Leave them unmocked.

## Integration & Flow Principles

- **Assert via UI, not DB** — in route/page integration tests, the rendered page after loader revalidation is the proof; direct DB queries belong in `$/pg/queries/` tests.
- **User flows over render tests** — map happy path, validation failures, and cross-role interactions before writing tests. **Never write standalone "renders X" tests**; fold render assertions into the user flow (assert structure before acting, assert updated state after).
- **Cross-page flows are highest-value** — act on page A, `await cleanup()` from `vitest-browser-react`, render page B, and assert updated values (template in [references/mocking-and-routes.md](references/mocking-and-routes.md)).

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
| querying DB directly after a route submit | assert via revalidated UI (query-level tests under `$/pg/queries/` are the exception) |
| `import "node:crypto"` / `Buffer` | `globalThis.crypto.randomUUID()` / `btoa()`/`atob()` |
| asserting two field errors from one form submit | `valibotResolver` passes `abortPipeEarly: true` unless `criteriaMode: "all"` — only the **first** failing `v.check`/`v.partialCheck` in a pipe reports. Leave one field invalid per submission |
