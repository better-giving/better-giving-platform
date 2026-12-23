import { DrizzleQueryError } from "drizzle-orm/errors";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const capture_exception = vi.fn();
vi.mock("@sentry/core", () => ({
  captureException: (...args: unknown[]) => capture_exception(...args),
}));

const { report_error } = await import("./report");

let console_error: ReturnType<typeof vi.spyOn>;

// JSON.stringify omits non-enumerable Error fields; expand them so a leak in
// Error.message, stack or cause cannot slip past leak assertions
const serialize = () =>
  JSON.stringify(
    [console_error.mock.calls, capture_exception.mock.calls],
    (_, v) =>
      v instanceof Error
        ? {
            ...v,
            name: v.name,
            message: v.message,
            stack: v.stack,
            cause: v.cause,
          }
        : v
  );

describe("report_error preserves sanitized PG and driver codes", () => {
  const email = "donor@example.com";
  const query = 'select "label" from "hosted_sites" where "npo_id" = $1';

  beforeEach(() => {
    capture_exception.mockClear();
    console_error = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    console_error.mockRestore();
  });

  test("sends schema-only PG fields to both Workers Logs and Bugsink while keeping params and detail out", () => {
    const pg = Object.assign(
      new Error('duplicate key value violates unique constraint "don_email"'),
      {
        code: "23505",
        constraint: "don_email",
        table: "donations",
        column: "email",
        routine: "_bt_check_unique",
        detail: `Key (email)=(${email}) already exists.`,
      }
    );
    report_error(new DrizzleQueryError(query, [email], pg), { endow_id: 42 });

    expect(capture_exception).toHaveBeenCalledOnce();
    const [sent, scope] = capture_exception.mock.calls[0]!;
    expect(sent).toBeInstanceOf(Error);
    expect((sent as Error).message).toBe(`Failed query: ${query}`);
    expect((sent as Error).cause).toBeUndefined();
    expect(scope).toMatchObject({
      level: "error",
      tags: { report: "bug", pg_code: "23505" },
      extra: {
        endow_id: 42,
        pg: {
          code: "23505",
          constraint: "don_email",
          table: "donations",
          column: "email",
          routine: "_bt_check_unique",
        },
      },
    });

    const entry = console_error.mock.calls[0]![0];
    expect(entry.error).toMatchObject({
      code: "23505",
      constraint: "don_email",
      table: "donations",
      column: "email",
      routine: "_bt_check_unique",
    });

    expect(serialize()).not.toContain(email);
  });

  test("classifies known pg and workerd driver errors that carry no .code", () => {
    const cases: [Error, string][] = [
      [
        new Error("Connection terminated unexpectedly"),
        "PG_CONNECTION_TERMINATED_UNEXPECTEDLY",
      ],
      [
        new Error("Connection terminated due to connection timeout"),
        "PG_CONNECTION_TIMEOUT",
      ],
      [new Error("Connection terminated"), "PG_CONNECTION_TERMINATED"],
      [
        new Error("timeout exceeded when trying to connect"),
        "PG_CONNECT_TIMEOUT",
      ],
      [new Error("timeout expired"), "PG_TIMEOUT_EXPIRED"],
      [new Error("Query read timeout"), "PG_QUERY_READ_TIMEOUT"],
      [
        new Error("Cannot use a pool after calling end on the pool"),
        "PG_POOL_ENDED",
      ],
      [
        new Error(
          "Client has encountered a connection error and is not queryable"
        ),
        "PG_CLIENT_CONNECTION_ERROR",
      ],
      [new Error("Client was closed and is not queryable"), "PG_CLIENT_CLOSED"],
      [new Error("Network connection lost"), "WORKERD_NETWORK_CONNECTION_LOST"],
      [
        new Error("Network connection lost."),
        "WORKERD_NETWORK_CONNECTION_LOST",
      ],
      [
        new DOMException("The operation was aborted.", "AbortError"),
        "ABORT_ERR",
      ],
      [
        new DOMException("The operation timed out.", "TimeoutError"),
        "TIMEOUT_ERR",
      ],
    ];

    for (const [cause, expected_code] of cases) {
      capture_exception.mockClear();
      console_error.mockClear();

      report_error(new DrizzleQueryError(query, [email], cause), {
        endow_id: 99,
      });

      const [, scope] = capture_exception.mock.calls[0]!;
      expect(scope.tags.pg_code, cause.message).toBe(expected_code);
      expect(scope.extra.pg, cause.message).toEqual({ code: expected_code });
      expect(console_error.mock.calls[0]![0].error.code, cause.message).toBe(
        expected_code
      );
      expect(serialize()).not.toContain(email);
    }
  });

  test("extracts a nested socket error code via cause or Neon sourceError without leaking raw host or params", () => {
    const socket_err = Object.assign(
      new Error("connect ETIMEDOUT 198.51.100.7:5432"),
      { code: "ETIMEDOUT", syscall: "connect" }
    );
    const timeout_err = new Error(
      "Connection terminated due to connection timeout",
      { cause: socket_err }
    );
    report_error(new DrizzleQueryError(query, [email], timeout_err));

    const [, scope] = capture_exception.mock.calls[0]!;
    expect(scope.tags.pg_code).toBe("ETIMEDOUT");
    expect(scope.extra.pg).toEqual({ code: "ETIMEDOUT" });
    expect(console_error.mock.calls[0]![0].error.code).toBe("ETIMEDOUT");
    expect(serialize()).not.toContain("198.51.100.7");
    expect(serialize()).not.toContain(email);

    // NeonDbError attaches transport failures on `.sourceError` instead of `.cause`
    capture_exception.mockClear();
    console_error.mockClear();
    const neon_err = Object.assign(new Error("fetch failed"), {
      sourceError: Object.assign(new Error("connect ECONNREFUSED 10.0.0.1"), {
        code: "ECONNREFUSED",
      }),
    });
    report_error(new DrizzleQueryError(query, [email], neon_err));
    const [, neon_scope] = capture_exception.mock.calls[0]!;
    expect(neon_scope.tags.pg_code).toBe("ECONNREFUSED");
    expect(neon_scope.extra.pg).toEqual({ code: "ECONNREFUSED" });
    expect(console_error.mock.calls[0]![0].error.code).toBe("ECONNREFUSED");
    expect(serialize()).not.toContain("10.0.0.1");
    expect(serialize()).not.toContain(email);
  });

  test("classifies unwrapped pg pool/driver errors and sourceError outside DrizzleQueryError", () => {
    report_error(new Error("timeout exceeded when trying to connect"));

    const [, scope] = capture_exception.mock.calls[0]!;
    expect(scope.tags.pg_code).toBe("PG_CONNECT_TIMEOUT");
    expect(scope.extra.pg).toEqual({ code: "PG_CONNECT_TIMEOUT" });
    expect(console_error.mock.calls[0]![0].error.code).toBe(
      "PG_CONNECT_TIMEOUT"
    );

    capture_exception.mockClear();
    console_error.mockClear();
    const unwrapped_neon = Object.assign(new Error("fetch failed"), {
      sourceError: Object.assign(new Error("connect ECONNREFUSED 10.0.0.2"), {
        code: "ECONNREFUSED",
      }),
    });
    report_error(unwrapped_neon);

    const [, unwrapped_scope] = capture_exception.mock.calls[0]!;
    expect(unwrapped_scope.tags.pg_code).toBe("ECONNREFUSED");
    expect(unwrapped_scope.extra.pg).toEqual({ code: "ECONNREFUSED" });
    expect(console_error.mock.calls[0]![0].error.code).toBe("ECONNREFUSED");
    expect(
      JSON.stringify([console_error.mock.calls, unwrapped_scope])
    ).not.toContain("10.0.0.2");
  });

  test("forwards PG fields to Bugsink when a DrizzleQueryError is wrapped as another error's cause", () => {
    const pg = Object.assign(
      new Error("canceling statement due to user request"),
      { code: "57014" }
    );
    report_error(
      new Error("profile load failed", {
        cause: new DrizzleQueryError(query, [email], pg),
      })
    );

    const [, scope] = capture_exception.mock.calls[0]!;
    expect(scope.tags.pg_code).toBe("57014");
    expect(scope.extra.pg).toEqual({ code: "57014" });
  });

  test("rejects malformed code/schema fields and prototype keys without leaking PII", () => {
    const unknown = Object.assign(new Error(`secret for ${email}`), {
      code: `bad ${email}`,
      table: `bad table ${email}`,
      constraint: `key=(${email})`,
      column: `bad col ${email}`,
      routine: `bad fn(${email})`,
    });
    report_error(new DrizzleQueryError(query, [email], unknown));

    const [sent, scope] = capture_exception.mock.calls[0]!;
    expect((sent as Error).message).toBe(`Failed query: ${query}`);
    expect((sent as Error).cause).toBeUndefined();
    expect(scope.tags.pg_code).toBeUndefined();
    expect(scope.extra).toBeUndefined();
    expect(console_error.mock.calls[0]![0].error.code).toBeUndefined();
    expect(console_error.mock.calls[0]![0].error.table).toBeUndefined();
    expect(console_error.mock.calls[0]![0].error.column).toBeUndefined();
    expect(console_error.mock.calls[0]![0].error.routine).toBeUndefined();
    expect(serialize()).not.toContain(email);

    capture_exception.mockClear();
    console_error.mockClear();
    report_error(new DrizzleQueryError(query, [email], new Error("toString")));
    const [proto_sent, proto_scope] = capture_exception.mock.calls[0]!;
    expect((proto_sent as { code?: unknown }).code).toBeUndefined();
    expect(proto_scope.tags.pg_code).toBeUndefined();
    expect(proto_scope.extra).toBeUndefined();
    expect(console_error.mock.calls[0]![0].error.code).toBeUndefined();

    for (const proto_err of [
      new Error("toString"),
      Object.assign(new Error("x"), { name: "constructor" }),
    ]) {
      capture_exception.mockClear();
      console_error.mockClear();
      report_error(proto_err);
      const [, unwrapped_proto_scope] = capture_exception.mock.calls[0]!;
      expect(unwrapped_proto_scope.tags.pg_code).toBeUndefined();
      expect(unwrapped_proto_scope.extra).toBeUndefined();
      expect(console_error.mock.calls[0]![0].error.code).toBeUndefined();
    }
  });
});
