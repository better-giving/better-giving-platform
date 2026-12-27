// readers of the grants schedule mail's text part

/** the text line beginning with `first`, split on the column gutter */
export const row_cells = (text: string, first: string) =>
  text
    .split("\n")
    .find((l) => l.trimStart().startsWith(`${first} `))
    ?.trim()
    .split(/\s{2,}/);

/** the two text lines under a grant's name, split on the column gutter: its id
 * and effect, then its figures */
export const grant_cells = (text: string, name: string) => {
  const lines = text.split("\n").map((l) => l.trim());
  const at = lines.indexOf(name) + 1;
  return at && lines.slice(at, at + 2).map((l) => l.split(/\s{2,}/));
};
