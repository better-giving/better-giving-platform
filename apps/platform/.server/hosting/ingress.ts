import { type IFetcherBinding, worker_bindings } from "../cloudflare";
import { site_host } from "./label";

/** the `TENANT_INGRESS` Service Binding when running on a Worker that declares
 * it (`hosting-dispatcher`'s `TenantIngress` entrypoint), else undefined */
export const tenant_ingress_binding = (): IFetcherBinding | undefined =>
  worker_bindings()?.TENANT_INGRESS;

/** fetches a hosted tenant identified strictly by its registry `label`
 * (`site_host(label)`). routes over `TENANT_INGRESS` when bound, falling back
 * to public HTTPS `fetch` when unbound (local dev, tests, or before hosting
 * deploys). `label` must come from `hosted_sites.label`, never caller input */
export function tenant_fetch(
  label: string,
  path: string,
  init?: RequestInit,
  opts?: { binding?: IFetcherBinding; fetch?: typeof fetch }
): Promise<Response> {
  const url = `https://${site_host(label)}${path}`;
  const binding = opts?.binding ?? tenant_ingress_binding();
  if (binding) return binding.fetch(url, init);
  return (opts?.fetch ?? fetch)(url, init);
}
