import { EventEmitter } from "node:events";
import { eq } from "drizzle-orm";
import { Pool } from "pg";
import { afterEach, describe, expect, test, vi } from "vitest";
import { HyperdrivePool, open_hyperdrive_db } from "./hyperdrive";
import { forms } from "./schema/form";

const HYPERDRIVE_URL = "postgres://u:p@hyperdrive.invalid:5432/app";

function hyperdrive_58000() {
  return Object.assign(new Error("internal error"), { code: "58000" });
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function fake_client_pool(options: {
  connect?: (
    client: EventEmitter & { id: number },
    cb: (err?: Error) => void
  ) => void;
  query: (
    client: EventEmitter & { id: number },
    text: unknown,
    values: unknown,
    cb: (err?: Error, res?: unknown) => void
  ) => void;
}) {
  let created = 0;
  const ended_clients: number[] = [];
  const seen_queries: { client_id: number; text: unknown; values: unknown }[] =
    [];

  class FakeClient extends EventEmitter {
    readonly id = ++created;
    _queryable = true;
    _ending = false;

    connect(cb: (err?: Error) => void) {
      if (options.connect) options.connect(this, cb);
      else cb();
    }

    query(
      text: unknown,
      values: unknown,
      cb: (err?: Error, res?: unknown) => void
    ) {
      seen_queries.push({ client_id: this.id, text, values });
      options.query(this, text, values, cb);
    }

    end(cb?: () => void) {
      this._ending = true;
      this._queryable = false;
      ended_clients.push(this.id);
      cb?.();
    }
  }

  const pool = new HyperdrivePool({
    connectionString: HYPERDRIVE_URL,
    Client: FakeClient as never,
  });

  return {
    pool,
    created: () => created,
    ended_clients,
    seen_queries,
  };
}

describe("open_hyperdrive_db", () => {
  test("preserves HyperdrivePool/Pool instance, connectionString, and max=5", async () => {
    const { db, close } = open_hyperdrive_db(HYPERDRIVE_URL);
    const client = db.$client as unknown as Pool;
    expect(client).toBeInstanceOf(HyperdrivePool);
    expect(client).toBeInstanceOf(Pool);
    expect(client.options.connectionString).toBe(HYPERDRIVE_URL);
    expect(client.options.max).toBe(5);
    await close();
  });

  test("logs idle client errors via warn without throwing and close() ends the pool", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { db, close } = open_hyperdrive_db(HYPERDRIVE_URL);
    const pool = db.$client as unknown as Pool;
    const idle_err = new Error("idle socket closed");

    pool.emit("error", idle_err);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("pg pool: idle client error", idle_err);

    await close();
    expect(pool.ended).toBe(true);
  });

  test("retries Drizzle select on synthetic 58000 with 50ms/150ms backoff and PII-free warnings", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const secret_id = "form-secret-donor-token";
    const query_spy = vi
      .spyOn(Pool.prototype, "query")
      .mockRejectedValueOnce(hyperdrive_58000())
      .mockRejectedValueOnce(hyperdrive_58000())
      .mockResolvedValueOnce({
        rows: [[secret_id, "Annual Gala"]],
        rowCount: 1,
        command: "SELECT",
        oid: 0,
        fields: [],
      } as never);

    const { db } = open_hyperdrive_db(HYPERDRIVE_URL);
    const pending = db
      .select({ id: forms.id, name: forms.name })
      .from(forms)
      .where(eq(forms.id, secret_id))
      .execute();

    await vi.advanceTimersByTimeAsync(49);
    expect(query_spy).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(query_spy).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(149);
    expect(query_spy).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(1);
    const rows = await pending;
    expect(query_spy).toHaveBeenCalledTimes(3);
    expect(rows).toEqual([{ id: secret_id, name: "Annual Gala" }]);

    const expected_config = expect.objectContaining({
      text: 'select "id", "name" from "forms" where "forms"."id" = $1',
      rowMode: "array",
      types: expect.objectContaining({
        getTypeParser: expect.any(Function),
      }),
    });
    expect(query_spy).toHaveBeenNthCalledWith(1, expected_config, [secret_id]);
    expect(query_spy).toHaveBeenNthCalledWith(2, expected_config, [secret_id]);
    expect(query_spy).toHaveBeenNthCalledWith(3, expected_config, [secret_id]);
    expect(query_spy.mock.calls[1]![0]).toBe(query_spy.mock.calls[0]![0]);
    expect(query_spy.mock.calls[2]![0]).toBe(query_spy.mock.calls[0]![0]);

    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenNthCalledWith(1, "pg pool: retrying read query", {
      attempt: 2,
      reason: "58000",
    });
    expect(warn).toHaveBeenNthCalledWith(2, "pg pool: retrying read query", {
      attempt: 3,
      reason: "58000",
    });
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).not.toContain(secret_id);
    expect(logged).not.toContain("forms");
  });

  test.each([
    ["Network connection lost.", "WORKERD_NETWORK_CONNECTION_LOST"],
    ["Network connection lost", "WORKERD_NETWORK_CONNECTION_LOST"],
    [
      "Connection terminated unexpectedly",
      "PG_CONNECTION_TERMINATED_UNEXPECTEDLY",
    ],
    ["Connection terminated", "PG_CONNECTION_TERMINATED"],
  ])(
    "retries plain string select on %s without code",
    async (message, expected_reason) => {
      vi.useFakeTimers();
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const query_spy = vi
        .spyOn(Pool.prototype, "query")
        .mockRejectedValueOnce(new Error(message))
        .mockResolvedValueOnce({ rows: [{ ok: 1 }], rowCount: 1 } as never);

      const pool = new HyperdrivePool({ connectionString: HYPERDRIVE_URL });
      const pending = pool.query("select 1 as ok");
      await vi.advanceTimersByTimeAsync(50);

      await expect(pending).resolves.toMatchObject({ rows: [{ ok: 1 }] });
      expect(query_spy).toHaveBeenCalledTimes(2);
      expect(query_spy).toHaveBeenNthCalledWith(1, "select 1 as ok");
      expect(query_spy).toHaveBeenNthCalledWith(2, "select 1 as ok");
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenNthCalledWith(1, "pg pool: retrying read query", {
        attempt: 2,
        reason: expected_reason,
      });
    }
  );

  test.each([
    [
      "code: null",
      Object.assign(new Error("Network connection lost."), { code: null }),
      "WORKERD_NETWORK_CONNECTION_LOST",
    ],
    [
      "code: empty string",
      Object.assign(new Error("Connection terminated"), { code: "" }),
      "PG_CONNECTION_TERMINATED",
    ],
    [
      "58000 with empty routine",
      Object.assign(new Error("internal error"), {
        code: "58000",
        routine: "",
      }),
      "58000",
    ],
  ])(
    "retries transient boundary input: %s",
    async (_, err, expected_reason) => {
      vi.useFakeTimers();
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const query_spy = vi
        .spyOn(Pool.prototype, "query")
        .mockRejectedValueOnce(err)
        .mockResolvedValueOnce({ rows: [{ ok: 1 }], rowCount: 1 } as never);

      const pool = new HyperdrivePool({ connectionString: HYPERDRIVE_URL });
      const pending = pool.query("select 1 as ok");
      await vi.advanceTimersByTimeAsync(50);

      await expect(pending).resolves.toMatchObject({ rows: [{ ok: 1 }] });
      expect(query_spy).toHaveBeenCalledTimes(2);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenNthCalledWith(1, "pg pool: retrying read query", {
        attempt: 2,
        reason: expected_reason,
      });
    }
  );

  test("exhausts after 2 retries (3 total attempts) and rejects with the last error", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const e1 = Object.assign(new Error("drop 1"), { code: "58000" });
    const e2 = Object.assign(new Error("drop 2"), { code: "58000" });
    const e3 = Object.assign(new Error("drop 3"), { code: "58000" });
    const query_spy = vi
      .spyOn(Pool.prototype, "query")
      .mockRejectedValueOnce(e1)
      .mockRejectedValueOnce(e2)
      .mockRejectedValueOnce(e3);

    const pool = new HyperdrivePool({ connectionString: HYPERDRIVE_URL });
    const pending = pool.query("select 1");
    const caught = pending.catch((err: unknown) => err);

    await vi.runAllTimersAsync();
    expect(await caught).toBe(e3);
    expect(query_spy).toHaveBeenCalledTimes(3);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenNthCalledWith(1, "pg pool: retrying read query", {
      attempt: 2,
      reason: "58000",
    });
    expect(warn).toHaveBeenNthCalledWith(2, "pg pool: retrying read query", {
      attempt: 3,
      reason: "58000",
    });
  });

  test.each([
    [
      "unique violation 23505",
      Object.assign(new Error("dup"), { code: "23505" }),
    ],
    [
      "Postgres 58000 with routine",
      Object.assign(new Error("could not read block"), {
        code: "58000",
        routine: "mdread",
      }),
    ],
  ])(
    "stops retrying when transient 58000 is followed by non-transient %s",
    async (_, second_err) => {
      vi.useFakeTimers();
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const query_spy = vi
        .spyOn(Pool.prototype, "query")
        .mockRejectedValueOnce(hyperdrive_58000())
        .mockRejectedValueOnce(second_err);

      const pool = new HyperdrivePool({ connectionString: HYPERDRIVE_URL });
      const caught = pool.query("select 1").catch((e: unknown) => e);

      await vi.advanceTimersByTimeAsync(50);
      expect(vi.getTimerCount()).toBe(0);
      await expect(caught).resolves.toBe(second_err);
      expect(query_spy).toHaveBeenCalledTimes(2);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenNthCalledWith(1, "pg pool: retrying read query", {
        attempt: 2,
        reason: "58000",
      });
    }
  );

  test.each([
    [
      "Postgres 58000 with routine",
      Object.assign(new Error("could not read block"), {
        code: "58000",
        routine: "mdread",
      }),
    ],
    [
      "unique violation 23505",
      Object.assign(new Error("dup"), { code: "23505" }),
    ],
    [
      "undefined table 42P01",
      Object.assign(new Error("missing table"), { code: "42P01" }),
    ],
    [
      "query canceled 57014",
      Object.assign(new Error("canceled"), { code: "57014" }),
    ],
    ["arbitrary message without code", new Error("some unexpected error")],
    [
      "dropped message with explicit non-58000 code",
      Object.assign(new Error("Connection terminated"), { code: "57014" }),
    ],
  ])("does not retry %s", async (_, err) => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const query_spy = vi.spyOn(Pool.prototype, "query").mockRejectedValue(err);

    const pool = new HyperdrivePool({ connectionString: HYPERDRIVE_URL });
    const caught = pool.query("select 1").catch((e: unknown) => e);
    await vi.runAllTimersAsync();
    expect(await caught).toBe(err);
    expect(query_spy).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  test.each([
    ["insert", "insert into forms (id, name) values ($1, $2)"],
    ["update", "update forms set name = $1 where id = $2"],
    ["delete", "delete from forms where id = $1"],
    ["with cte", "with cte as (select 1) select * from cte"],
    ["multi-statement", "select 1; select 2"],
    ["double semicolon", "select 1;;"],
    ["for update", "select * from forms where id = $1 for update"],
    ["for share", "select * from forms where id = $1 for share"],
    [
      "for no key update",
      "select * from forms where id = $1 for no key update",
    ],
    ["for key share", "select * from forms where id = $1 for key share"],
    [
      "for update with comment",
      "select * from forms where id = $1 for /* lock */ update",
    ],
    ["select into", "select * into tmp_forms from forms"],
    ["nextval", "select nextval('forms_seq')"],
    ["setval", "select setval('forms_seq', 1)"],
    ["pg_advisory_lock", "select pg_advisory_lock(1)"],
    ["double-quoted pg_advisory_lock", 'select "pg_advisory_lock"(1)'],
    ["pg_try_advisory_lock", "select pg_try_advisory_lock(1)"],
    ["pg_advisory_xact_lock", "select pg_advisory_xact_lock(1)"],
    ["lo_create", "select lo_create(0)"],
    ["lo_unlink", "select lo_unlink(1)"],
    ["block comment before insert", "/* ; */ insert into x values (1)"],
    [
      "carriage-return-ended line comment before nextval",
      "select 1 -- comment\r, nextval('forms_seq')",
    ],
    [
      "carriage-return-ended line comment before second statement",
      "select 1 -- comment\r; drop table x",
    ],
    [
      "E-string escaped backslash before semicolon",
      String.raw`select * from forms where name = E'a\\'; drop table x'`,
    ],
    ["dollar-quoted statement followed by drop", "select $$ok$$; drop table x"],
    ["unterminated single quote", "select 'unterminated"],
    ["unterminated double quote", 'select "unterminated'],
    ["unterminated block comment", "select /* unterminated"],
    ["unterminated nested block comment", "select /* outer /* inner */"],
    ["unterminated dollar quote", "select $$unterminated"],
  ])("does not retry non-read-only SQL: %s", async (_, sql) => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const err = hyperdrive_58000();
    const query_spy = vi.spyOn(Pool.prototype, "query").mockRejectedValue(err);

    const pool = new HyperdrivePool({ connectionString: HYPERDRIVE_URL });
    const caught = pool.query(sql).catch((e: unknown) => e);
    await vi.runAllTimersAsync();
    expect(await caught).toBe(err);
    expect(query_spy).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  test.each([
    ["trailing semicolon and whitespace", "  select id from forms;  "],
    [
      "harmless identifier prefixes and quoted literal semicolon",
      "select into_id, format_name from forms where note = 'a;b'",
    ],
    [
      "line comment containing semicolon and into",
      "select count(*) -- ignore ; into\nfrom donations",
    ],
    [
      "carriage-return-ended line comment before select",
      "-- ignore ; into\rselect count(*) from donations",
    ],
    ["leading block comment", "/* comment */ select 1"],
    ["nested block comment", "/* outer /* inner */ */ select 1"],
    ["block comment containing semicolon", "select 1 /* ; drop table x */"],
    [
      "E-string escaped quote before semicolon",
      String.raw`select * from forms where name = E'a\'; drop table x'`,
    ],
    ["dollar-quoted literal with semicolon", "select $$a; select 2$$"],
    [
      "tagged dollar-quoted literal with for update and into",
      "select $tag$for update; into x$tag$",
    ],
  ])("retries safe read-only select: %s", async (_, sql) => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const query_spy = vi
      .spyOn(Pool.prototype, "query")
      .mockRejectedValueOnce(hyperdrive_58000())
      .mockResolvedValueOnce({ rows: [{ ok: 1 }], rowCount: 1 } as never);

    const pool = new HyperdrivePool({ connectionString: HYPERDRIVE_URL });
    const pending = pool.query(sql);
    await vi.advanceTimersByTimeAsync(50);

    await expect(pending).resolves.toMatchObject({ rows: [{ ok: 1 }] });
    expect(query_spy).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenNthCalledWith(1, "pg pool: retrying read query", {
      attempt: 2,
      reason: "58000",
    });
  });

  test("does not retry when pool is already ending before query failure settles", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const err = hyperdrive_58000();
    let reject_query!: (e: Error) => void;
    const query_spy = vi
      .spyOn(Pool.prototype, "query")
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            reject_query = reject;
          }) as never
      )
      .mockRejectedValue(err);

    const pool = new HyperdrivePool({ connectionString: HYPERDRIVE_URL });
    const pending = pool.query("select 1");
    const caught = pending.catch((e: unknown) => e);

    const end_promise = pool.end();
    reject_query(err);
    await end_promise;

    expect(vi.getTimerCount()).toBe(0);
    await expect(caught).resolves.toBe(err);
    expect(query_spy).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  test("does not retry if pool.end() is called during backoff", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const err = hyperdrive_58000();
    const query_spy = vi.spyOn(Pool.prototype, "query").mockRejectedValue(err);

    const pool = new HyperdrivePool({ connectionString: HYPERDRIVE_URL });
    const pending = pool.query("select 1");
    const caught = pending.catch((e: unknown) => e);

    await vi.advanceTimersByTimeAsync(10);
    expect(vi.getTimerCount()).toBe(1);

    await pool.end();
    expect(vi.getTimerCount()).toBe(0);
    await expect(caught).resolves.toBe(err);
    expect(query_spy).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  test("pool.end(callback) cancels pending backoff timer and resolves error immediately", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const err = hyperdrive_58000();
    const query_spy = vi.spyOn(Pool.prototype, "query").mockRejectedValue(err);

    const pool = new HyperdrivePool({ connectionString: HYPERDRIVE_URL });
    const pending = pool.query("select 1");
    const caught = pending.catch((e: unknown) => e);

    await vi.advanceTimersByTimeAsync(10);
    expect(vi.getTimerCount()).toBe(1);

    await new Promise<void>((resolve) => pool.end(resolve));
    expect(vi.getTimerCount()).toBe(0);
    await expect(caught).resolves.toBe(err);
    expect(query_spy).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  test("passes callback-style query(sql, cb) and query(sql, values, cb) straight through without retrying", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const err = hyperdrive_58000();
    const query_spy = vi
      .spyOn(Pool.prototype, "query")
      .mockImplementation((...args: unknown[]) => {
        const cb = args.find((a) => typeof a === "function") as
          | ((e: Error) => void)
          | undefined;
        cb?.(err);
        return undefined as never;
      });

    const pool = new HyperdrivePool({ connectionString: HYPERDRIVE_URL });
    const cb1 = vi.fn();
    const ret1 = pool.query("select 1", cb1);
    expect(ret1).toBeUndefined();
    expect(cb1).toHaveBeenCalledWith(err);

    const cb2 = vi.fn();
    const ret2 = pool.query("select $1", [42], cb2);
    expect(ret2).toBeUndefined();
    expect(cb2).toHaveBeenCalledWith(err);

    expect(query_spy).toHaveBeenCalledTimes(2);
    expect(warn).not.toHaveBeenCalled();
  });

  test("passes Submittable query objects straight through without retrying", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const submittable = {
      text: "select 1",
      submit: vi.fn(),
    };
    const query_spy = vi
      .spyOn(Pool.prototype, "query")
      .mockReturnValue(submittable as never);

    const pool = new HyperdrivePool({ connectionString: HYPERDRIVE_URL });
    const out = pool.query(submittable);
    expect(out).toBe(submittable);
    expect(query_spy).toHaveBeenCalledTimes(1);
    expect(query_spy).toHaveBeenCalledWith(submittable);
    expect(warn).not.toHaveBeenCalled();
  });

  test("does not retry Drizzle insert on synthetic 58000", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const err = hyperdrive_58000();
    const query_spy = vi.spyOn(Pool.prototype, "query").mockRejectedValue(err);

    const { db } = open_hyperdrive_db(HYPERDRIVE_URL);
    const caught = db
      .insert(forms)
      .values({ id: "f1", name: "Test" })
      .execute()
      .catch((e: unknown) => e);

    await vi.runAllTimersAsync();
    const thrown = await caught;
    expect((thrown as { cause?: unknown }).cause).toBe(err);
    expect(query_spy).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  test("does not retry statements inside db.transaction (uses pool.connect, never pool.query)", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const err = hyperdrive_58000();
    const pool_query = vi.spyOn(Pool.prototype, "query");
    const client_query = vi.fn(async (cfg: { text?: string } | string) => {
      const text = typeof cfg === "string" ? cfg : (cfg.text ?? "");
      if (text.trim().toLowerCase().startsWith("select")) throw err;
      return { rows: [], fields: [], rowCount: 0 };
    });
    const release = vi.fn();
    const connect = vi
      .spyOn(Pool.prototype, "connect")
      .mockResolvedValue({ query: client_query, release } as never);

    const { db } = open_hyperdrive_db(HYPERDRIVE_URL);
    const caught = db
      .transaction(async (tx) =>
        tx
          .select({ id: forms.id })
          .from(forms)
          .where(eq(forms.id, "f1"))
          .execute()
      )
      .catch((e: unknown) => e);

    await vi.runAllTimersAsync();
    const thrown = await caught;
    expect((thrown as { cause?: unknown }).cause).toBe(err);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(pool_query).not.toHaveBeenCalled();
    expect(client_query.mock.calls.map((c) => c[0])).toEqual([
      expect.objectContaining({ text: "begin" }),
      expect.objectContaining({
        text: 'select "id" from "forms" where "forms"."id" = $1',
      }),
      expect.objectContaining({ text: "rollback" }),
    ]);
    expect(release).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  test("pg-pool discards failed client and succeeds on retry with a fresh client", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { pool, created, ended_clients } = fake_client_pool({
      query(client, _text, _values, cb) {
        if (client.id === 1) {
          cb(new Error("Network connection lost."));
          return;
        }
        cb(undefined, {
          rows: [{ id: "f1" }],
          rowCount: 1,
          command: "SELECT",
          oid: 0,
          fields: [],
        });
      },
    });

    const pending = pool.query("select id from forms where id = $1", ["f1"]);
    await vi.advanceTimersByTimeAsync(50);

    await expect(pending).resolves.toMatchObject({ rows: [{ id: "f1" }] });
    expect(created()).toBe(2);
    expect(ended_clients).toEqual([1]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenNthCalledWith(1, "pg pool: retrying read query", {
      attempt: 2,
      reason: "WORKERD_NETWORK_CONNECTION_LOST",
    });
    await pool.end();
    expect(ended_clients).toEqual([1, 2]);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("pg-pool retries QueryConfig across transient connect failure and mid-query client error eviction", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const secret_param = "secret-form-param";
    const query_config = {
      text: "select id from forms where id = $1",
      rowMode: "array" as const,
      types: { getTypeParser: () => (v: unknown) => v },
    };

    const { pool, created, ended_clients, seen_queries } = fake_client_pool({
      connect(client, cb) {
        if (client.id === 1) {
          cb(hyperdrive_58000());
          return;
        }
        cb();
      },
      query(client, _text, _values, cb) {
        if (client.id === 2) {
          client.emit("error", new Error("Network connection lost."));
          return;
        }
        cb(undefined, {
          rows: [[secret_param]],
          rowCount: 1,
          command: "SELECT",
          oid: 0,
          fields: [],
        });
      },
    });

    const pending = pool.query(query_config, [secret_param]);
    await vi.advanceTimersByTimeAsync(50);
    await vi.advanceTimersByTimeAsync(150);

    await expect(pending).resolves.toMatchObject({ rows: [[secret_param]] });
    expect(created()).toBe(3);
    expect(ended_clients).toEqual([2]);
    expect(seen_queries).toHaveLength(2);
    expect(seen_queries[0]).toEqual({
      client_id: 2,
      text: query_config,
      values: [secret_param],
    });
    expect(seen_queries[0]!.text).toBe(query_config);
    expect(seen_queries[1]).toEqual({
      client_id: 3,
      text: query_config,
      values: [secret_param],
    });
    expect(seen_queries[1]!.text).toBe(query_config);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenNthCalledWith(1, "pg pool: retrying read query", {
      attempt: 2,
      reason: "58000",
    });
    expect(warn).toHaveBeenNthCalledWith(2, "pg pool: retrying read query", {
      attempt: 3,
      reason: "WORKERD_NETWORK_CONNECTION_LOST",
    });
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).not.toContain(secret_param);
    expect(logged).not.toContain("forms");

    await pool.end();
    expect(ended_clients).toEqual([2, 3]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
