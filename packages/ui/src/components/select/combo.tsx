import {
  Combobox,
  ComboboxClear,
  ComboboxContent,
  ComboboxInput,
  ComboboxTrigger,
} from "@ui-sdk/react/combobox";
import { X } from "lucide-react";
import {
  type ReactNode,
  type Ref,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ornament_end_cls,
  ornament_end_inboard_cls,
  ornament_start_cls,
} from "../form/ornament";
import { RESULT_LIMIT } from "./classes";
import { contains } from "./internal/contains";
import { FieldFrame } from "./internal/field-frame";
import { use_opt } from "./internal/opt";
import { Options } from "./internal/options";
import { popup_class } from "./internal/popup";
import { Status } from "./internal/status";
import { use_popup } from "./internal/use-popup";
import { use_rows } from "./internal/use-rows";
import { use_source } from "./internal/use-source";
import type { FieldProps, Opt, Source } from "./types";

/**
 * `FieldProps["classes"]`, plus the one slot only a combobox can offer: the
 * control's own box.
 */
type Classes = NonNullable<FieldProps["classes"]> & {
  /**
   * the control's input box, REPLACING the default `field-input` chrome — never
   * appended to it. present → the caller draws the border, height, padding and
   * whatever room the adornment needs, which is what lets this control sit
   * inside a box its HOST already drew: the donation form's currency combobox
   * shares one `field-input-container` with the amount input beside it, and a
   * `field-input` here would be a box inside a box. absent → the control draws
   * the full field box itself.
   *
   * the same rule `internal/field-frame` runs on `label` — a slot's presence
   * hands ownership to the caller, whole. the two sets are never merged: they
   * collide on every property they share, and which one wins is sheet order,
   * not the order they were written in.
   */
  input?: string;
};

export interface Props<T> extends Omit<FieldProps, "classes">, Opt<T> {
  classes?: Classes;
  value: T | undefined;
  /** `undefined` when the value is cleared — the caller decides what empty is */
  on_change: (v: T | undefined) => void;
  options: Source<T>;
  /** rows rendered from the filtered list; default `RESULT_LIMIT` */
  limit?: number;
  /**
   * matcher over `item_text(v)`; default: contains, whatever
   * the case or accents.
   *
   * an `AsyncSource` does its own matching, so nothing here runs for one.
   */
  filter?: (text: string, q: string) => boolean;
  /** the trigger at the trailing edge: the drawer chevron, a spinner */
  adornment?: (open: boolean, state: "idle" | "loading" | "error") => ReactNode;
  /**
   * decoration at the leading edge — the selected country's flag. not a
   * trigger and hidden from assistive tech (the input's text already names
   * the value): a click passes through to the input, which opens the list.
   */
  lead?: ReactNode;
  /** offer an X that empties the field */
  clearable?: boolean;
  /** the popup tracks the control's width unless the host says otherwise */
  popup_width?: string;
  /** drawn on the selected row only */
  indicator?: ReactNode;
  /**
   * the typed text is a value in its own right: it is taken when its row is
   * picked, and when the popup closes on it.
   *
   * only coherent when the option type IS its own text: the row offered for a
   * query is the query, and nothing can widen a string into an arbitrary `T`.
   * so the prop is `never` for every other option type — reaching for it there
   * is a type error at the call site rather than a string smuggled into a
   * collection of objects. bracketed so a union option type has to be string
   * all the way through instead of distributing to `boolean`.
   */
  allow_custom?: [T] extends [string] ? boolean : never;
  on_reset?: () => void;
  ref?: Ref<HTMLInputElement>;
}

/**
 * single-select over UI SDK's combobox — text entry, filtering, one value.
 *
 * the input's text is deliberately NOT controlled: that is what keeps it in
 * step with an externally-changed value (RHF `reset()`), and puts the value's
 * label back when the popup closes on text that picked nothing.
 *
 * the chrome is the caller's the moment it says so — `classes.input` present
 * and this draws no field box, so the control can live inside one its host
 * already drew.
 */
