# Platform Tests — Route, Mocking, and Integration Templates

Sibling reference for `.agents/skills/platform-tests/SKILL.md`. Paths are relative to `apps/platform/`.

## Route-Aware Rendering (`createRoutesStub`)

Components using `useLoaderData`, `useActionData`, or route hooks need `createRoutesStub`:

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
const Stub = createRoutesStub([
  {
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
  },
]);

const screen = await render(
  <Stub
    initialEntries={[`/admin/${id}/edit`]}
    future={{ v8_middleware: true }}
  />
);
```

## Module Mocking (`vi.hoisted`)

Use `vi.hoisted()` for mutable mock values referenced by `vi.mock()`:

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

### DB mock (PGLite proxy)

Paths below are for a test in `src/`; from a test **inside `packages/core/.server/`**, use relative sibling paths (`../pg/db`, `../pg/test-utils/pglite`) per root `AGENTS.md` → Architecture:

```tsx
import type { TestDb } from "$/pg/test-utils/pglite";

const test_db = vi.hoisted(() => ({ current: null as TestDb | null }));
vi.mock("$/pg/db", () => {
  return {
    db: new Proxy({} as any, {
      get(_, prop) {
        return test_db.current!.db[prop];
      },
    }),
  };
});

beforeAll(async () => {
  const { create_test_db } = await import("$/pg/test-utils/pglite");
  test_db.current = await create_test_db();
});
```

### Two-writer races (dedupe keys, compare-and-set)

Fake only `Date` and advance 1ms on every write through the DB proxy so concurrent writers stamp distinct timestamps and only compare-and-set collapses them (`src/routes/_app.register.$reg_id._steps.5/submit-action.test.ts`). Reset `before_update` to a no-op in `afterEach`:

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

### Queue mock

`$/kit/queue` exports flat named functions (`enqueue`, `schedule`, `don_dist`, `DEDUPE_WINDOW_MS`, `in_dedupe_window`), never a `queue` object:

```tsx
vi.mock("$/kit/queue", () => ({ enqueue: vi.fn() }));

// browser integration tests capturing Cloudflare queue envelopes
vi.mock("$/kit/queue", async () =>
  (await import("#/__tests__/fixtures/queue")).make_queue_mock()
);
```

## MSW Overrides, Fetch Spy, and Queue Capture

Override global browser MSW handlers per test (`src/setup-tests-browser.ts` resets handlers in `afterEach`):

```tsx
import { mswWorker } from "#/setup-tests-browser";

mswWorker.use(don_intents_error_handler);
```

Reach for a fetch spy only when the call bypasses MSW (`src/__tests__/registration.test.tsx`):

```tsx
vi.spyOn(globalThis, "fetch").mockImplementationOnce(() =>
  Promise.resolve(Response.json({ error: "slug taken" }, { status: 400 }))
);
```

Assert captured queue envelopes:

```tsx
import { clear_queue_events, get_queue_events } from "#/__tests__/fixtures/queue";

const events = get_queue_events();
expect(events).toContainEqual(
  expect.objectContaining({ id: "reg-updated" })
);
```

## Integration Flow Snippets

Wait for loader revalidation after submit:

```tsx
await expect.element(screen.getByDisplayValue("New tagline")).toBeVisible();
await vi.waitFor(() =>
  expect(screen.getByRole("button", { name: /submit/i }).element()).toBeDisabled()
);
```

Cross-page verification with `cleanup()`:

```tsx
import { cleanup, render } from "vitest-browser-react";

// after asserting page A...
await cleanup();
const screen2 = await render(<PageB />);
await expect.element(screen2.getByText("updated")).toBeVisible();
```
