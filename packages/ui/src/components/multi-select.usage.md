# multi-select

Registry item `multi-select` (files: `components/multi-select.tsx` and `helpers/theme-host.ts`). Needs the `tokens` item, the `input` item (its label), the `tooltip` item (the popup motion), the `text-button` item, the `bare-icon-button` item and the `spinner` item, `react`, `@ark-ui/react` and `lucide-react`. The plain-CSS look is `multi-select-css`.

## API

`import { MultiSelect } from "./components/multi-select"`. A searchable pick of several options on Ark UI's combobox: the picks are removable tags in the field edge, a search input follows them, and the popup holds the rows under a bar of Select all, Clear and an optional Reset. Generic in the option type `T`.

```tsx
<MultiSelect
  label="Campaigns"
  hint="Leave empty to include every campaign."
  placeholder="Search campaigns"
  values={picked}
  on_change={set_picked}
  options={campaigns}
  item_key={(c) => c.id}
  item_text={(c) => c.name}
  item_meta={(c) => c.raised}
  on_reset={() => set_picked(saved)}
  noun={{ one: "campaign", other: "campaigns" }}
  name="campaign"
/>

<MultiSelect
  label="Partner organizations"
  values={hosts}
  on_change={set_hosts}
  options={{ items: data ?? [], loading: is_loading, error: failed ? "We couldn't load organizations. Check your connection." : undefined }}
  on_retry={refetch}
  item_key={(n) => n.id}
  item_text={(n) => n.name}
  noun={{ one: "organization", other: "organizations" }}
/>
```

- `values`, `on_change`: the picks, in the order they were made, and the whole new list after every change.
- `options`: a static list, or a query source `{ items, loading?, error? }` for a list the app is fetching. `loading` shows the ring and "Loading <things>…" in the rows' place; `error` is the failed line, written by the app ("We couldn't load organizations. Check your connection.").
- `on_retry`: draws "Try again" beside the failed line.
- `on_reset`: draws Reset at the end of the bar. It is off while the picks are the ones the field mounted with.
- `item_key`: a stable id per option (default `String(v)`), and what a hidden input carries. `item_text`: what search matches, what a row reads and what a tag's remove button names (default `String(v)`). `item_meta`: a row's second line. `render`: a row's body and a tag's label in place of the text (a mark beside a name); the remove button still says `item_text`.
- `noun`: what is being picked, `{ one, other }`, for the status lines: "No organization matches “zzq”.", "Loading organizations…". Name the thing; the default is "option".
- `select_all_label`: the Select all text, given the count of rows a typed query left (undefined with none). Default "Select all", "Select all 4".
- `label`, `hint`, `placeholder`: the field's name, the help under it, and the input's placeholder, which shows only while nothing is picked.
- `required`: the label's star and `aria-required` on the input. Native `required` is withheld, so the browser's bubble does not run before the app's own check.
- `error`: the message under the control; the edge turns destructive and the input is `aria-invalid`. The app writes the copy ("Choose at least one campaign.").
- `disabled`: the input, the chevron and every remove button are off.
- `name`: a hidden input per pick carrying its `item_key`; nothing picked submits nothing. The search text is never submitted.
- `classes`: `container`, `control`, `label`, `options` (the popup), `option` (each row), appended last.
- `ref`: the input, for an error summary's link or a form library's focus.

Empty means "no filter" only where the field's hint says so ("Leave empty to include every campaign.").

## Behavior

- Typing filters the rows by `item_text`. A pick resolves against the whole list, never the filtered rows, so picks the query hides stay picked. The query empties after each pick, and the popup stays open.
- Select all adds the rows shown and never drops picks the query hides; while a query is typed it reads "Select all N". It is off when every shown row is picked or none match. Clear removes every pick, the hidden ones included, and is off while nothing is picked.
- Statuses replace the rows: loading (ring and line), failed (the line and Try again) and no match (`No <thing> matches “<query>”.`, with the bar kept and Select all off). Loading and failed have no bar.
- Keyboard: the arrows move the highlight, Home and End jump, Enter toggles the highlighted row, and Backspace on an empty query removes the last tag. Escape or a press outside closes the popup; a press on a tag's remove, the chevron or the bar leaves it open.
- The body of tags scrolls past 12.5rem and never chains to the page. It has the tabs' edge fade, 28px on the side with more to scroll, and none when nothing scrolls or where the browser has no `animation-timeline`. The chevron is pinned to the first row outside the body, so it never scrolls away or sits under the fade, and turns over while open.
- What scrolls into view: the input when it takes focus or is typed in (the nearest edge, inside the body only); after a pick the body runs to its end, so the newest tag and the input show; after a tag is removed focus moves to the input and the body keeps its place, unless the input needs it; a remove button that takes focus scrolls into view.

## The popup

It floats over whatever it opens on, as `select`'s does, the control's width, 8px under it, at most 20rem or the room there is, and flips above with no room below. In a modal it is portaled into the open dialog by the registry's theme host: it may cover the dialog's footer and adds no height to its body, so the dialog has no blank band and does not grow. Its look is `select`'s list: the popover fill, hairline edge, card corner and floating shadow; picked rows on `--secondary-active`, the highlighted row on `--secondary-hover`, a check on picked rows.

## Accessibility

- The input is `role="combobox"` with `aria-expanded` and `aria-autocomplete="list"`, named by the label, described by the hint and the error.
- The rows are a listbox, `aria-multiselectable="true"`, named by the label; each row is an option with `aria-selected`.
- A polite live region says "N selected" after a change, "N results" or the no-match line as a query narrows, and the loading and failed lines while the popup is open. It stays rendered while empty.
- Tab reaches every tag's remove button, each named "Remove <name>", then the input. The remove buttons and the chevron have a hit area of `--ds-hit-target`: 24px, 44px on a coarse pointer.
- The bar's actions are reached with the pointer; a keyboard user picks and clears row by row and with Backspace.

## Theming

Every color is a role: `--surface`, `--input`, `--input-hover`, `--ring`, `--destructive`, `--destructive-subtle-fg`, `--gray-3`, `--hairline`, `--gray-11`, `--gray-12`, `--accent-11` (the held-open chevron), `--popover`, `--secondary-hover`, `--secondary-active` and `--link`. A theme or `.dark` recolors it. The field is 42px tall at its smallest, its text 10px in from the edge (the 32px tags and input sit in 4px of block padding); its 14px text is 16px on a coarse pointer, so a phone does not zoom on focus.
