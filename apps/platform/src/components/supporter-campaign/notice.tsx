import { BareIconButton } from "@better-giving/ui";
import { CircleAlertIcon, InfoIcon, XIcon } from "lucide-react";
import { type ReactNode, useId } from "react";

interface INotice {
  tone: "info" | "destructive";
  title: string;
  /** plain text; its line breaks are kept */
  body?: string;
  /** a link or button, beside the text from md and under it below */
  action?: ReactNode;
  on_dismiss?: () => void;
  classes?: string;
}

const TONE = {
  info: {
    box: "bg-secondary border-accent-6 text-accent-12",
    icon: "text-primary",
    Icon: InfoIcon,
  },
  destructive: {
    box: "bg-destructive-subtle border-destructive-6 text-destructive-subtle-fg",
    icon: "",
    Icon: CircleAlertIcon,
  },
};

/** what happened to a campaign, above its page */
export function Notice(props: INotice) {
  const title_id = useId();
  const { box, icon, Icon } = TONE[props.tone];
  return (
    <section
      aria-labelledby={title_id}
      className={`flex items-start gap-3 rounded-card border p-4 md:p-6 ${box} ${props.classes ?? ""}`}
    >
      {/* 2px down: centres the 20px icon on the title's 24px first line */}
      <Icon aria-hidden className={`mt-0.5 shrink-0 icon-xl ${icon}`} />
      <div className="flex min-w-0 flex-1 flex-col gap-3 md:flex-row md:items-center md:gap-6">
        <div className="min-w-0 flex-1">
          <h2 id={title_id} className="text-base font-bold wrap-anywhere">
            {props.title}
          </h2>
          {props.body && (
            <p className="mt-1 max-w-[70ch] text-sm text-pretty whitespace-pre-line wrap-anywhere">
              {props.body}
            </p>
          )}
        </div>
        {props.action && (
          <div className="shrink-0 max-md:self-start">{props.action}</div>
        )}
      </div>
      {props.on_dismiss && (
        <BareIconButton
          aria-label="Dismiss"
          icon={<XIcon />}
          size="sm"
          onClick={props.on_dismiss}
        />
      )}
    </section>
  );
}
