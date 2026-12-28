# avatar

Registry item `avatar` (file: `components/avatar.tsx`). Needs the `tokens` item, `react` and `lucide-react`.

A person or an organization: a photo, a logo, or their initials. A row's thumbnail, a byline, a card header, the account button in a top bar, a stack of supporters.

## API

`import { Avatar, AvatarGroup, initials } from "./components/avatar"`.

```tsx
<Avatar name="Maya Reyes" src={photo_url} />
<Avatar name="Spring clean-up fund" src={logo_url} logo shape="square" size="lg" />
<Avatar name="Apple Pay" src={apple_pay} size="xs" logo />
<Avatar as="button" name="Amara Lindqvist" aria-haspopup="menu" aria-expanded={open} onClick={toggle} />

<AvatarGroup aria-label="Maya Reyes, Dan Ortiz and 11 more supporters" more={11} size="sm" on="card">
  <Avatar name="Maya Reyes" src={maya} size="sm" />
  <Avatar name="Dan Ortiz" src={dan} size="sm" />
</AvatarGroup>
```

`Avatar`:

- `name`: the person or organization. Its initials (the first letter of the first and the last word, `initials(name)`) are drawn uppercase at weight 700, `--accent-12` on `--secondary`, and stay behind the image as its fallback. With no name the avatar draws lucide's `user-round` at 55% and is decorative.
- `src`: a photo that fills the avatar (`object-fit: cover`, `alt=""`). The initials show while it loads; if it fails the image is dropped and the initials stay. On a `logo` tile the filled image covers them while it loads too (see `logo`).
- `size`: `"xs" | "sm" | "md" | "lg" | "lg-plus" | "xl" | "2xl"`, default `"md"`: 14, 24, 32, 40, 48, 64 and 96px, initials at 12, 12, 14, 16, 20 and 30px (none at `xs`; 10px at `sm` in a group).
- `xs` is 14px and only for logos, flags and coin marks in a compact control. It always draws the logo tile and never draws initials or a glyph, so give it an image or leave the avatar out. It has no `+N` chip and no button or link form. Its ring is 1.5px. It needs `logo` (a type error without it), draws no hairline, and `name` only names the image; a failed image leaves the empty `--gray-1` disc. Its `color` is `--accent-12`; a mark in `src` keeps its own colors.
- `shape`: `"circle" | "square"`, default `"circle"`. The square tile takes the control corner (`--radius`, 6px) up to `lg-plus` and the card corner (`--radius-card`, 12px) at `xl` and `2xl`.
- `logo`: a logo tile: the page fill (`--gray-1`) with a 1px `--hairline` edge, the image contained rather than cropped. The image takes the tile's own fill (`--gray-1`, and the hover or pressed fill on a button or link), so the logo sits on `--gray-1` and a logo with transparency never shows the initials through it. The filled image covers them while it loads too, so the tile is blank until the logo draws; the initials show only if it fails and the image is dropped.
- `as`: `"span"` (default), `"button"` or `"a"` (with `href`). The control forms take hover `--secondary-hover`, pressed and `aria-expanded={true}` `--secondary-active` (under forced colors, which drop the fill, a 2px `Highlight` outline 2px out marks it held), and the focus ring, and pass their native props through; `type` defaults to `"button"`.
- `decorative` (span only): beside a visible name, where reading it again would repeat it.
- `classes`: appended last.

`AvatarGroup`:

- `aria-label` (required unless the group is `aria-hidden`): the group's name, saying who and how many ("Maya Reyes, Dan Ortiz and 11 more supporters"). A group inside a control is `aria-hidden` instead and takes no label: the control is named.
- `children`: `Avatar`s, each overlapping the one before it by a quarter of its size (3.5px at `xs`; an eighth, 3px, at `sm`), the last on top, with a 2px ring (1.5px at `xs`) of the surface between them (`--avatar-overlap` and `--avatar-ring-w`, set by each size). Initials and glyphs center in the part the next avatar leaves uncovered. Under forced colors, which drop the ring, each avatar gets a 1px `CanvasText` outline.
- `more`: the count past the avatars shown, drawn as a "+N" chip (`--gray-3` fill, `--gray-12` ink) at the end, hidden from the reader since the label says it; none at 0.
- `size`: the chip's size; give it the avatars' own. Default `"md"`. `"xs"` has no chip: with `size="xs"`, `more` is a type error.
- `on`: `"background" | "card"`, optional with no default. The ring is the surface the stack sits on. On a surface that changes fill (a pill, a primary button), set `--avatar-ring-on` on the host to the host's own fill for each state and leave `on` unset. With neither, the ring is `--background`.
- `classes`: appended last.

## Accessibility

- Informative (a name, not decorative): `role="img"` named by the name; the initials and the image are hidden from the reader.
- Decorative or nameless: `aria-hidden`.
- As a button or link: the control, named by its own `aria-label` or else the name. A menu button adds `aria-haspopup` and `aria-expanded`.
- A named group is `role="group"` named by its `aria-label`; an `aria-hidden` group has no role. The chip is `aria-hidden`.
- Focus on the control forms shows the 2px `--ring` outline 2px outside. Their hit area is at least `--ds-hit-target` (24px, 44px on a coarse pointer; the `variables` note), centred, without changing the drawn size.

## Theming

Reads `--secondary`, `--secondary-hover`, `--secondary-active`, `--accent-12`, `--gray-1`, `--gray-3`, `--gray-12`, `--hairline`, `--background`, `--card`, `--ring`, `--radius` and `--radius-card`, which alias scale steps, so a theme or `.dark` recolors it.
