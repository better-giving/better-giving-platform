import {
  createRoutesStub,
  Form,
  Link,
  Outlet,
  redirect,
  useNavigation,
} from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "vitest-browser-react";
import { use_route_progress } from "./use-route-progress";

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<null>((done) => {
    resolve = () => done(null);
  });
  return { promise, resolve };
};

function Probe() {
  const value = use_route_progress();
  const { state } = useNavigation();
  return (
    <output data-testid="value" data-state={state}>
      {value === null ? "none" : value}
    </output>
  );
}

const mount = (
  action_gate = deferred(),
  loader_gate = deferred(),
  again_gate = deferred()
) => {
  // the probe sits in the layout, as the frame does, so it outlives the navigation
  const Stub = createRoutesStub([
    {
      Component: () => (
        <>
          <Probe />
          <Link to="/again">Again</Link>
          <Outlet />
        </>
      ),
      children: [
        {
          path: "/",
          Component: () => (
            <Form method="post">
              <button type="submit">Save</button>
            </Form>
          ),
          action: async () => {
            await action_gate.promise;
            return redirect("/next");
          },
        },
        {
          path: "/again",
          loader: () => again_gate.promise,
          Component: () => <h1>Again</h1>,
        },
        {
          path: "/next",
          loader: () => loader_gate.promise,
          Component: () => <h1>Next</h1>,
        },
      ],
    },
  ]);
  return render(<Stub initialEntries={["/"]} />);
};

const read = (screen: Awaited<ReturnType<typeof mount>>) => {
  const text = screen.getByTestId("value").element().textContent ?? "";
  return text === "none" ? null : Number(text);
};

// router state and React's commits move on macrotasks the faked timers don't cover
const flush = () =>
  new Promise<void>((done) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => done();
    channel.port2.postMessage(0);
  });

const tick = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
  await flush();
};

// a wait that gives up is a failure: a silent timeout would let the
// assertions after it pass on a state the test never reached
const until = async (what: string, reached: () => boolean) => {
  for (let i = 0; i < 100 && !reached(); i++) await flush();
  if (!reached()) throw new Error(`never reached: ${what}`);
};

const until_state = (
  screen: Awaited<ReturnType<typeof mount>>,
  state: string
) =>
  until(
    `navigation state ${state}`,
    () =>
      screen.getByTestId("value").element().getAttribute("data-state") === state
  );

const settle = (screen: Awaited<ReturnType<typeof mount>>) =>
  until("the line to start", () => read(screen) !== null);

// the hook's interval and fade are timers; the navigation itself is promises
beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"],
  });
});
afterEach(async () => {
  vi.useRealTimers();
  await cleanup();
});

describe("use_route_progress", () => {
  test("is absent at rest, starts at 5 and creeps toward 95 while a navigation runs", async () => {
    const screen = await mount();
    expect(read(screen)).toBeNull();
    (
      screen.getByRole("button", { name: "Save" }).element() as HTMLElement
    ).click();
    await settle(screen);
    expect(read(screen)).toBe(5);
    await tick(300);
    expect(read(screen)).toBeCloseTo(14, 5);
    await tick(300);
    expect(read(screen)).toBeCloseTo(22.1, 5);
  });

  test("keeps its value across submitting then loading instead of restarting at 5", async () => {
    const action_gate = deferred();
    const screen = await mount(action_gate);
    (
      screen.getByRole("button", { name: "Save" }).element() as HTMLElement
    ).click();
    await settle(screen);
    await tick(900);
    const before = read(screen) as number;
    expect(before).toBeGreaterThan(5);
    action_gate.resolve();
    // the action's redirect moves the navigation to loading; /next's loader is still pending
    await until_state(screen, "loading");
    await tick(0);
    expect(read(screen)).toBe(before);
  });

  test("jumps to 100 when the navigation lands, and is removed after the fade", async () => {
    const action_gate = deferred();
    const loader_gate = deferred();
    const screen = await mount(action_gate, loader_gate);
    (
      screen.getByRole("button", { name: "Save" }).element() as HTMLElement
    ).click();
    await settle(screen);
    await tick(600);
    action_gate.resolve();
    await until_state(screen, "loading");
    loader_gate.resolve();
    await until_state(screen, "idle");
    await tick(0);
    expect(read(screen)).toBe(100);
    await tick(399);
    expect(read(screen)).toBe(100);
    await tick(1);
    expect(read(screen)).toBeNull();
  });

  test("a navigation that begins during the fade restarts the line at 5", async () => {
    const action_gate = deferred();
    const loader_gate = deferred();
    const screen = await mount(action_gate, loader_gate);
    (
      screen.getByRole("button", { name: "Save" }).element() as HTMLElement
    ).click();
    await settle(screen);
    await tick(600);
    action_gate.resolve();
    await until_state(screen, "loading");
    loader_gate.resolve();
    await until_state(screen, "idle");
    await tick(100);
    expect(read(screen)).toBe(100);
    (
      screen.getByRole("link", { name: "Again" }).element() as HTMLElement
    ).click();
    await until_state(screen, "loading");
    await tick(0);
    expect(read(screen)).toBe(5);
    // the abandoned fade must not remove the new line
    await tick(500);
    expect(read(screen)).not.toBeNull();
  });
});
