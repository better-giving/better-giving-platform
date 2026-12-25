import {
  Combobox,
  ComboboxContent,
  ComboboxInput,
  ComboboxTrigger,
} from "@ui-sdk/react/combobox";
import { Check, Search, X } from "lucide-react";
import {
  type PropsWithChildren,
  type ReactNode,
  type Ref,
  useId,
  useMemo,
  useState,
} from "react";
import { ornament_row_cls } from "../form/ornament";
import { DrawerIcon } from "../icon";
import { contains } from "./internal/contains";
import { FieldFrame } from "./internal/field-frame";
import { use_opt } from "./internal/opt";
import { Options } from "./internal/options";
import { popup_class } from "./internal/popup";
import { Status } from "./internal/status";
import { use_popup } from "./internal/use-popup";
import { use_rows } from "./internal/use-rows";
import type { FieldProps, Opt, StaticSource } from "./types";

export interface Props<T> extends FieldProps, Opt<T> {
  values: readonly T[];
  on_change: (v: T[]) => void;
  options: StaticSource<T>;
  /** renders the Reset action beside select-all/deselect-all */
  on_reset?: () => void;
  ref?: Ref<HTMLInputElement>;
}

/**
 * multi-select over UI SDK's combobox. shares `internal/` with `Combo` but
 * not its interface: the value is a list, the control renders removable tags,
 * and the search box empties after every pick rather than showing the selection.
 */
export function MultiCombo<T>({ ref, ...p }: Props<T>) {
  const opt = use_opt(p);
  const [query, set_query] = useState("");
  const err_id = useId();

  const filtered = useMemo(
    () =>
      query ? p.options.filter((o) => contains(opt.text(o), query)) : p.options,
    [p.options, query, opt]
  );

  const rows = use_rows({ items: filtered, selected: p.values, key: opt.key });
  const picked_keys = new Set(p.values.map(opt.key));
  const popup = use_popup<T, true>({
    rows,
    picked: rows.find((v) => picked_keys.has(opt.key(v))),
    query,
  });
  const all_selected = p.values.length === p.options.length;

  return (
    <FieldFrame
      label={p.label}
      required={p.required}
      error={p.error}
      error_id={err_id}
      disabled={p.disabled}
      classes={{ container: p.classes?.container, label: p.classes?.label }}
    >
      <Combobox<T, true>
        multiple
        controller={popup.controller}
        disabled={p.disabled}
        value={[...p.values]}
        onValueChange={(next) => p.on_change(next)}
        itemToValue={opt.key}
        itemToLabel={opt.text}
        onQueryChange={(next) => {
          set_query(next);
          // the highlight would stay on a row that still matches, and Enter
          // would toggle a row the user went to before typing
          popup.controller.highlight(null);
        }}
        open={popup.open}
        onOpenChange={popup.on_open_change}
        // the rows are filtered here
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
            aria-invalid={!!p.error}
            aria-disabled={p.disabled}
            className={`${p.classes?.control ?? ""} selector-btn field-input min-h-(--field-size) relative flex-wrap gap-2 focus-within:outline-2 outline-ring aria-invalid:border-destructive p-1 pr-10`}
          >
            <div className="flex flex-wrap gap-2 h-full">
              {p.values.map((v) => (
                <Tag
                  key={opt.key(v)}
                  label={opt.render(v)}
                  name={opt.text(v)}
                  on_remove={() =>
                    p.on_change(
                      p.values.filter((x) => opt.key(x) !== opt.key(v))
                    )
                  }
                />
              ))}
              <div className="bg-surface inline-flex items-center gap-2 text-gray-11 pl-3 rounded">
                <Search className="icon-xl" />
                {/* the one focusable input in this control: it is both the
                    search box and what an external `ref` (RHF error focus)
                    lands on. */}
                <ComboboxInput
                  ref={ref}
                  // see `form/fieldset-controls.test.tsx`: its own `disabled`
                  // lags behind the fieldset's, and focus sent here would be
                  // lost
                  render={(part) => <input {...part} disabled={p.disabled} />}
                  placeholder={p.placeholder}
                  aria-invalid={p.error ? true : undefined}
                  aria-required={p.required || undefined}
                  aria-describedby={p.error ? err_id : undefined}
                  onKeyDown={popup.on_key_down}
                  className="appearance-none bg-transparent first:pl-3 focus:outline-hidden h-10"
                />
              </div>
            </div>
            {/* pinned to the first tag row, not centered: this control grows
                with the selected tags, so `top-1/2` would float the chevron
                mid-block. that rules out the full-height lane every other
                field ornament gets, so `ornament_row_cls` sizes a 24px-clearing
                box around the glyph and leaves it pinned. */}
            <ComboboxTrigger
              aria-label="Toggle suggestions"
              className={ornament_row_cls}
            >
              <DrawerIcon is_open={popup.open} className="icon-xl" />
            </ComboboxTrigger>
          </div>

          <ComboboxContent
            ref={popup.content_ref}
            anchor={popup.control}
            align="center"
            sideOffset={8}
            style={p.popup_vars}
            className={popup_class(undefined, p.classes?.options)}
          >
            {rows.length > 0 && (
              <div className="flex justify-between p-4">
                {all_selected ? (
                  <Action on_click={() => p.on_change([])}>Deselect all</Action>
                ) : (
                  <Action on_click={() => p.on_change([...p.options])}>
                    Select all
                  </Action>
                )}
                {p.on_reset && <Action on_click={p.on_reset}>Reset</Action>}
              </div>
            )}
            <Options
              items={rows}
              item_key={opt.key}
              item_text={opt.text}
              render={opt.render}
              indicator={<Check className="text-primary icon-md" />}
              classes={p.classes?.option}
            />
            <Status query={query} count={rows.length} />
          </ComboboxContent>
        </div>
      </Combobox>
    </FieldFrame>
  );
}

/** `label` is what the tag shows, `name` what its remove button announces —
 *  a rendered label may be a logo or a badge with no text in it. */
function Tag(p: { label: ReactNode; name: string; on_remove: () => void }) {
  return (
    <div className="flex items-center px-3 gap-2 h-10 bg-secondary border rounded font-semibold text-gray-12 capitalize">
      {/* `space-x-2`, not `flex gap-2`: a `render` that returns several nodes
          (a flag beside a name) needs them spaced, but this span is the one
          that truncates, and text-overflow needs its children to stay inline. */}
      <span className="max-w-[200px] truncate space-x-2">{p.label}</span>
      {/* the glyph reads quieter than the label it removes, but the box holds
          24px: the glyph is the affordance, the box is the target. */}
      <button
        type="button"
        aria-label={`Remove ${p.name}`}
        className="grid place-items-center shrink-0 size-6 rounded text-gray-11 hover:text-gray-12 focus-visible:outline-2 outline-ring"
        onClick={(e) => {
          e.preventDefault();
          p.on_remove();
        }}
      >
        <X className="icon-md" />
      </button>
    </div>
  );
}

function Action(p: PropsWithChildren<{ on_click: () => void }>) {
  return (
    <button
      type="button"
      className="text-primary hover:text-primary hover:underline"
      onClick={p.on_click}
    >
      {p.children}
    </button>
  );
}
