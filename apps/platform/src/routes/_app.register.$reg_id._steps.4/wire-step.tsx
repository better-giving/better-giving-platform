import {
  Actions,
  Button,
  ExtLink,
  Field,
  FileDropzone,
  LoadingStatus,
  Select,
  TextButton,
  use_ask_prompt,
} from "@better-giving/ui";
import { valibotResolver } from "@hookform/resolvers/valibot";
import { Info, SquareArrowOutUpRight } from "lucide-react";
import {
  type KeyboardEvent,
  type Ref,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { useController, useForm, useWatch } from "react-hook-form";
import { useFetcher } from "react-router";
import { bank_statement_spec } from "#/components/bank-details/recipient-details/spec";
import { is_stored, type UploadValue } from "#/components/upload/types";
import { use_upload } from "#/components/upload/use-upload";
import { submit_error_prompt } from "#/helpers/error-prompt";
import { use_hydrated } from "#/hooks/use-hydrated";
import { FormNotice } from "#/pages/@sections/form-notice";
import { country_names } from "@/constants/countries";
import { doc_href } from "@/docs";
import {
  bank_code_label,
  currency_name,
  type IRegWire,
  type IWireDetails,
  name_differs,
  wire_changes,
  wire_currencies,
  wire_details,
  wire_keys,
} from "@/reg/wire";
import type { TWireBody } from "./wire-action";

export interface IWireStep {
  /** the statement on file, if any */
  wire: IRegWire | null;
  /** the name the account should be in, once the organization has one */
  legal_name: string | undefined;
  /** a fiscally sponsored project: its account can be in a person's name */
  project: boolean;
}

interface IProps extends IWireStep {
  back_to: string;
}

const STATEMENT = "Bank statement";

const statement_hint = (project: boolean, legal_name: string | undefined) => {
  const name = !project
    ? "your nonprofit's name"
    : legal_name
      ? `the name ${legal_name}`
      : "the project's own legal name";
  return `Should be in ${name} and show the account number and bank details.`;
};

/** what the applicant typed over a statement and hasn't confirmed, by the
 * statement's url: leaving the step and coming back finds it. the server never
 * writes it */
const drafts = new Map<string, IWireDetails>();

const post = (body: TWireBody) =>
  [body as never, { method: "POST", encType: "application/json" }] as const;

/** the banking step of an application staff set to manual wire: one statement,
 * read by ai into a form the applicant confirms */
export function WireStep({ wire, legal_name, project, back_to }: IProps) {
  const heading_id = useId();
  const reading = useFetcher();
  const [value, set_value] = useState<UploadValue>(wire?.statement_url ?? "");
  const ask_prompt = use_ask_prompt();

  // what the row holds changed under the page: another tab, or a post the row
  // didn't take. a statement on its way or being read is newer than the row's
  const [row_url, set_row_url] = useState(wire?.statement_url);
  if (
    row_url !== wire?.statement_url &&
    reading.state === "idle" &&
    value !== "loading"
  ) {
    set_row_url(wire?.statement_url);
    set_value(wire?.statement_url ?? "");
  }
  // an upload reports back to the render it was sent from, whose row can be old
  const row_now = useRef(wire?.statement_url);
  row_now.current = wire?.statement_url;
  /** what a cancelled or failed upload gives back */
  const held = useRef<UploadValue>("");

  const upload = use_upload({
    kind: "document",
    required: true,
    value,
    on_change: (next) => {
      if (next === "loading") held.current = value;
      set_value(next);
      // one given back is on the row or being read already, or another tab
      // replaced it: reading it again would undo that
      if (!is_stored(next) || next === held.current) return;
      set_row_url(row_now.current);
      reading.submit(...post({ intent: "read", statement: next }));
    },
  });

  // a refused statement leaves the step with the one it had
  const refused = reading.state === "idle" && reading.data?.message;
  useEffect(() => {
    if (!refused) return;
    set_value(wire?.statement_url ?? "");
    ask_prompt(
      submit_error_prompt(reading.data, { context: "adding your statement" }),
      { key: "reg-wire-read-error" }
    );
  }, [refused, reading.data, wire?.statement_url, ask_prompt]);

  // the reading ends with the request that ran it: a page closed on it left the
  // statement unread
  const { submit, state } = reading;
  const unread =
    !!wire && !wire.read_at && value === wire.statement_url && !refused;
  useEffect(() => {
    if (!unread || state !== "idle") return;
    submit(...post({ intent: "read", statement: wire.statement_url }));
  }, [unread, state, submit, wire?.statement_url]);

  const done = !!wire?.read_at && value === wire.statement_url;
  const is_reading = !!upload.stored && !done;
  // the form that takes the box's place takes its focus
  const [from_box, set_from_box] = useState(false);
  if (!done && !from_box) set_from_box(true);

  const hydrated = use_hydrated();
  const href =
    hydrated && upload.stored
      ? (doc_href(upload.stored, window.location.origin) as `https://${string}`)
      : undefined;

  return (
    <section
      aria-labelledby={heading_id}
      className="grid grid-cols-1 content-start gap-6"
    >
      <h2 id={heading_id} className="text-xl text-balance">
        Tell us where to send your grants
      </h2>
      {done ? (
        <WireForm
          key={wire.statement_url}
          wire={wire}
          legal_name={legal_name}
          project={project}
          back_to={back_to}
          file={{ name: upload.name, href }}
          file_error={upload.dropzone.error}
          on_replace={(file) => void upload.send(file)}
          takes_focus={from_box}
        />
      ) : (
        <>
          <div>
            <FileDropzone
              {...upload.dropzone}
              label={STATEMENT}
              hint={statement_hint(project, legal_name)}
              required
              facts
              accept={bank_statement_spec.types}
              max_size={bank_statement_spec.max_size}
              file={upload.stored ? { name: upload.name, href } : null}
              classes="max-sm:[&_[data-part='dropzone']>svg]:size-3.5"
              on_select={(file) => void upload.send(file)}
              on_remove={() => {
                set_value("");
                reading.submit(...post({ intent: "remove" }));
              }}
            />
            <div role="status" className="text-sm text-gray-11">
              {is_reading && (
                <LoadingStatus classes="mt-3">
                  Reading your statement with AI…
                </LoadingStatus>
              )}
            </div>
          </div>
          <Actions>
            <Button variant="secondary" to={back_to} classes="min-w-32">
              Back
            </Button>
          </Actions>
        </>
      )}
    </section>
  );
}

/** the picker takes what the box does */
const refusal = (file: File) => {
  const { types, max_size } = bank_statement_spec;
  if (!types.some((t) => t === file.type))
    return `${file.name} is not a PDF file.`;
  if (file.size > max_size)
    return `${file.name} is over the ${max_size / 1e6} MB limit.`;
};

interface IWireForm extends IProps {
  wire: IRegWire;
  file: { name: string; href: `https://${string}` | undefined };
  /** why the last replacement didn't reach storage */
  file_error?: string;
  on_replace: (file: File) => void;
  takes_focus: boolean;
}

/** as high as its text needs: the applicant checks the whole value against the
 * statement. a browser that can't size it to its text gives it two lines, and a
 * handle to drag it taller where it has one */
const GROWS = {
  input:
    "field-sizing-content supports-[field-sizing:content]:resize-none not-supports-[field-sizing:content]:min-h-16",
};
/** starts at two lines even when `field-sizing: content` is supported */
const GROWS_MULTILINE = {
  input:
    "min-h-16 field-sizing-content supports-[field-sizing:content]:resize-none",
};
/** a line break has no place in these, so Enter submits as it does elsewhere */
const enter_submits = (e: KeyboardEvent<HTMLTextAreaElement>) => {
  if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
  e.preventDefault();
  e.currentTarget.form?.requestSubmit();
};

function WireForm({
  wire,
  legal_name,
  project,
  back_to,
  file,
  file_error,
  on_replace,
  takes_focus,
}: IWireForm) {
  const { statement_url, read, confirmed } = wire;
  const saving = useFetcher();
  const is_saving = saving.state !== "idle";
  const failure = !is_saving ? saving.data?.message : undefined;

  const as_read = Object.fromEntries(
    wire_keys.map((k) => [k, read?.[k] ?? ""])
  ) as unknown as IWireDetails;
  const on_file = confirmed ?? as_read;
  const {
    register,
    control,
    handleSubmit,
    getValues,
    setValue,
    trigger,
    formState: { errors, isSubmitted },
  } = useForm<IWireDetails>({
    resolver: valibotResolver(wire_details),
    // else the bank code isn't judged until every other field is right
    criteriaMode: "all",
    defaultValues: drafts.get(statement_url) ?? on_file,
  });
  // a refused Confirm focuses the first error in the order fields register, and
  // `useController` registers ahead of the fields drawn above it
  for (const k of wire_keys) register(k);
  const now = useWatch({ control });
  const country = useController({ control, name: "bank_country" }).field;
  const currency = useController({ control, name: "currency" }).field;

  const sent = useRef(false);
  useEffect(() => {
    if (failure) sent.current = false;
  }, [failure]);
  const file_now = useRef(on_file);
  file_now.current = on_file;
  useEffect(
    () => () => {
      const typed = getValues();
      const is_draft =
        !sent.current &&
        wire_keys.some((k) => typed[k] !== file_now.current[k]);
      if (is_draft) drafts.set(statement_url, typed);
      else drafts.delete(statement_url);
    },
    [statement_url, getValues]
  );

  const changed = wire_changes(read, now);
  const differs = name_differs(wire, now.account_holder ?? "", legal_name);
  const mismatch = differs
    ? project
      ? `This doesn't match the name the account must be in, ${legal_name}.`
      : `This doesn't match your nonprofit's name, ${legal_name}.`
    : undefined;

  const [save_seq, set_save_seq] = useState(0);
  const title = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (takes_focus) title.current?.focus();
  }, [takes_focus]);
  const notice = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (failure) notice.current?.focus();
  }, [failure, save_seq]);

  const uid = useId();
  const unread_id = `${uid}unread`;
  const mismatch_id = `${uid}mismatch`;
  const unread_notice = !read && !confirmed;

  const submit = handleSubmit((details) => {
    sent.current = true;
    set_save_seq((n) => n + 1);
    saving.submit(
      ...post({ intent: "confirm", statement: statement_url, details })
    );
  });

  return (
    <form onSubmit={submit} noValidate className="grid grid-cols-1 gap-6">
      <div className="grid justify-items-start gap-2">
        <p
          ref={title}
          tabIndex={-1}
          aria-describedby={
            unread_notice ? unread_id : mismatch ? mismatch_id : undefined
          }
          className="-mb-1 rounded text-sm font-semibold outline-offset-2 focus-visible:outline-2 outline-ring"
        >
          {STATEMENT}
        </p>
        <div className="flex max-w-full gap-x-4 gap-y-2 max-sm:flex-col max-sm:items-start sm:items-center-safe">
          {file.href ? (
            <ExtLink href={file.href} className="link min-w-0 text-sm">
              <span className="wrap-anywhere">{file.name}</span>
              {"\u2060"}
              <SquareArrowOutUpRight
                className="inline relative bottom-px ms-1.5 icon-sm"
                aria-hidden
              />
              <span className="sr-only">, opens in a new tab</span>
            </ExtLink>
          ) : (
            <span className="min-w-0 wrap-anywhere text-sm">{file.name}</span>
          )}
          {!mismatch && (
            <PickFile
              label="Replace"
              name={`Replace ${STATEMENT}`}
              disabled={is_saving}
              on_pick={on_replace}
              error={file_error}
            />
          )}
        </div>
        {unread_notice && (
          <div id={unread_id} className="text-sm">
            <p className="font-semibold">We couldn't read this statement.</p>
            <p className="text-gray-11">
              Fill in the details or replace the file.
            </p>
          </div>
        )}
      </div>

      <div className="grid gap-x-6 gap-y-5 sm:grid-cols-2 sm:[&>.wide]:col-span-2">
        <div className="wide">
          <Field
            {...register("account_holder")}
            type="textarea"
            rows={1}
            onKeyDown={enter_submits}
            classes={GROWS}
            label="Account holder"
            required
            disabled={is_saving}
            error={errors.account_holder?.message}
            warning={mismatch}
          />
          {mismatch && (
            <div className="mt-2">
              <span id={mismatch_id} hidden>
                {mismatch}
              </span>
              <PickFile
                label="Upload another statement"
                disabled={is_saving}
                on_pick={on_replace}
                error={file_error}
              />
            </div>
          )}
        </div>
        <Select
          ref={country.ref}
          value={country.value || undefined}
          onChange={(x) => {
            country.onChange(x);
            // the code's rule goes by the country
            if (isSubmitted) void trigger("bank_code");
          }}
          options={country_names}
          option_disp={(x) => <span className="truncate">{x}</span>}
          label="Bank country"
          placeholder="Choose a country"
          required
          disabled={is_saving}
          error={errors.bank_country?.message}
        />
        <Select
          ref={currency.ref}
          value={currency.value || undefined}
          onChange={currency.onChange}
          options={wire_currencies}
          option_disp={(x) => (
            <span className="truncate">
              {x} {currency_name(x)}
            </span>
          )}
          label="Currency"
          placeholder="Choose a currency"
          required
          disabled={is_saving}
          error={errors.currency?.message}
        />
        <Field
          {...register("bank_name")}
          type="textarea"
          rows={1}
          onKeyDown={enter_submits}
          classes={GROWS}
          label="Bank"
          required
          disabled={is_saving}
          error={errors.bank_name?.message}
        />
        <Field
          {...register("bank_code")}
          mono
          label={bank_code_label(now.bank_country)}
          required
          disabled={is_saving}
          error={errors.bank_code?.message}
        />
        <div className="wide">
          <Field
            {...register("account_number")}
            type="textarea"
            rows={1}
            onKeyDown={enter_submits}
            classes={GROWS}
            mono
            label="Account number"
            required
            disabled={is_saving}
            error={errors.account_number?.message}
          />
        </div>
        <div className="wide">
          <Field
            {...register("holder_address")}
            type="textarea"
            rows={2}
            classes={GROWS_MULTILINE}
            label="Account holder address"
            required
            disabled={is_saving}
            error={errors.holder_address?.message}
          />
        </div>
      </div>

      <WireNotice />

      <div className="mt-2 grid gap-4">
        {failure && <FormNotice ref={notice}>{failure}</FormNotice>}
        <Actions>
          {changed.length > 0 && (
            <TextButton
              size="sm"
              classes="me-auto"
              disabled={is_saving}
              onClick={() => {
                for (const k of changed) {
                  setValue(k, as_read[k], { shouldValidate: isSubmitted });
                }
                // the code's rule goes by the country
                if (isSubmitted && changed.includes("bank_country")) {
                  void trigger("bank_code");
                }
                title.current?.focus();
              }}
            >
              Reset changes
            </TextButton>
          )}
          <Button
            variant="secondary"
            to={back_to}
            disabled={is_saving}
            classes="min-w-32"
          >
            Back
          </Button>
          <Button
            variant="primary"
            type="submit"
            is_loading={is_saving}
            classes="min-w-32"
          >
            Confirm details
          </Button>
        </Actions>
      </div>
    </form>
  );
}

