// workerd has no connect-time `lookup` to pin the checked address to, so the
// sender is the fetch one.
export { fetch_transport as default_transport } from "./webhook-send";
