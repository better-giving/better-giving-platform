import type { ReactNode } from "react";
import { render } from "react-email";

/** Keep each label and value on one line. Tables marked as data tables
 * use React Email's column formatter. */
export function render_text(node: ReactNode) {
  return render(node, {
    plainText: true,
    htmlToTextOptions: {
      selectors: [
        { selector: "td", format: "inline" },
        { selector: "th", format: "inline" },
      ],
    },
  });
}
