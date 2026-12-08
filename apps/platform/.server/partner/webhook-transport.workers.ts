// the cloudflare (workerd) sender, swapped in for webhook-transport.ts: workerd
// has no connect-time `lookup` to pin the checked address to.
export { fetch_transport as default_transport } from "./webhook-send";
