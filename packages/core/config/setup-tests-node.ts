import { scrub_ambient_credentials } from "./scrub-test-env";

// a vite config only scrubs the `test.env` copy it builds, not the worker's
// inherited process.env; scrub before test modules import so unstubbed reads
// fail fast.
scrub_ambient_credentials(process.env);
