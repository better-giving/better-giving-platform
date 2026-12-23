/** `raw` as a URL, or undefined when it can't be parsed. try, not
 * `URL.canParse` or `URL.parse`: this runs in visitors' browsers, and safari
 * has them from 17 and 18 */
export function parse_url(raw: string, base?: string): URL | undefined {
  try {
    return new URL(raw, base);
  } catch {
    return undefined;
  }
}
