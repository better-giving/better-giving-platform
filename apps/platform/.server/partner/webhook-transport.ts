// the vercel (node) sender. the cloudflare build resolves this module to
// webhook-transport.workers.ts instead (WORKERS_SWAPS in vite.config.ts).
export { https_transport as default_transport } from "./webhook-send";
