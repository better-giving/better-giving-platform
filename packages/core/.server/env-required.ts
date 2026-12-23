// the value is passed in rather than looked up by name: the browser test
// bundle gets these as per-key `process.env.X` defines
// (apps/platform/vite.config.ts), and a define only replaces that exact
// spelling. `process.env[name]` would match only the `process.env: {}`
// catch-all beside them, so every key would read undefined and every `required`
// call would throw.
export const required = (name: string, value: string | undefined): string => {
  if (!value) throw new Error(`${name} is not set`);
  return value;
};
