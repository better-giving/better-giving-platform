# file-dropzone

Registry item `file-dropzone` ships `components/file-dropzone.tsx`. Needs the `tokens` item, the `button` item, the `text-button` item, the `ext-link` item, the `progress` item (1.2.0 or later), `react`, `@ark-ui/react` and `lucide-react`.

Pick or drop one file. The app handles uploads and cropping and reports the result through `file`, `upload` and `error`.

## API

```tsx
import { FileDropzone } from "./components/file-dropzone";

<FileDropzone
  label="Attachment"
  accept={["application/pdf", "image/png", "image/jpeg"]}
  facts
  max_size={4_000_000}
  file={attachment}
  upload={in_flight}
  error={error}
  on_select={start_upload}
  on_cancel={cancel_upload}
  on_remove={() => set_attachment(null)}
  on_retry={retry_upload}
/>

<FileDropzone
  label="Banner"
  aspect={4}
  facts={{ dimensions: "Best at 1600 × 400 px" }}
  hint="Leave this empty to use the default image."
  max_size={5_000_000}
  file={banner}
  on_select={open_new_image}
  on_crop={edit_banner}
  on_remove={() => set_banner(null)}
/>
```

- `label` names the field. Set `required` to true for a star or false for “(optional)”. The app validates required fields.
- `facts` lists what the field takes inside the empty box, after the prompt: the names of the `accept` types, the limit from `max_size` (“Up to 4 MB”), then the picture's dimensions when you pass `facts={{ dimensions }}`. Off by default. Write the whole phrase for `dimensions`: “Best at” advises, “At least” is a rule. The field does not measure a picture, so `dimensions` refuses nothing. Leave out the shape, which the box shows. An empty `accept`, a missing `max_size` or a blank phrase leaves that fact out. Sizes are decimal: `max_size={5_000_000}` reads “Up to 5 MB”, and `5 * 1024 * 1024` reads “Up to 5.2 MB”. A type the field has no name for shows its subtype in capitals, and `video/*` shows “*”. In a round field keep `accept` to six types or use `image/*`, since a list that wraps to three lines can touch the curve.
- `hint` is the app's own sentence. With `facts` on it stands under the label in `text-sm`, gray-11, 8px above the box. With `facts` off it sits 8px below the area or its error in `text-xs` (12px on a 16px line), gray-11, and carries the types and the limit too. `format_bytes(n)` and `type_list(accept)` format values such as “8.4 MB” and “PNG, JPEG or WebP”.
- `accept` defaults to `["image/png", "image/jpeg", "image/webp"]`. If it includes any type outside `image/`, the field treats every selection as a document, even an image with a `src`. It ignores `aspect`, `round` and `on_crop`.
- `on_select(file)` receives one native File that passes `accept` and `max_size` (bytes). More than one file fails the whole selection. The same file can be picked again after a cancellation or failure.
- `file` takes `{ name, href?, src?, alt? }` or null. A document shows its name above Replace and, with `on_remove`, Remove. The name uses regular text. An HTTP or HTTPS `href` makes it an `ExtLink` to the stored file, underlined on hover and on keyboard focus. Long names truncate visually and retain their full accessible name.
- An image field with `file.src` shows the picture with `file.alt` (default `""`). Without a source it shows the file name. `aspect` is width divided by height. Use `4` or `16 / 9` for a full-width picture, `1` for a square, or `round` for a circle. A square or circle is 192px across, and 112px below 640px while `facts` is off. A specified shape applies while empty, uploading and held. Content taller than the shape grows the box: from 640px up, an empty box with the types and a limit or dimensions is about 122px high at least, so with `aspect={4}` in a field narrower than about 488px, the empty box is taller than the picture that replaces it. Without a shape the field starts as a plain box and shows a held image at 16:9.
- `on_crop()` adds Crop beside Replace for a held picture. Open a crop dialog locked to the field's shape and update `file.src` when the user saves. Keep the original if they cancel.
- `upload` takes `{ name, size, progress? }` and takes precedence over `file`. Pass a percentage from 0 to 100 or omit it for an indeterminate bar. `on_cancel()` adds Cancel. Clear `upload` on cancellation or failure to restore the previous file.
- `error` shows an alert under the field. `on_retry()` adds Try again, in the link color. A rejected selection temporarily replaces the app's error and keeps the held file. While a message shows, the box takes the `--destructive` edge. During an upload, or with a picture held, no edge turns red, so the message is in red words instead. A successful pick, removal, cancellation or file change clears the refusal.
- `disabled` blocks picking, replacement drops and edits. `classes` appends classes to the root.
- `ref` hands out `focus(options?)`. It goes to the empty box, disabled or not, to Cancel during an upload (or the busy group without `on_cancel`), and to Replace on a held file (or the group while `disabled`). Use it to move focus to the field that failed a submit. It scrolls as the browser does unless you pass `{ preventScroll: true }`.
- `labels` accepts overrides for `prompt`, `choose`, `dragging`, `add`, `replace`, `crop`, `remove`, `cancel`, `retry`, `uploading_detail`, `too_many` and the functions `progress(name)`, `uploading(name, pct)`, `uploading_unknown(name)`, `uploaded(name)`, `limit(size)`, `wrong_type(file, types)` and `too_large(file, size, limit)`. `limit` is the size line of `facts`. Give action labels the verb alone. The field label is appended to each held action's accessible name. `uploading_detail` comes before the size, as in "Uploading 1.8 MB", so start it with a capital.

