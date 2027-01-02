/**
 * the app's single import path into the design system: the published
 * components (re-exported from `./design-system`), plus the surface the app
 * needs that the design agent must never be handed —
 * `Form`/`RmxForm`/`useRmxForm` bind to react-router,
 * `FloatingField`/`FloatingInput` are the second field language (a property of
 * a field GROUP, never a control variant), and the rest are helpers that only
 * look like components to an extractor reading names off a barrel.
 *
 * `Tooltip` and `HoverCard` are flattened here like every other component, but
 * their PARTS are not: `./tooltip` and `./hover-card` both export `Arrow` and
 * `Content`, and a flat barrel can only hold one of each — so a caller needing
 * the parts takes the subpath, which is nearly all of them. `./masks` is
 * subpath-only outright, a namespace pair (`dollar`, `ein`) for that same
 * collision.
 */

// the registry's dashboard frame, copied in whole (`bg-design.json`): the app
// takes them as they come, so they sit here and not in the published set.
export {
  AppShell,
  type ShellAccount,
  type ShellCreate,
  type ShellSearch,
} from "./components/app-shell";
// not in the published set: `AskHost` renders nothing of its own — it is where
// `ask` mounts whatever it was handed — and `ask`/`ask_prompt` are functions.
export {
  _reset_asks,
  type AskFn,
  AskHost,
  type AskOpts,
  type AskProps,
  ask,
  use_ask,
} from "./components/ask/ask";
export { ask_prompt, use_ask_prompt } from "./components/ask/ask-prompt";
export { Avatar, AvatarGroup, initials } from "./components/avatar";
export { BareIconButton } from "./components/bare-icon-button";
export {
  Checklist,
  type ChecklistItem,
  type ChecklistSection,
  type ChecklistWords,
} from "./components/checklist";
// the registry's column filter; design-sync does not publish it, its chips or
// the description list until they are added to its `entry.tsx` and
// `config.json`.
export { ColumnFilter } from "./components/column-filter";
export { DescriptionList } from "./components/description-list";
export { FilterChips } from "./components/filter-chips";
export { BlockNote } from "./components/form/block-note";
export { FloatingField, FloatingInput } from "./components/form/floating-field";
export { Fieldset, Form, RmxForm, useRmxForm } from "./components/form/form";
export type { IMask } from "./components/form/mask-types";
export { ornament_end_cls } from "./components/form/ornament";
export type { Classes as FormClasses } from "./components/form/types";
export { useMaskedInput } from "./components/form/use-masked-input";
// not in the published set: it renders an sr-only bait input with no visual
// state at all, so there is nothing for the design agent to see or vary.
export { Honeypot } from "./components/honeypot";
export {
  Menu,
  MenuCheckboxItem,
  MenuHeader,
  MenuItem,
  MenuScroller,
  MenuSeparator,
} from "./components/menu";
// not in the published set: a part of `Modal`, not a card of its own.
export { ModalFoot } from "./components/modal";
export { type NavGroup, type NavItem, NavList } from "./components/nav-list";
export { type PageAction, PageHeader } from "./components/page-header";
export { PageState } from "./components/page-state";
export type { PayoutStatusType } from "./components/payout-status";
export { Popover } from "./components/popover";
export { popup_anim } from "./components/popup";
export type { IPrompt } from "./components/prompt/prompt";
// not in the published set: a part of `RadioGroup`, not a card of its own.
export { Radio } from "./components/radio";
// not in the published set: a stopgap for option tiles with no picture, which
// the registry's `radio-card` (a 4:3 cover each) can't draw.
export { type ITile, RadioTiles } from "./components/radio-tiles";
export type { Props as ComboProps } from "./components/select/combo";
export type { Props as MultiComboProps } from "./components/select/multi-combo";
export type { Props as SelectProps } from "./components/select/select";
export type {
  AsyncSource,
  FieldProps,
  Opt,
  QuerySource,
  Source,
  StaticSource,
  SyncSource,
} from "./components/select/types";
// the registry's sort header; design-sync does not publish it until it is
// added to its `entry.tsx` and `config.json`.
export {
  aria_sort,
  type SortDirection,
  SortHeader,
} from "./components/sort-header";
export { SplitDonut } from "./components/split-donut";
export type { StatusProps } from "./components/status/types";
// not in the published set: parts of `Tabs`, not cards of their own.
export { Tab, TabList, TabPanel } from "./components/tabs";
export type { ITarget, TTarget } from "./components/target";
export { smart_next, to_target } from "./components/target";
// the registry's text button; design-sync does not publish it until it is
// added to its `entry.tsx` and `config.json`.
export { TextButton } from "./components/text-button";
export { clear_toasts, show_toast } from "./components/toaster";
export { RouteProgress, TopBar } from "./components/top-bar";
export * from "./design-system";
export type {
  ApplicationMIMEType,
  ImageMIMEType,
  MIMEType,
} from "./types/mime";
