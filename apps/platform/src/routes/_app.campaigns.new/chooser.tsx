import { Avatar, Button, ContentLoader, EmptyState } from "@better-giving/ui";
import { ChevronRight, Search } from "lucide-react";
import { type KeyboardEvent, useEffect, useEffectEvent, useRef } from "react";
import {
  href,
  Link,
  useLocation,
  useNavigation,
  useSearchParams,
} from "react-router";
import { use_debounce } from "#/hooks/use-debounce";
import { use_table } from "#/hooks/use-table";
import type {
  ISupporterNpo,
  ISupporterNpoChoices,
} from "$/pg/queries/supporter-campaign";
import { edit_href, UNSAVED } from "./schema";

interface IChooser extends ISupporterNpoChoices {
  /** the draft whose nonprofit is changed, `UNSAVED` for one with no name */
  draft: string | null;
}

const start = href("/campaigns/new");

/** where the form for this nonprofit is */
const form_href = (npo_id: number, draft: string | null) =>
  `${draft && draft !== UNSAVED ? edit_href(draft) : start}?npo=${npo_id}`;

export function Chooser({ own, draft, ...others }: IChooser) {
  const [params, set_params] = useSearchParams();
  // text typed before the nonprofit was changed, on its way back to the form
  const { pathname, state } = useLocation();
  const { location: next } = useNavigation();
  const searching =
    next?.pathname === pathname && !new URLSearchParams(next.search).has("npo");
  const query = params.get("query")?.trim() ?? "";

  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);

  const search = (term: string) =>
    set_params(
      (prev) => {
        const to = new URLSearchParams(prev);
        to.delete("page");
        if (term.trim()) to.set("query", term.trim());
        else to.delete("query");
        return to;
      },
      { replace: true, preventScrollReset: true, state }
    );
  const search_soon = use_debounce(search, 300);

  // text typed before the page could hear it
  const search_typed = useEffectEvent(() => {
    const typed = input.current?.value.trim() ?? "";
    if (typed !== query) search(typed);
  });
  useEffect(() => search_typed(), []);

  const clear = () => {
    search_soon.cancel();
    if (input.current) input.current.value = "";
    input.current?.focus();
    search("");
  };

  const on_key = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      return clear();
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const rows = [...(list.current?.querySelectorAll("a") ?? [])];
    const at = rows.findIndex((row) => row === e.currentTarget);
    const to = at + (e.key === "ArrowDown" ? 1 : -1);
    if (to < -1) return;
    e.preventDefault();
    (to === -1 ? input.current : rows[to])?.focus();
  };

  const { node: other_rows } = use_table<ISupporterNpo, ISupporterNpoChoices>({
    page1: others,
    filter_key: params.toString(),
    unwrap: ({ items, page, pages }) => ({ items, page, pages }),
    gen_loader: (load, page) => () => {
      const more = new URLSearchParams(params);
      more.set("page", page);
      load(`${start}?${more}`);
    },
    table: ({ items, load_next, loading }) => (
      <>
        <Rows
          npos={items}
          to={(npo) => form_href(npo.id, draft)}
          state={state}
          onKeyDown={on_key}
        />
        {load_next && (
          <Button
            variant="secondary"
            full_width
            classes="mt-4"
            is_loading={loading}
            onClick={load_next}
          >
            Load more
          </Button>
        )}
      </>
    ),
  });

  const count = own.length + others.total;
  const has_own = own.length > 0;

  return (
    <main className="page py-6 md:py-12">
      <div className="mx-auto max-w-2xl">
        <h1 className="text-2xl font-bold md:text-3xl">Choose a nonprofit</h1>
        <div className="relative mt-4 md:mt-6">
          <Search
            aria-hidden
            className="ml-2 absolute top-1/2 -translate-y-1/2 left-2 icon-xl"
          />
          <input
            ref={input}
            type="search"
            // oxlint-disable-next-line jsx-a11y/no-autofocus -- the search is all the page is for
            autoFocus
            autoComplete="off"
            aria-label="Search nonprofits"
            placeholder="Search nonprofits"
            defaultValue={query}
            onChange={(e) => search_soon(e.target.value)}
            onKeyDown={on_key}
            className="field-input rounded h-full pl-12"
          />
        </div>
        <p role="status" className="sr-only">
          {searching
            ? ""
            : `${count} ${count === 1 ? "nonprofit" : "nonprofits"}`}
        </p>
        <div
          ref={list}
          className="mt-6 grid gap-6 md:mt-8 md:gap-8"
          aria-busy={searching}
        >
          {has_own && (
            <section>
              <h2 className="mb-3 text-lg font-bold">Your nonprofits</h2>
              {searching ? (
                <Loading rows={own.length} />
              ) : (
                <Rows
                  npos={own}
                  to={(npo) =>
                    href("/admin/:id/campaigns/new", { id: String(npo.id) })
                  }
                  onKeyDown={on_key}
                />
              )}
            </section>
          )}
          {(others.total > 0 || (searching && !has_own)) && (
            <section>
              {has_own && (
                <div className="mb-3">
                  <h2 className="text-lg font-bold">Other nonprofits</h2>
                  <p className="text-sm text-gray-11">
                    They approve your page before it goes live.
                  </p>
                </div>
              )}
              {searching ? (
                <Loading rows={others.items.length || 5} />
              ) : (
                other_rows
              )}
            </section>
          )}
          {count === 0 && !searching && query && (
            <EmptyState
              classes="text-balance"
              heading={`No nonprofit matches “${query}”`}
              action={
                <Button variant="secondary" onClick={clear}>
                  Clear search
                </Button>
              }
            >
              Check the spelling. Some nonprofits don't take supporter
              campaigns.
            </EmptyState>
          )}
        </div>
      </div>
    </main>
  );
}

const LIST =
  "overflow-hidden rounded-card border border-hairline bg-card divide-y divide-hairline";

interface IRows {
  npos: Pick<ISupporterNpo, "id" | "name" | "logo" | "city" | "state">[];
  to: (npo: { id: number }) => string;
  state?: unknown;
  onKeyDown: (e: KeyboardEvent<HTMLElement>) => void;
}
function Rows({ npos, to, state, onKeyDown }: IRows) {
  return (
    <ul className={LIST}>
      {npos.map((npo) => {
        const place = [npo.city, npo.state].filter(Boolean).join(", ");
        return (
          <li key={npo.id}>
            <Link
              to={to(npo)}
              state={state}
              onKeyDown={onKeyDown}
              className="flex items-center gap-4 p-4 md:px-5 hover:bg-secondary-hover focus-visible:outline-2 focus-visible:outline-ring focus-visible:-outline-offset-2"
            >
              <Avatar
                size="lg"
                logo={!!npo.logo}
                src={npo.logo ?? undefined}
                name={npo.name}
                decorative
              />
              <span className="min-w-0 flex-1">
                <span className="block font-semibold break-words">
                  {npo.name}
                </span>
                {place && (
                  <span className="block text-sm text-gray-11">{place}</span>
                )}
              </span>
              <ChevronRight
                aria-hidden
                className="icon-lg shrink-0 text-gray-11"
              />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function Loading({ rows }: { rows: number }) {
  return (
    <div aria-hidden className={LIST}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-4 p-4 md:px-5">
          <ContentLoader className="size-10 shrink-0" />
          <div className="grid flex-1 gap-2">
            <ContentLoader className="h-4 w-1/2" />
            <ContentLoader className="h-3 w-1/4" />
          </div>
        </div>
      ))}
    </div>
  );
}