function WireNotice() {
  const title_id = useId();
  return (
    <section
      aria-labelledby={title_id}
      className="flex items-start gap-3 rounded-card border border-accent-6 bg-secondary p-6 max-sm:p-4"
    >
      <span className="flex h-6 shrink-0 items-center text-accent-11">
        <Info className="icon-md" aria-hidden />
      </span>
      <div className="grid min-w-0 flex-1 gap-1">
        <p id={title_id} className="font-display text-base font-semibold">
          We'll send your grants by wire
        </p>
        <p className="text-sm text-gray-11">
          Please confirm that these details are correct.
        </p>
      </div>
    </section>
  );
}

interface IPickFile {
  label: string;
  /** the button's name, where `label` alone doesn't say what it acts on */
  name?: string;
  disabled: boolean;
  on_pick: (file: File) => void;
  /** why the last file picked here didn't reach storage */
  error?: string;
}

/** a button that opens the picker for another statement */
function PickFile({ label, name, disabled, on_pick, error }: IPickFile) {
  const input = useRef<HTMLInputElement>(null);
  const err_id = useId();
  const [refused, set_refused] = useState<string>();
  const message = refused ?? error;
  return (
    <div className="grid justify-items-start">
      <input
        ref={input as Ref<HTMLInputElement>}
        type="file"
        hidden
        accept={bank_statement_spec.types.join(",")}
        aria-label={name ?? label}
        onChange={(e) => {
          const [file] = e.currentTarget.files ?? [];
          // the same file picked twice is a change both times
          e.currentTarget.value = "";
          if (!file) return;
          const why = refusal(file);
          set_refused(why);
          if (!why) on_pick(file);
        }}
      />
      <Button
        variant="secondary"
        size="sm"
        classes="pointer-coarse:after:-inset-bs-1.5 pointer-coarse:after:-inset-be-4"
        disabled={disabled}
        aria-label={name}
        aria-describedby={message ? err_id : undefined}
        onClick={() => input.current?.click()}
      >
        {label}
      </Button>
      <p
        id={err_id}
        role="alert"
        className="mt-1 empty:m-0 text-xs text-destructive-11 wrap-anywhere"
      >
        {message}
      </p>
    </div>
  );
}
