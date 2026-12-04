import { Check } from "lucide-react";
import {
  type ComponentProps,
  createContext,
  type ReactNode,
  useContext,
  useId,
} from "react";

type Group = { name: string; invalid: boolean };
const GroupContext = createContext<Group | null>(null);

type GroupProps = Omit<ComponentProps<"fieldset">, "className"> & {
  /** the question the group asks, drawn as its legend. */
  legend: ReactNode;
  /** the name every card in the group submits under. */
  name: string;
  /** the predicate under the group, lowercase: "required". */
  error?: string;
  /** appended last, on the fieldset. */
  classes?: string;
};

/** a fieldset of radio cards sharing one name, four across and two under
 *  640px: one tab stop for the group, and the arrow keys move and check. */
export function RadioCardGroup({
  legend,
  name,
  error,
  classes = "",
  children,
  "aria-describedby": described_by,
  ...props
}: GroupProps) {
  const error_id = useId();
  return (
    <fieldset
      {...props}
      aria-describedby={
        [described_by, error ? error_id : undefined]
          .filter(Boolean)
          .join(" ") || undefined
      }
      className={`m-0 min-inline-0 border-0 p-0 ${classes}`}
    >
      <legend className="label mbe-2 p-0">{legend}</legend>
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <GroupContext value={{ name, invalid: !!error }}>
          {children}
        </GroupContext>
      </div>
      {error && (
        <p id={error_id} className="mbs-1 text-xs text-destructive-subtle-fg">
          {error}
        </p>
      )}
    </fieldset>
  );
}

type Props = Omit<
  ComponentProps<"input">,
  "type" | "className" | "children" | "title"
> & {
  /** the card's name, and the input's accessible name. */
  title: string;
  /** the line under the title; it describes the input, and may hold a list. */
  description?: ReactNode;
  /** the 4:3 cover, an <img> or <svg>, filled edge to edge. alt="" on an
   *  image: the title already names the choice. */
  cover: ReactNode;
  /** appended last, on the card. */
  classes?: string;
};

/** full literal class strings, never composed: tailwind v4 is a jit over
 *  source text. the card is named `card` as a group so a card nested in
 *  another group's markup reads only its own input. */
const card_class = [
  "group/card relative flex min-inline-0 cursor-pointer motion-safe:active:scale-[0.98] flex-col overflow-clip rounded-card border border-gray-7 bg-card text-gray-12",
  "not-has-checked:not-has-disabled:not-has-aria-invalid:hover:border-gray-8",
  // a checked card keeps its checked edge in a refused group: the badge and
  // ring already say which one is chosen
  "not-has-checked:has-aria-invalid:border-destructive",
  // the 1px ring beside the 1px edge reads as 2px without moving the layout
  "has-checked:border-primary has-checked:ring-1 has-checked:ring-primary",
  "has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring",
  "has-disabled:cursor-not-allowed has-disabled:bg-gray-3 has-disabled:text-gray-11",
].join(" ");

/** a choice drawn as a card: a cover, a title and a description, the whole
 *  card the target. a native radio lies over it at full size and is named by
 *  the title, so a description holding block content stays outside the name. */
export function RadioCard({
  title,
  description,
  cover,
  classes = "",
  "aria-describedby": described_by,
  ...props
}: Props) {
  const group = useContext(GroupContext);
  const id = useId();
  const title_id = `${id}-title`;
  const desc_id = `${id}-desc`;
  return (
    <div className={`${card_class} ${classes}`}>
      <div className="block aspect-4/3 *:size-full *:object-cover group-has-disabled/card:opacity-50">
        {cover}
      </div>
      <span className="absolute inset-bs-2 end-2 hidden size-6 place-items-center-safe rounded-full bg-primary text-primary-fg group-has-checked/card:grid">
        <Check aria-hidden strokeWidth={3} className="icon-sm" />
      </span>
      <div className="flex flex-col gap-0.5 px-4 py-3 wrap-break-word">
        <span id={title_id} className="text-sm font-semibold">
          {title}
        </span>
        {description && (
          <div id={desc_id} className="text-xs text-gray-11">
            {description}
          </div>
        )}
      </div>
      <input
        name={group?.name}
        aria-invalid={group?.invalid || undefined}
        {...props}
        type="radio"
        aria-labelledby={title_id}
        aria-describedby={
          [description ? desc_id : undefined, described_by]
            .filter(Boolean)
            .join(" ") || undefined
        }
        className="absolute inset-0 m-0 size-full cursor-pointer appearance-none opacity-0 disabled:cursor-not-allowed"
      />
    </div>
  );
}
