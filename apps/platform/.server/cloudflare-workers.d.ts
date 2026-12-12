// the bindings `import { env } from "cloudflare:workers"` carries, declared by
// hand for the same reason `cloudflare.ts` hand-declares its context: the
// generated runtime types are not loaded in this project. one entry per
// binding in cloudflare.config.ts.
declare module "cloudflare:workers" {
  export const env: {
    UPLOADS_BUCKET: import("./r2-store").IR2Bucket;
    DOCS_BUCKET: import("./r2-store").IR2Bucket;
    EMAIL: import("./email-binding").IEmailBinding;
  };
}
