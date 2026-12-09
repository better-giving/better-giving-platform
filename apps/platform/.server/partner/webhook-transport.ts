// the vercel (node) sender. the cloudflare build resolves this module to
// webhook-transport.workers.ts instead (plugins/workers-swaps.ts).
export { https_transport as default_transport } from "./webhook-send";
