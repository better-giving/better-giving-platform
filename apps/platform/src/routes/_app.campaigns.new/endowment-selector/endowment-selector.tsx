import { Image, popup_anim, popup_text } from "@better-giving/ui";
import {
  Combobox,
  ComboboxContent,
  ComboboxInput,
  ComboboxItem,
  ComboboxItemIndicator,
  ComboboxLabel,
  ComboboxList,
} from "@ui-sdk/react/combobox";
import { Check, Search, X } from "lucide-react";
import type React from "react";
import { useMemo, useRef, useState } from "react";
import type { EndowFundMembersOptionsPage } from "#/types/npo";
import type { EndowOption } from "../schema";

type OnChange = (opts: EndowOption[]) => void;
interface Props {
  values: EndowOption[];
  onChange: OnChange;
  classes?: string;
  disabled?: boolean;
  error?: string;
  ref?: React.Ref<HTMLInputElement>;
}

type SearchState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "error"; msg: string }
  | { status: "ok"; data: EndowOption[] };

const no_results: EndowOption[] = [];

export async function fetch_endows(
  query: string,
  signal: AbortSignal
): Promise<EndowOption[]> {
  const params = new URLSearchParams({
    query,
    page: "1",
    fund_opt_in: "true",
    fields: "id,name,logo,card_img",
  });
  const res = await fetch(`/api/npos?${params}`, { signal });
  if (!res.ok) throw res;
  const data: EndowFundMembersOptionsPage = await res.json();
  return data.items.map((o) => ({
    id: o.id,
    name: o.name,
    logo: o.logo || o.card_img || undefined,
  }));
}

export function EndowmentSelector(props: Props) {
  const [search, set_search] = useState<SearchState>({ status: "idle" });
  const [search_q, set_search_q] = useState("");
  const abort_ref = useRef<AbortController | null>(null);
  // state, not a ref: the popup is placed by the element
  const [control, set_control] = useState<HTMLDivElement | null>(null);

  const search_results = search.status === "ok" ? search.data : no_results;

  // what is picked stays among the rows, where it can be seen and taken off
  const items = useMemo(() => {
    const ids = new Set(search_results.map((r) => r.id));
    return [...search_results, ...props.values.filter((v) => !ids.has(v.id))];
  }, [search_results, props.values]);

  function fire_search(q: string) {
    const controller = new AbortController();
    abort_ref.current?.abort();
    abort_ref.current = controller;
    set_search({ status: "loading" });

    fetch_endows(q, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        set_search({ status: "ok", data });
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        set_search({ status: "error", msg: "Failed to load endowments" });
      });
  }

  function get_status() {
    if (search.status === "loading") return "Searching…";
    if (search.status === "error") return search.msg;
    if (search_q.trim() && search_results.length === 0) {
      return `${search_q.trim()} not found`;
    }
    return null;
  }

  const status = get_status();

  return (
    <div className={props.classes ?? "relative"}>
      <Combobox<EndowOption, true>
        multiple
        disabled={props.disabled}
        value={props.values}
        onValueChange={(next) => props.onChange(next)}
        itemToValue={(i) => i.id.toString()}
        itemToLabel={(i) => i.name}
        onOpenChange={(open) => {
          if (open && search_results.length === 0) fire_search("");
        }}
        onQueryChange={(next, d) => {
          // a pick or a close empties the box, which is not a search
          const typed = d.reason === "input-change";
          set_search_q(typed ? next : "");
          if (typed) fire_search(next);
        }}
        // the rows are filtered by the search
        filter={false}
        // the status line in the popup speaks for a list with no rows
        announcement={() =>
          search_q && search_results.length > 0
            ? `${search_results.length} ${search_results.length === 1 ? "result" : "results"}`
            : null
        }
      >
        <ComboboxLabel className="block text-sm font-medium mb-2 w-fit">
          I want to raise funds for …{" "}
          <span className="text-destructive-subtle-fg">*</span>
        </ComboboxLabel>
        <div
          ref={set_control}
          aria-invalid={!!props.error}
          aria-disabled={props.disabled}
          className="field-input text-sm flex flex-wrap items-center gap-2 min-h-12 focus-within:outline-2 outline-ring aria-invalid:border-destructive p-1"
        >
          {props.values.map((v) => (
            <div
              key={v.id}
              className="flex items-center px-3 gap-2 h-10 bg-gray-3 rounded font-semibold text-gray-11"
            >
              <Image src={v.logo} className="w-8" />
              <span className="max-w-50 truncate">{v.name}</span>
              <button
                type="button"
                aria-label={`Remove ${v.name}`}
                onClick={(e) => {
                  e.preventDefault();
                  props.onChange(props.values.filter((x) => x.id !== v.id));
                }}
              >
                <X className="icon-xl" />
              </button>
            </div>
          ))}

          <Search className="text-gray-11 ml-2 shrink-0 icon-xl" />
          <ComboboxInput
            className="appearance-none bg-transparent focus:outline-hidden h-10 min-w-30 flex-1"
            ref={props.ref}
          />
        </div>

        <ComboboxContent
          anchor={control}
          align="center"
          className={`${popup_anim} ${popup_text} z-floating w-(--anchor-width) bg-popover text-gray-12 text-sm max-h-[min(10rem,var(--available-height))] scrollbars overflow-y-auto rounded-card shadow-floating outline-none`}
        >
          {!status && (
            <ComboboxList className="outline-none">
              {items.map((item) => (
                <ComboboxItem<EndowOption>
                  key={item.id}
                  value={item}
                  label={item.name}
                  className="flex gap-x-2 p-2 items-center data-selected:text-primary data-highlighted:bg-secondary-hover hover:bg-secondary-hover select-none cursor-default"
                >
                  <ComboboxItemIndicator className="w-5">
                    <Check className="icon-md" />
                  </ComboboxItemIndicator>
                  <Image src={item.logo} className="w-8" />
                  <span>{item.name}</span>
                </ComboboxItem>
              ))}
            </ComboboxList>
          )}
          {/* drawn while empty too: a screen reader hears a change inside it,
              not its arrival */}
          <div role="status">
            {status && <p className="p-2 text-sm text-gray-11">{status}</p>}
          </div>
        </ComboboxContent>
      </Combobox>
      <p className="field-err mt-1 empty:hidden">{props.error}</p>
      <p className="text-sm text-gray-11 mt-1">
        You may include more than one nonprofit in a joint campaign, if those
        nonprofits have opted in to fundraising functionality. Raised funds will
        be split equally between the nonprofits.
      </p>
    </div>
  );
}
