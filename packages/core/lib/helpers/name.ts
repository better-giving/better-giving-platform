export const to_full_or_anonymous = (
  first_name?: string,
  last_name?: string
): string =>
  [first_name, last_name]
    .map((p) => p?.trim())
    .filter(Boolean)
    .join(" ") || "Anonymous";

export const from_full = (
  full_name: string | null | undefined
): { fn?: string; ln?: string } => {
  const trimmed = full_name?.trim();
  if (!trimmed) return { fn: undefined, ln: undefined };
  const [fn, ...rest] = trimmed.split(/\s+/);
  return { fn, ln: rest.length ? rest.join(" ") : undefined };
};