## Moving to `facts`

Make both edits together, or the box and the sentence say the same thing twice. Take the types, the limit and the dimensions out of `hint`, and turn `facts` on:

```tsx
// before
<FileDropzone hint="PNG, JPEG or WebP, at least 1200 pixels wide, up to 5 MB." max_size={5_000_000} />
// after
<FileDropzone facts={{ dimensions: "At least 1200 px wide" }} max_size={5_000_000} />
```

Keep `hint` only for a sentence that says something else, such as “Leave this empty to use the default image.” The limit is drawn from `max_size`, so pass it. A field left as it is looks and reads the same.

Turning `facts` on also changes a few things around it. `hint` moves from under the box to under the label. Squares and circles stay 192px on a phone. Try again sits 12px after the message. A file over the limit reads “harbor-van.jpg is 8.4 MB, over the 5 MB limit.” In the box and in the `types` that `labels.wrong_type` receives, Word, Excel and PowerPoint files go by those names and `text/plain` reads “TXT”. `image/*` reads “Any image” in the box and “image” in those `types`.

## States

The facts show while the field is empty: at rest, with a file held over it, disabled, and after a refused or failed file that leaves it empty. They are not in the page while a file is uploading or held.

The plain box keeps the same dashed edge and minimum height empty and with a file (128px, or 112px below 640px). The whole empty box opens the picker. On a phone or coarse pointer the Add prompt replaces the drag instruction below the upload icon. Below 640px, a full-width box with `facts` draws the icon at 20px beside the prompt. In a square or circle use a short label such as `labels={{ add: "Add logo" }}`.

During upload the plain field shows the name, size, progress bar and percentage when known. A shaped field keeps only the bar and optional Cancel inside the shape. Busy and disabled fields block drops and prevent the browser from opening a dropped file in place of the page.

## Accessibility

Enter, Space and click open the picker from the empty area. A held file is a labelled group that still accepts a replacement drop. Only Replace opens the picker. The name link announces the file name followed by “opens in a new tab”. The group and empty area point to the error first, then the hint. The empty area points to the facts last, so each fact is read once, after the field's name.

Focus follows a pick to Cancel during upload and to Replace when the upload finishes. Remove returns it to the empty area. Cancel returns it to the previous file or the empty area. Focus moved to a control outside the field stays there.

The status region announces progress at 25% steps or says “Uploading” with the file name when progress is unknown. It announces completion when that file lands. Each refusal gets a fresh alert.

## Moving to version 2

Remove `size` and `detail` from held files. Keep `size` on `upload`. Remove `labels.view`. Pass `file.href` to link a displayed file name. When an image field shows a picture, add a separate link if people need to open the original. Use `on_crop` to offer Crop.

Use verbs alone in `labels.replace`, `labels.crop` and `labels.remove`. The field adds its name for screen readers.

## Theming

The field reads `--panel`, `--input-hover` through `--ds-dropzone-edge`, `--gray-3` through `--gray-5`, `--gray-11`, `--gray-12`, `--ring`, `--secondary`, `--accent-12`, `--card`, `--hairline`, `--destructive`, `--destructive-subtle-fg`, `--link`, `--link-hover` and `--radius`. The plain CSS version is `file-dropzone-css`.
