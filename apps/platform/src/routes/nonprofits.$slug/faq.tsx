import { ExtLink } from "@better-giving/ui";
import { ArrowRight, CircleQuestionMark } from "lucide-react";
import type { ReactNode } from "react";
import { SavingsCoverage } from "#/components/savings-coverage";
import { INTERCOM_HELP } from "@/constants/urls";

interface Item {
  title: string;
  description: ReactNode;
}

export const items: Item[] = [
  {
    title: "How is it really free?",
    description:
      "A: There is no platform fee while the optional donor contribution stays on. Turning that ask off is a 1.5% fee. Donors can cover card processing fees.",
  },
  {
    title: "Is our money safe?",
    description: (
      <>
        A: Card data is handled by Stripe, a PCI DSS Level 1 processor.{" "}
        <SavingsCoverage />
      </>
    ),
  },
  {
    title: "What if we're too small?",
    description:
      "A: Perfect. We built this for organizations like yours. From $10,000 to $10 million raised annually - all benefit equally.",
  },
  {
    title: "Can we keep our current bank?",
    description:
      "A: Yes. We grant funds to your existing accounts. No need to switch banks or change anything else.",
  },
  {
    title: "How fast can we start?",
    description:
      "A: Right now! 5-minute signup. Speedy approval for most nonprofits. Start accepting donations in hours, not weeks.",
  },
];

export function Faq({ classes = "" }: { classes?: string }) {
  return (
    <div className={`${classes} grid`}>
      <h2 className="text-center capitalize section-heading mb-4 ">
        "What's the Catch?"{" "}
        <span className="text-primary">(There&nbsp;Isn't One)</span>
      </h2>
      <div className="grid gap-y-8 justify-self-center mt-8">
        {items.map((item, index) => (
          <div
            key={index}
            className="flex @max-3xl:flex-col gap-y-4 items-center gap-x-8 last:mb-0 card"
          >
            <div className="flex items-center justify-center p-4 rounded-full bg-gray-3">
              <CircleQuestionMark className="text-primary pictogram-sm" />
            </div>
            <div className="ml-4">
              <h4 className="text-2xl @max-3xl:text-center font-semibold">
                <span className="hidden @xl:inline">Q: </span>
                {item.title}
              </h4>
              <p className="mt-2 text-lg @max-3xl:text-center">
                {item.description}
              </p>
            </div>
          </div>
        ))}
      </div>
      <div className="grid pt-8 mt-8">
        <ExtLink
          href={INTERCOM_HELP}
          className="justify-self-center flex items-center gap-x-2 link md:text-lg font-semibold"
        >
          <span>Complete FAQs</span>
          <ArrowRight className="icon-md" />
        </ExtLink>
        <button
          type="button"
          onClick={() => {
            if ((window as any).Intercom) {
              return (window as any).Intercom("show");
            }
            window.open(INTERCOM_HELP, "_blank");
          }}
          className="mt-4 justify-self-center flex items-center gap-x-2 text-primary hover:text-primary md:text-lg font-semibold"
        >
          Need additional support? Live Chat.
        </button>
      </div>
    </div>
  );
}
