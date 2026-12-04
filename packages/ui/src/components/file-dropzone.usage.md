# file-dropzone

Registry item `file-dropzone` (file: `components/file-dropzone.tsx`). Needs the `tokens` item, the `button` item (Replace and Remove, and the look of the phone prompt), the `text-button` item (Cancel and Try again), the `progress` item (1.2.0 or later, for `valuetext` and the indeterminate bar), `react`, `@ark-ui/react` (its `file-upload`) and `lucide-react`.

A photo or file field: an area to drop a file on or press, the upload in flight with its bar, and the held file as a preview. The item uploads nothing. It hands the picked file to `on_select`; the app uploads it and reports back through `upload`, `file` and `error`.

## API

`import { FileDropzone } from "./components/file-dropzone"`.

```tsx
<FileDropzone
  label="Photo"
  required={false}
  hint="PNG, JPEG or WebP, at least 1200 pixels wide, up to 5 MB."
  max_size={5_000_000}
  file={photo}                 // { name, size?, src, alt, detail } once it is up
  upload={in_flight}           // { name, size, progress? } while it goes up
  error={failed ? "The upload failed." : undefined}
  on_select={(file) => start_upload(file)}
  on_cancel={cancel_upload}
  on_remove={() => set_photo(null)}
  on_retry={retry_upload}
  labels={{ prompt: "Drop a photo here, or", add: "Add photo", replace: "Replace photo" }}
/>
```

- `label` (required): the field's name; it names the area (`aria-labelledby`). `required` true draws the star, false "(optional)".
- `hint`: under the area: the types, the size and the shape it should be. It describes the area.
- `accept`: MIME types the picker offers and a drop is held to, default `["image/png", "image/jpeg", "image/webp"]`. `max_size`: the largest file in bytes. A file outside either is refused with a message under the area and never reaches `on_select`.
- `on_select(file)` (required): a picked or dropped file that passed. Start the upload here.
- `upload`: `{ name, size, progress? }` (progress 0 to 100) while the file goes up; it wins over `file`. Without `progress` (no progress events) the bar is indeterminate: no percent, and the status reads `Uploading <name>`. `on_cancel` draws Cancel in it.
- `file`: `{ name, size?, src?, alt?, detail? }`, the file the app holds, drawn as the preview: the image (`src`, with `alt`, default `""`) at 16:9 in a hairline frame, the name and the size (and `detail`, such as "2400 × 1350"; `size` is optional on a held file, and the meta line under the name shows only what is known, none at all when neither is), Replace and, with `on_remove`, Remove.
- `error`: the app's own message, such as a failed upload; `on_retry` adds a Try again text button after it. A refused file's message replaces it until the next file passes, Remove or Cancel is pressed, or `file` or `upload` changes.
- `disabled`: greyed and inert but still focusable, so the hint is read.
- `labels`: any of the words, all neutral by default: `prompt` ("Drop a file here, or"), `choose` ("choose a file"), `dragging` ("Drop the file to upload"), `add` ("Add a file"), `replace` ("Replace file"), `remove`, `cancel`, `retry` ("Try again"), `uploading_detail` ("uploading"), and the functions `progress(name)`, `uploading(name, pct)`, `uploading_unknown(name)` ("Uploading <name>", for an upload with no progress), `uploaded(name)`, `wrong_type(file, types)` and `too_large(file, size, limit)`, and `too_many` ("Drop one file at a time."), for a drop of more than one file. Pass the product's words ("photo") here.
- `classes`: appended last, on the root.
- `format_bytes(n)` ("8.4 MB", decimal units) and `type_list(accept)` ("PNG, JPEG or WebP") are exported for the hint.

## States

- Idle: a 24px `ImageUp` glyph and the prompt with its link-styled words in `--link` at weight 600 (not underlined: it is not a link), on `--panel` inside `--ds-dropzone-edge`, `1px dashed var(--input-hover)`, declared on the area. At least 128px tall (112px under 640px), 20px by 16px padding, the control corner.
- Hover: `--gray-4`. Focus: the house ring, 2px of `--ring` 2px out.
- A file held over it (`data-dragging`, from Ark): a 2px dashed `--ring` edge on `--secondary`, the prompt in accent-12 and the line becomes `dragging`. The padding shrinks 1px, so the box does not move.
- Uploading (`aria-busy`, never `disabled`): a solid `--hairline` edge on `--card`; the file row (glyph, name, "1.8 MB · uploading", Cancel) and the registry progress bar named `progress(name)`, "Uploading <name>", with `aria-valuetext` the bare percent. The area becomes a `group` out of the tab order, so Cancel is the stop after it; focus already on the area stays there, and pressing the area opens nothing.
- Preview: the image, the file row, Replace (secondary sm) and Remove (ghost sm). Replace opens the picker again; Remove calls `on_remove` and, once the app clears `file`, focus goes back to the empty area. Cancel does the same once `upload` clears, or goes to Replace when the app still holds a file. A file picked from the area or through Replace while focus is in the field moves focus to Cancel while it goes up, then to the new preview's Replace (or the area, if the upload fails). Focus the reader has moved elsewhere in the meantime stays there.
- The item keeps no file of its own: picking or dropping the same file again (the retry after Cancel, Remove or a failed upload) reaches `on_select` again. A drop or a pick holds one file; two or more are refused with `too_many`, every file of them, even when one would pass.
- Error: the `--destructive` edge, still dashed, `aria-invalid`, and the message directly under the area in `field-err` ink, `role="alert"`, first in the area's `aria-describedby`. The same refusal twice in a row is announced twice: the alert is a new element each time.
- Disabled: `aria-disabled`, opacity .6, `--gray-3`, `not-allowed`; it stays in the tab order.
- Disabled or uploading, the field takes no drop, and a file dropped on the area or anywhere on the page is held back (`dragover` and `drop` prevented, `dropEffect` none) so the browser does not open it in place of the page. The guard goes when the state ends.
- Under 640px, or on a coarse pointer at any width, the prompt is drawn as an "Add a file" secondary sm button (`add`): a phone has no drag source. It is a span with the button's look; the area is still the one control pressed, so nothing is nested.

## Accessibility

- The area is `role="button"`, `tabindex="0"`, named by the label and described by the message and the hint. Enter, Space and a press open the picker; dropping is an enhancement. The native file input is hidden, `tabindex="-1"` and `aria-hidden`.
- One polite `role="status"` region is mounted with the field and only its text changes: `uploading(name, pct)` at 0, 25, 50 and 75% ("Uploading harbor-van.jpg, 50%"), then `uploaded(name)` once the file that was in flight is the one held. A refused file is announced by the `role="alert"` message, not repeated here.
- The percentage beside the bar is `aria-hidden`; the bar's `aria-valuetext` says it.
- Glyphs are `aria-hidden`.

## Theming

Reads `--panel`, `--gray-3`, `--gray-4`, `--gray-11`, `--gray-12`, `--input-hover` (through `--ds-dropzone-edge`), `--ring`, `--secondary`, `--accent-12`, `--card`, `--hairline`, `--destructive`, `--link` and the corner `--radius`, so a theme or `.dark` recolors it. The plain-CSS look is `file-dropzone-css`.
