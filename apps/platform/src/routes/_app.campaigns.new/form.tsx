import { Field as BaseField } from "@ark-ui/react/field";
import {
  Avatar,
  Button,
  DateField,
  Field,
  Form,
  Honeypot,
  Increments,
  show_toast,
} from "@better-giving/ui";
import {
  type FormEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useController, useFieldArray, useForm } from "react-hook-form";
import {
  createPath,
  useBeforeUnload,
  useBlocker,
  useFetcher,
  useLocation,
  useNavigate,
  useNavigation,
} from "react-router";
import { GoalSelector } from "#/components/goal-selector";
import { ImgEditor, type ImgSpec } from "#/components/img-editor";
import { MoneyField } from "#/components/money-field";
import { RichText } from "#/components/rich-text";
import { use_hydrated } from "#/hooks/use-hydrated";
import { FormNotice } from "#/pages/@sections/form-notice";
import { Videos } from "#/pages/funds/common/videos";
import { SLUG_LOCK_NOTE } from "#/routes/admin.$id.campaigns/copy";
import {
  campaign_link_base,
  link_from_name,
} from "#/routes/admin.$id.campaigns/link";
import { LinkField } from "#/routes/admin.$id.campaigns/link-field";
import { STORY_MAX_CHARS } from "@/campaign";
import type { ISupporterPage } from "@/campaign/supporter";
import { GENERIC_ERROR_MESSAGE } from "@/constants/common";
import { report_error } from "@/errors/report";
import { increment_label_max_chars, MAX_NUM_INCREMENTS } from "@/schemas";
import type { ISupporterNpo } from "$/pg/queries/supporter-campaign";
import {
  BLANK,
  change_npo_href,
  check_page,
  edit_href,
  type FV,
  type IRefusal,
  type TFieldErrors,
  type TIntent,
  to_form,
  to_page,
  UNSAVED,
} from "./schema";

/** what a navigation brings to the form: text typed before the nonprofit was
 * changed, or the answer to the send that created the draft */
export interface ICarried extends Partial<IRefusal> {
  values?: FV;
}

export interface ISupporterForm {
  npo: ISupporterNpo;
  origin: string;
  /** the stored campaign, once there is one */
  stored?: {
    id: string;
    page: ISupporterPage;
    live: boolean;
    /** `npo` is newly picked, not the stored one */
    moved: boolean;
  };
}

const photo_spec: ImgSpec = {
  types: ["image/png", "image/jpeg", "image/webp", "image/svg+xml"],
  max_size: 4e6,
};

/** a request that fails outright leaves the person on the form. redirects and
 * refused requests stay the router's to handle */
export async function keep_form<T>(send: () => Promise<T>) {
  try {
    return await send();
  } catch (err) {
    const status = (err as { status?: unknown } | null)?.status;
    if (typeof status === "number" && status < 500) throw err;
    report_error(err);
    return { errors: {}, failed: true } satisfies IRefusal;
  }
}

export function SupporterForm(props: ISupporterForm) {
  const { state } = useLocation();
  // a save replaces the history entry and its state; the form keeps its own
  const [arrived_with] = useState<ICarried | null>(state);
  // the server renders the stored page: it can't see the browser's history
  const carried = use_hydrated() ? arrived_with : null;
  return (
    <CampaignForm
      key={carried ? "carried" : "stored"}
      {...props}
      carried={carried ?? undefined}
    />
  );
}

/** the page in the form as it would be stored, to tell two versions apart */
function as_stored(values: FV): string {
  const input = to_page(values, false);
  const read = check_page(input, false);
  return JSON.stringify(read && "page" in read ? read.page : input);
}

/** a photo is its url: what the uploader says of a file is no photo yet */
const settled = (values: FV): FV => ({
  ...values,
  banner: values.banner.startsWith("http") ? values.banner : "",
});

/** an edit of `name` answers the message shown at `path` */
const answers = (name: string, path: string) =>
  path === name ||
  path.startsWith(`${name}.`) ||
  name.startsWith(`${path}.`) ||
  (name === "goal.type" && path === "goal.value");

/** what a field is filled in with; a button only where it has nothing else, as
 * the story's toolbar has buttons of its own */
const CONTROLS = [
  '[contenteditable="true"], [role="spinbutton"], input:not([type="file"]), textarea',
  '[role="button"], button',
];
function control_in(field: HTMLElement): HTMLElement | null {
  for (const control of CONTROLS) {
    const found = field.matches(control)
      ? field
      : field.querySelector<HTMLElement>(control);
    if (found) return found;
  }
  return null;
}