export function Combo<T>({ ref, ...p }: Props<T>) {
  const opt = use_opt(p);
  const src = use_source(p.options);
  const [query, set_query] = useState("");
  // the open can fire in the same tick as the keystroke that caused it, before
  // `query` state has settled — the ref is what the open reads
  const query_ref = useRef("");
  const err_id = useId();

  const limit = p.limit ?? RESULT_LIMIT;
  const match = p.filter ?? contains;
  // the prop's conditional type is the guard; past it this is just a flag
  const allow_custom = p.allow_custom as boolean | undefined;

  const filtered = useMemo(() => {
    const base =
      query && !src.searched
        ? src.items.filter((v) => match(opt.text(v), query))
        : src.items;
    const rows = base.slice(0, limit);
    // the typed text rides along as a row, unless the list already offers it:
    // it can be picked, and seen to be a value, before the popup closes on it.
    if (!allow_custom || !query) return rows;
    if (rows.some((v) => opt.key(v) === query)) return rows;
    // sound because `allow_custom` is reachable only where `T` IS string
    return [query as T, ...rows].slice(0, limit);
  }, [src.items, src.searched, query, match, opt, limit, allow_custom]);

  const selected = useMemo(() => (p.value == null ? [] : [p.value]), [p.value]);

  const rows = use_rows({ items: filtered, selected, key: opt.key });
  const popup = use_popup<T, false>({
    rows,
    picked: p.value,
    query,
    // a searched source has nothing until it is asked
    on_open: () => src.on_open(query_ref.current),
  });

  // a query source still loading, or one that failed, has nothing to offer;
  // leaving the control open would present an empty list as if it were the
  // answer. a searched source is the opposite case — its loading IS the
  // keystroke, and taking the input away is the one thing it must not do.
  const disabled =
    p.disabled || (!src.searched && (src.loading || !!src.error));
  const has_clear = !!p.clearable && p.value != null;

  // the clear X and the adornment are separate lanes, so both being present is
  // a layout, not a collision — and the input reserves room for the lanes it
  // actually has instead of one lane's worth either way.
  const end_lanes = (p.adornment ? 1 : 0) + (has_clear ? 1 : 0);

  const input_cls =
    p.classes?.input ??
    `field-input w-full h-full ${p.lead ? "ps-10" : ""} ${
      end_lanes === 2 ? "pr-20" : end_lanes === 1 ? "pe-10" : ""
    }`;

  return (
    <FieldFrame
      label={p.label}
      required={p.required}
      error={p.error}
      error_id={err_id}
      disabled={disabled}
      classes={{ container: p.classes?.container, label: p.classes?.label }}
    >
      <Combobox<T>
        controller={popup.controller}
        disabled={disabled}
        value={p.value ?? null}
        onValueChange={(next, d) => {
          // emptying the box also asks for "no value". a pick is only ever
          // replaced by another pick or by the X: closing puts its label back
          const typed = d.reason !== "item-press" && d.reason !== "clear-press";
          if (typed && !allow_custom) return d.cancel();
          p.on_change(next ?? undefined);
        }}
        itemToValue={opt.key}
        itemToLabel={opt.text}
        allowCustomValue={allow_custom}
        // only typing narrows the list. every other reason means the text now
        // describes the value, not a search, and a searched source must not
        // spend a request on one: that would be a fetch per selection.
        onQueryChange={(next, d) => {
          const typed = d.reason === "input-change";
          query_ref.current = typed ? next : "";
          set_query(query_ref.current);
          if (typed) src.on_query(next);
          // the highlight would stay on a row that still matches, and Enter
          // would take a row the user went to before typing
          popup.controller.highlight(null);
        }}
        open={popup.open}
        onOpenChange={popup.on_open_change}
        // the rows are filtered here, or by the source
        filter={false}
        // the status line in the popup speaks for a list with no rows
        announcement={() =>
          query && filtered.length > 0
            ? `${filtered.length} ${filtered.length === 1 ? "result" : "results"}`
            : null
        }
      >
        <div onBlur={popup.on_blur}>
          <div
            ref={popup.set_control}
            className={`relative ${p.classes?.control ?? ""}`}
          >
            <ComboboxInput
              ref={ref}
              // see `form/fieldset-controls.test.tsx`: its own `disabled` lags
              // behind the fieldset's, and focus sent here would be lost
              render={(part) => <input {...part} disabled={disabled} />}
              placeholder={p.placeholder}
              // absent, not `false`, with no error of its own: a literal false
              // would shadow an enclosing field's invalid state
              aria-invalid={p.error ? true : undefined}
              aria-required={p.required || undefined}
              aria-describedby={p.error ? err_id : undefined}
              spellCheck={false}
              onKeyDown={popup.on_key_down}
              className={input_cls}
            />
            {p.lead && (
              <span
                aria-hidden
                className={`${ornament_start_cls} pointer-events-none`}
              >
                {p.lead}
              </span>
            )}
            {p.adornment && (
              <ComboboxTrigger
                aria-label="Toggle suggestions"
                className={
                  has_clear ? ornament_end_inboard_cls : ornament_end_cls
                }
              >
                {p.adornment(popup.open, src.state)}
              </ComboboxTrigger>
            )}
            {has_clear && (
              <ComboboxClear
                keepMounted
                aria-label="Clear value"
                onClick={() => {
                  p.on_reset?.();
                  // the press clears and focuses the input; reopen so the field
                  // isn't left focused over a closed empty list
                  queueMicrotask(() => void popup.controller.open());
                }}
                className={`group ${ornament_end_cls} text-gray-11`}
              >
                {/* the fill is the glyph's, not the lane's: a full-height
                    lane painted on hover would cover the field's edge. -m-1
                    keeps the glyph box 16px, so the lane still ends where
                    the inboard lane's end-10 begins */}
                <span className="flex -m-1 p-1 rounded group-hover:bg-gray-4 group-active:bg-gray-5">
                  <X className="icon-md" />
                </span>
              </ComboboxClear>
            )}
          </div>

          <ComboboxContent
            ref={popup.content_ref}
            anchor={popup.control}
            sideOffset={8}
            style={p.popup_vars}
            className={popup_class(p.popup_width, p.classes?.options)}
          >
            <Options
              items={rows}
              item_key={opt.key}
              item_text={opt.text}
              render={opt.render}
              indicator={p.indicator}
              classes={p.classes?.option}
            />
            <Status
              loading={src.loading}
              error={src.error}
              query={query}
              // what the query produced, apart from what the popup ends up
              // showing: a selection `use_rows` rehydrated is by definition a
              // row the query did NOT match, and counting it as one hides the
              // "not found" line behind it.
              count={filtered.length}
              shown={rows.length}
            />
          </ComboboxContent>
        </div>
      </Combobox>
    </FieldFrame>
  );
}
