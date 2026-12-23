/** the person's name as every account label shows it: the account row, the
 *  menu header, the initials. built from the profile's two halves, which the
 *  profile form writes; `fallback` is the session's `name`, for an account
 *  whose halves are both empty */
export function display_name(
  first: string | null | undefined,
  last: string | null | undefined,
  fallback: string
): string {
  return [first, last].filter(Boolean).join(" ") || fallback;
}