/** moves to the first field with a message. the story's editor loads on its own
 * time, so the move waits for it while the person has not gone elsewhere */
function focus_first_error(form: HTMLElement): (() => void) | undefined {
  const marked = form.querySelectorAll<HTMLElement>(
    '[aria-invalid="true"], [data-invalid]'
  );
  const field = [...marked].find((x) => !x.closest("[data-accepted]"));
  if (!field) return;
  const move = () => {
    const control = control_in(field);
    if (!control) return false;
    control.focus({ preventScroll: true });
    field.scrollIntoView({ block: "center" });
    return true;
  };
  if (move()) return;
  const wait = new MutationObserver(() => {
    if (form.contains(document.activeElement) || move()) wait.disconnect();
  });
  wait.observe(field, { childList: true, subtree: true, attributes: true });
  return () => wait.disconnect();
}

function CampaignForm({
  npo,
  origin,
  stored,
  carried,
}: ISupporterForm & { carried?: ICarried }) {
  const live = !!stored?.live;
  const here = useLocation();
  const navigate = useNavigate();
  const navigation = useNavigation();
  const fetcher = useFetcher<IRefusal>();
  const form_ref = useRef<HTMLFormElement>(null);
  const notice_ref = useRef<HTMLDivElement>(null);
  const [intent, set_intent] = useState<TIntent>("save");
  const [errors, set_errors] = useState<TFieldErrors>(carried?.errors ?? {});
  /** the latest answer to move focus to */
  const [refusal, set_refusal] = useState<Partial<IRefusal> | undefined>(
    carried
  );
  /** fields edited while a request is out: its answer is about older text */
  const edited = useRef<string[]>([]);
  /** the form itself is moving the person on, with what they typed */
  const leaving = useRef(false);

  const saved = stored ? to_form(stored.page) : BLANK;
  const form = useForm<FV>({ defaultValues: carried?.values ?? saved });
  const { control, register, watch, getValues, setValue, subscribe } = form;
  const values = watch();
  const { field: story } = useController({ control, name: "story" });
  const { field: banner } = useController({ control, name: "banner" });
  const { field: goal_type } = useController({ control, name: "goal.type" });
  const { field: ends_at } = useController({ control, name: "ends_at" });
  const videos = useFieldArray({ control, name: "videos" });
  const increments = useFieldArray({ control, name: "increments" });

  const uploading = banner.value === "loading";
  const pending = fetcher.state !== "idle";
  // a first draft is on its way to its own address: a second press here would
  // create another
  const busy =
    pending || navigation.state !== "idle" || !!fetcher.data?.draft_id;
  const held = busy || uploading;
  const dirty = !!stored?.moved || as_stored(values) !== as_stored(saved);
  const closed = !live && (!npo.open || !!refusal?.closed);

  const refuse = useCallback((answer: Partial<IRefusal>) => {
    set_errors(answer.errors ?? {});
    set_refusal(answer);
  }, []);

  useEffect(
    () =>
      subscribe({
        formState: { values: true },
        callback: ({ name }) => {
          if (!name) return;
          edited.current.push(name);
          set_errors((all) => {
            const left = Object.entries(all).filter(
              ([path]) => !answers(name, path)
            );
            return left.length === Object.keys(all).length
              ? all
              : Object.fromEntries(left);
          });
        },
      }),
    [subscribe]
  );

  const answer = fetcher.data;
  useEffect(() => {
    if (!answer) return;
    if (answer.failed) {
      show_toast({ type: "error", message: GENERIC_ERROR_MESSAGE });
    }
    const errors = Object.fromEntries(
      Object.entries(answer.errors).filter(
        ([path]) => !edited.current.some((name) => answers(name, path))
      )
    );
    if (answer.draft_id) {
      leaving.current = true;
      const carry: ICarried = {
        values: settled(getValues()),
        errors,
        closed: answer.closed,
        limited: answer.limited,
      };
      navigate(edit_href(answer.draft_id), { replace: true, state: carry });
      return;
    }
    if (!answer.failed) refuse({ ...answer, errors });
  }, [answer, getValues, navigate, refuse]);

  useEffect(() => {
    if (refusal?.closed || refusal?.limited) {
      return notice_ref.current?.focus();
    }
    if (refusal && form_ref.current) return focus_first_error(form_ref.current);
  }, [refusal]);

  useBeforeUnload((e) => {
    if (dirty && !leaving.current) e.preventDefault();
  });
  // a link inside the app unloads nothing, so the browser would not ask: it is
  // followed as a page load instead
  const blocker = useBlocker(
    ({ currentLocation: from, nextLocation: to }) =>
      dirty &&
      !leaving.current &&
      from.pathname + from.search !== to.pathname + to.search
  );
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    const to = createPath(blocker.location);
    blocker.reset();
    window.location.assign(to);
  }, [blocker]);

  const post = (next: TIntent, page: FV) => {
    const middle_name = new FormData(form_ref.current ?? undefined).get(
      "middle_name"
    );
    edited.current = [];
    set_refusal(undefined);
    set_intent(next);
    fetcher.submit(
      JSON.stringify({
        intent: next,
        page: to_page(page, next === "send"),
        middle_name,
      }),
      {
        method: "POST",
        encType: "application/json",
        // a saved draft stays on this page, and the person where they were in it
        preventScrollReset: next === "save" && !!stored,
      }
    );
  };

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (held) return;
    const button = (e.nativeEvent as SubmitEvent).submitter;
    const send = (button as HTMLButtonElement | null)?.value === "send";
    if (!send) {
      const filled = getValues("increments").filter((x) => x.value || x.label);
      if (filled.length < increments.fields.length) increments.replace(filled);
    }
    const fv = getValues();
    const read = check_page(to_page(settled(fv), send), send);
    const found = read && "errors" in read ? read.errors : {};
    if (Object.keys(found).length > 0) return refuse({ errors: found });
    set_errors({});
    post(send ? "send" : "save", fv);
  };

  const change_npo = async () => {
    if (held) return;
    const fv = settled(getValues());
    const read = check_page(to_page(fv, false), false);
    if (read && "page" in read) return post("move", fv);
    leaving.current = true;
    const carry: ICarried = { values: fv };
    // Back from the chooser opens this entry again, so it keeps the text too
    await navigate(here, {
      replace: true,
      state: carry,
      preventScrollReset: true,
      defaultShouldRevalidate: false,
    });
    navigate(change_npo_href(stored?.id ?? UNSAVED), { state: carry });
  };

  const place = [npo.city, npo.state].filter(Boolean).join(", ");
  const photo = banner.value.startsWith("http") ? banner.value : "";

  return (
    <Form
      ref={form_ref}
      busy={pending}
      noValidate
      onSubmit={submit}
      className="card grid w-full min-w-0 grid-cols-[minmax(0,1fr)] gap-6"
    >
      <Honeypot />
      <div className="flex items-center gap-3 border-b border-hairline pb-6">
        <Avatar
          size="lg"
          logo={!!npo.logo}
          src={npo.logo ?? undefined}
          name={npo.name}
          decorative
        />
        <div className="grid min-w-0 flex-1 items-center gap-x-4 gap-y-1 sm:grid-cols-[minmax(0,1fr)_auto]">
          <div className="min-w-0">
            <p className="font-semibold break-words">{npo.name}</p>
            {place && <p className="text-sm text-gray-11">{place}</p>}
          </div>
          {!live && (
            <button
              type="button"
              className="link justify-self-start text-sm font-semibold aria-disabled:text-gray-11 aria-disabled:cursor-not-allowed"
              aria-disabled={held || undefined}
              onClick={change_npo}
            >
              Change nonprofit
            </button>
          )}
        </div>
      </div>
      <Field
        {...register("name", {
          onChange: (e) => {
            const link = getValues("slug");
            if (live || (link && link !== link_from_name(values.name))) return;
            setValue("slug", link_from_name(e.target.value));
          },
        })}
        label="Name"
        required
        error={errors.name}
      />
      <div>
        <LinkField
          reg={register("slug")}
          value={values.slug}
          base={campaign_link_base(origin, npo.slug || String(npo.id))}
          locked={live}
          error={errors.slug}
        />
        {live && <p className="text-sm text-gray-11">{SLUG_LOCK_NOTE}</p>}
      </div>
      <div>
        <p className="label mb-1" data-required>
          Story
        </p>
        <RichText
          ref={story.ref}
          label="Story"
          counter="below"
          content={story.value}
          onChange={story.onChange}
          placeHolder="The story of this campaign"
          charLimit={STORY_MAX_CHARS}
          classes={{
            container: "min-w-0",
            field:
              "rich-text-toolbar text-sm grid min-w-0 grid-rows-[auto_1fr] p-3 min-h-60 [&_[contenteditable]>*+*]:mt-3",
          }}
          error={errors.story}
        />
      </div>
      <div data-invalid={errors.videos ? "" : undefined}>
        <Videos {...(videos as any)} no_hint />
        <p className="field-err text-destructive-subtle-fg mt-1 empty:hidden">
          {errors.videos}
        </p>
      </div>
      {/* the box marks itself invalid over a file it refused, which never
          reached the form. `data-accepted` keeps the move to the first error
          off this field unless the form itself has a message for it */}
      <div className="min-w-0" data-accepted={errors.banner ? undefined : ""}>
        <ImgEditor
          ref={banner.ref}
          label="Photo"
          hint={
            photo || uploading
              ? undefined
              : "Leave this empty to use the nonprofit image."
          }
          add="Add photo"
          spec={photo_spec}
          value={banner.value}
          saved={saved.banner}
          clearable
          on_change={banner.onChange}
          // a first save, a send or a move can leave this page, and an upload
          // can't follow it. saving a stored draft stays here
          disabled={busy && !(stored && intent === "save")}
          error={errors.banner}
          classes="max-w-104"
        />
      </div>
      <div>
        <GoalSelector value={goal_type.value} onChange={goal_type.onChange} />
        {goal_type.value === "fixed" && (
          <MoneyField
            control={control}
            name="goal.value"
            label="Amount to raise"
            classes="mt-3 sm:max-w-64"
            placeholder="$"
            required
            error={errors["goal.value"]}
          />
        )}
      </div>
      <DateField
        value={ends_at.value}
        onChange={ends_at.onChange}
        name="ends_at"
        label="End date"
        classes="sm:max-w-64"
        error={errors.ends_at}
        minToday
      />
      <Increments
        fields={increments.fields}
        onAdd={(value) => {
          if (increments.fields.length >= MAX_NUM_INCREMENTS) return;
          increments.append({ value, label: "" });
        }}
        onRemove={(idx) => increments.remove(idx)}
        field={(idx) => (
          <>
            <MoneyField
              control={control}
              name={`increments.${idx}.value`}
              label={`Suggested amount ${idx + 1}`}
              placeholder="$"
              classes={{
                // a cell of the Increments subgrid: the "Amount" column header
                // is the visible label
                container:
                  "grid w-24 grid-rows-subgrid row-span-2 *:contents sm:w-28",
                label: "sr-only",
                input: "h-full font-medium",
              }}
              error={errors[`increments.${idx}.value`]}
            />
            <BaseField.Root className="grid grid-rows-subgrid row-span-2">
              <textarea
                {...register(`increments.${idx}.label`)}
                aria-label={`Description of suggested amount ${idx + 1}`}
                maxLength={increment_label_max_chars}
                rows={1}
                className="field-sizing-content w-full resize-none outline-ring rounded text-sm font-medium bg-surface px-4 py-3 border border-input hover:border-input-hover"
              />
            </BaseField.Root>
          </>
        )}
      />
      <div className="grid gap-4 border-t border-hairline pt-6">
        {(closed || refusal?.limited) && (
          <FormNotice ref={notice_ref}>
            <p>
              {closed
                ? `${npo.name} no longer takes new supporter campaigns. Your draft is saved.`
                : "You can send 10 requests a day. Try again tomorrow."}
            </p>
          </FormNotice>
        )}
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="min-w-0 text-sm text-gray-11 text-pretty">
            {live
              ? `Donors see the live page until ${npo.name} approves your changes.`
              : `Your page stays hidden until ${npo.name} approves it. They'll see your name and email.`}
          </p>
          <div className="flex shrink-0 flex-col-reverse gap-3 sm:flex-row">
            {!live && (
              <Button
                type="submit"
                variant="secondary"
                value="save"
                aria-disabled={held || undefined}
                is_loading={pending && intent === "save"}
              >
                Save
              </Button>
            )}
            <Button
              type="submit"
              variant="primary"
              value="send"
              disabled={live && !dirty}
              aria-disabled={held || undefined}
              is_loading={pending && intent === "send"}
            >
              {live ? "Send changes for approval" : "Send for approval"}
            </Button>
          </div>
        </div>
      </div>
    </Form>
  );
}
