import {
  HostingError,
  type IHostingClient,
  type IPutEvents,
  type IPutTenant,
  type IRelease,
  type ITenant,
  idempotency_key,
} from "./client";
import { site_host } from "./label";

export interface IFakeCall {
  op: keyof IHostingClient;
  label?: string;
  id?: string;
  /** what put_tenant was sent, so a test can see the key it carried */
  body?: unknown;
  idempotency_key?: string;
}

/** an in-memory hosting layer that follows the contract: a repeat of one
 * idempotency key answers the first answer and changes nothing, a label taken
 * by another nonprofit is a 409, an unknown tenant or release is a 404 */
export class FakeHosting implements IHostingClient {
  tenants = new Map<string, ITenant>();
  releases = new Map<string, IRelease>();
  calls: IFakeCall[] = [];
  /** the `partner_key` each tenant was created with, as the site stores it */
  stored_keys = new Map<string, string>();
  /** the `connector_key` each tenant was created with */
  stored_connector_keys = new Map<string, string>();
  /** the `platform_client` each tenant was last sent */
  stored_platform_clients = new Map<
    string,
    NonNullable<IPutTenant["platform_client"]>
  >();
  /** the `org` (address and notification email included) each tenant was last
   * sent */
  stored_orgs = new Map<string, IPutTenant["org"]>();
  stored_events = new Map<string, IPutEvents>();
  private seen_event_keys = new Set<string>();
  /** state a new tenant answers with; `creating` models a slow creation */
  create_state: ITenant["state"] = "live";
  /** a tenant that exists but that `get_tenant` answers 404 for, as a read
   * racing a creation would */
  hide_from_get = false;
  private failures: Array<{ op: keyof IHostingClient; make: () => Error }> = [];
  private lost_put_answers: Array<() => Error> = [];
  private answers = new Map<string, { tenant: ITenant; created: boolean }>();

  /** the next call of `op` fails with what `make` returns, then it clears */
  fail_next_on(op: keyof IHostingClient, make: () => Error): void {
    this.failures.push({ op, make });
  }

  /** the next put_tenant is carried out, then its answer is lost: the caller
   * gets what `make` returns, as a timeout after hosting acted would give */
  lose_next_put_answer(make: () => Error): void {
    this.lost_put_answers.push(make);
  }

  /** hosting loses the tenant; what it remembers of earlier requests stays, so
   * a request repeating an old idempotency key still replays its old answer */
  lose_tenant(label: string): void {
    this.tenants.delete(label);
    this.stored_events.delete(label);
  }

  count(op: keyof IHostingClient): number {
    return this.calls.filter((c) => c.op === op).length;
  }

  private enter(call: IFakeCall): void {
    this.calls.push(call);
    const i = this.failures.findIndex((f) => f.op === call.op);
    if (i >= 0) throw this.failures.splice(i, 1)[0].make();
  }

  async put_tenant(label: string, body: IPutTenant, attempt: string) {
    const key = idempotency_key.put_tenant(body.npo_id, attempt);
    this.enter({ op: "put_tenant", label, body, idempotency_key: key });
    const first = this.answers.get(key);
    if (first) return { tenant: first.tenant, created: false };
    const held = this.tenants.get(label);
    if (held && held.npo_id !== body.npo_id) {
      throw new HostingError({
        status: 409,
        retryable: false,
        code: "label_taken",
        message: "that label belongs to another nonprofit",
      });
    }
    const now = new Date().toISOString();
    const tenant: ITenant = held ?? {
      label,
      host: site_host(label),
      npo_id: body.npo_id,
      state: this.create_state,
      version: this.create_state === "live" ? "1.0.0" : null,
      migration: this.create_state === "live" ? "0001_init" : null,
      release_id: null,
      error: null,
      created_at: now,
      updated_at: now,
    };
    this.tenants.set(label, tenant);
    if (body.partner_key) this.stored_keys.set(label, body.partner_key);
    if (body.connector_key)
      this.stored_connector_keys.set(label, body.connector_key);
    if (body.platform_client) {
      this.stored_platform_clients.set(label, body.platform_client);
    }
    this.stored_orgs.set(label, body.org);
    const answer = { tenant, created: !held };
    this.answers.set(key, answer);
    const lost = this.lost_put_answers.shift();
    if (lost) throw lost();
    return answer;
  }

  async get_tenant(label: string) {
    this.enter({ op: "get_tenant", label });
    if (this.hide_from_get) return null;
    return this.tenants.get(label) ?? null;
  }

  async list_tenants(page: { cursor?: string; limit?: number } = {}) {
    this.enter({ op: "list_tenants" });
    const all = [...this.tenants.values()].sort((a, b) =>
      a.label.localeCompare(b.label)
    );
    const limit = Math.min(page.limit ?? 100, 100);
    const from = page.cursor ? all.findIndex((t) => t.label > page.cursor!) : 0;
    const start = from < 0 ? all.length : from;
    const items = all.slice(start, start + limit);
    const more = start + limit < all.length;
    return {
      items,
      next_cursor: more ? items[items.length - 1].label : null,
    };
  }

  async put_events(label: string, body: IPutEvents, attempt: string) {
    const key = idempotency_key.put_events(body.npo_id, attempt);
    this.enter({ op: "put_events", label, idempotency_key: key });
    if (!this.tenants.has(label)) {
      throw new HostingError({
        status: 404,
        retryable: false,
        code: "not_found",
        message: "no such tenant",
      });
    }
    // a repeat of a key changes nothing; a new key replaces what the site holds
    const seen = `${label}/${key}`;
    if (this.seen_event_keys.has(seen)) return;
    this.seen_event_keys.add(seen);
    this.stored_events.set(label, body);
  }

  async get_release(id: string) {
    this.enter({ op: "get_release", id });
    return this.releases.get(id) ?? null;
  }

  async list_releases(limit = 20) {
    this.enter({ op: "list_releases" });
    return [...this.releases.values()].slice(0, limit);
  }

  async stop_release(id: string) {
    this.enter({
      op: "stop_release",
      id,
      idempotency_key: idempotency_key.stop_release(id),
    });
    const r = this.releases.get(id);
    if (!r) {
      throw new HostingError({
        status: 404,
        retryable: false,
        code: "not_found",
        message: "no such release",
      });
    }
    if (r.state === "completed" || r.state === "stopped") return r;
    const stopped: IRelease = {
      ...r,
      state: "stopped",
      stopped_at: new Date().toISOString(),
    };
    this.releases.set(id, stopped);
    return stopped;
  }
}
