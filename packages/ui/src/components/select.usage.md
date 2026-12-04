# select

Registry item `select` (files: `components/select.tsx`, `helpers/theme-host.ts`). Needs the `input` item (for `Label` and the field look), the `tooltip` item (for the shared popup motion in `components/popup.ts`), `react`, `@ark-ui/react` and `lucide-react`.

## API

Two modes from `./components/select`: the browser's own `NativeSelect`, and `Select`, a listbox on Ark UI.

```tsx
<NativeSelect label="Gift frequency" name="frequency" error={errors.frequency}>
  <option value="monthly">Monthly</option>
  <option value="yearly">Yearly</option>
</NativeSelect>

<Select
  label="Organization"
  options={[
    { value: "harbor", label: "Harbor Food Bank", meta: "San Diego, CA" },
    { value: "mill", label: "Old Mill Arts Council", meta: "Closed", disabled: true },
  ]}
  value={value}
  on_change={set_value}
/>
```

`NativeSelect`:
- `label` (required): drawn above the control and tied to it with `for`; at the inline size it is read but not drawn.
- `size`: `"field"` (default) is the input's box at exactly `--field-size` (42px), the same height as `Select`'s trigger and a `btn-field` button; `"inline"` is the md button's 36px box (edge included, 12px side inset, semibold), for a select beside buttons in an actions row.
- `error`: the predicate under the control, lowercase with no full stop (`"required"`). Aligned to the control's start edge at both sizes.
- `required`: draws the label's marker and sets `aria-required`; native `required` is withheld so your own validation reports the error.
- `id`: the `<select>`'s id, for an error summary's link or another element's `aria-describedby`; minted when absent. The label's `for` and the error's id follow it.
- `classes`: appended last, on the root. Every other prop is the native `<select>`'s; the options are its children.

`Select` (controlled):
- `label` (required), `options` (required): `{ value, label, meta?, disabled? }`. `label` is the first line and what type-ahead matches; `meta` is an optional second line.
- `value` (required): the chosen value, or `null` for the placeholder. `on_change(value)` (required) gets the picked value.
- `placeholder`: default `"Select one"`. `error`, `required`, `disabled` and `classes` as above.
- `name`: submits the value with a form, through a hidden native select.
- `id`: the trigger's id, for an error summary's link or another element's `aria-describedby`. The trigger stays named by `label` (`aria-labelledby`), so a second `<label for>` would not rename it.
- `ref`: the trigger `<button>`; focus it to move focus to the select (a failed submit, say).

The trigger is exactly the field height, `--field-size` (42px), with a value, the placeholder or an error, so it lines up with the fields and buttons in its row.

Which to use: `NativeSelect` on touch, inside a host page's iframe (a popup can be clipped or blocked there) and for a short list of plain words. `Select` when a row needs a second line, the list is long, or the form is controlled and renders its own label and error.

## States

- Hover darkens the edge (`--input-hover`); an invalid control keeps its `--destructive` edge.
- Focus-visible draws a 2px `--ring` outline with no offset.
- Disabled takes the disabled fill and ink and the not-allowed cursor.
- Error: the `--destructive` edge and the predicate under the control.
- Open (`Select`): the chevron turns over; the checked row is `--secondary-active` with a check on the right; the row the arrow keys are on is `--secondary-hover`; a disabled row is muted and takes no pointer. The second line is gray-11 at rest and gray-12 on a highlighted or checked row.
- Forced colors (`Select`): both row tints are repainted away, so the row the arrow keys are on draws a 2px `CanvasText` outline inside its edge; the checked row keeps its check.

## Accessibility

- `NativeSelect`: the label is a `<label for>`; an error sets `aria-invalid` and adds the message to `aria-describedby`, after any ids you pass. The OS picker brings its own keyboard and type-ahead.
- `Select`: the trigger is a `<button>` with `role="combobox"`, which reads its text as the current value, and `aria-haspopup="listbox"`, `aria-expanded` and `aria-labelledby` pointing at the label; an error sets `aria-invalid` and `aria-describedby`. Arrow keys move the highlight and skip disabled rows, Enter picks, Escape closes without picking, typing jumps to a matching row (and picks it on the closed trigger), and focus returns to the trigger on close.

## Theming

The control is `.field-input` (10px padding on every side, the text 10px in; a native select's end padding is 38px, so the chevron keeps its 8px gap from the text); the error is `.field-err` in `--destructive-subtle-fg`. The popup is `--popover` with a 1px `--hairline` edge and `--shadow-floating` on the card corner, at `z-floating`, with a 4px inset, positioned `fixed`; rows are `.selector-opt` on the control corner. The popup runs the shared `popup-in` and `popup-out` motion at `--duration-fast`, and the chevron turns at the same speed; both collapse under reduced motion. A theme or `.dark` recolors all of it. The popup is portaled into the nearest element above the trigger that carries `data-theme`, `.dark` or `.light` or is an open modal dialog (`aria-modal="true"`: a `Modal` box, a sheet, an app shell's drawer), or into `<body>` when there is none, so a list opened in a themed area of the page is drawn in that area's theme, and a modal that hides the rest of the page from the reader and the pointer does not hide the list. That area is looked up again each time the list opens and, while it is open, whenever a `class` or `data-theme` changes in the page, so a light or dark switch made after the select mounted, on `<html>` or on a themed area, reaches the list. A box of your own around the select with a `transform`, `translate` or `scale` becomes the list's containing block and can clip it. `helpers/theme-host.ts` does the lookup, as for the `tooltip`, `menu` and `nav-list` items.
