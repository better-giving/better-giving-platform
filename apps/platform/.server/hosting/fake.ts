import {
  HostingError,
  type IHostingClient,
  type IInvitation,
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
  /** the `connector_key` each tenant was created with */
  stored_connector_keys = new Map<string, string>();
  /** the `platform_client` each tenant was last sent */
  stored_platform_clients = new Map<
    string,
    NonNullable<IPutTenant["platform_client"]>
  >();
  /** the `attempt_key` (idempotency key) each tenant was last provisioned with */
  stored_attempt_keys = new Map<string, string>();
  /** the `org` (address and notification email included) each tenant was last
   * sent */
  stored_orgs = new Map<string, IPutTenant["org"]>();
  /** state a new or resumed tenant answers with; `creating` models a slow creation */
  create_state: ITenant["state"] = "live";
  /** error reported when `create_state` is `"failed"` */
  create_error: ITenant["error"] = null;
  /** a tenant that exists but that `get_tenant` answers 404 for, as a read
   * racing a creation would */
  hide_from_get = false;
  /** the join link that works for each member of each tenant: each
   * provisioning re-mints them, so only the newest answer's links are here */
  join_links = new Map<string, Map<string, string>>();
  private minted = 0;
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
    // a replay answers no links: they are credentials
    if (first) return { tenant: first.tenant, created: false, invitations: [] };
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
    const resuming = held?.state === "creating" || held?.state === "failed";
    const tenant: ITenant =
      held && !resuming
        ? held
        : {
            label,
            host: held?.host ?? site_host(label),
            npo_id: body.npo_id,
            state: this.create_state,
            version: this.create_state === "live" ? "1.0.0" : null,
            migration: this.create_state === "live" ? "0001_init" : null,
            release_id: null,
            error: this.create_state === "failed" ? this.create_error : null,
            created_at: held?.created_at ?? now,
            updated_at: now,
          };
    this.tenants.set(label, tenant);
    this.stored_attempt_keys.set(label, key);
    if (body.connector_key)
      this.stored_connector_keys.set(label, body.connector_key);
    if (body.platform_client) {
      this.stored_platform_clients.set(label, body.platform_client);
    }
    this.stored_orgs.set(label, body.org);
    // mirrors hosting's API: 201 when new or resuming from creating, 200 otherwise
    const answer = { tenant, created: !held || held.state === "creating" };
    this.answers.set(key, answer);
    // every attempt not replayed provisions the site, which mints each named
    // member a new link and ends the one before; a failed creation answers none
    const invitations: IInvitation[] = [];
    if (tenant.state !== "failed") {
      const links = this.join_links.get(label) ?? new Map<string, string>();
      const expires_at = new Date(Date.now() + 7 * 86_400_000).toISOString();
      for (const { email } of body.members) {
        const join_url = `https://${tenant.host}/join?token=t${++this.minted}`;
        links.set(email, join_url);
        invitations.push({ email, join_url, expires_at });
      }
      this.join_links.set(label, links);
    }
    const lost = this.lost_put_answers.shift();
    if (lost) throw lost();
    return { ...answer, invitations };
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

  async put_notification_address(
    label: string,
    body: { version: number; email: string | null }
  ) {
    this.enter({
      op: "put_notification_address",
      label,
      body,
      idempotency_key: idempotency_key.notification_address(body.version),
    });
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
