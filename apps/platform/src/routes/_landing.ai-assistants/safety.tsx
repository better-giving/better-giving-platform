import { Image } from "@better-giving/ui";
import girl_using_phone from "#/assets/landing/girl-using-phone.webp";

const rules = [
  {
    title: "New campaigns start as drafts",
    body: "Donors can’t see a draft until you say yes.",
  },
  {
    title: "It can’t move money",
    body: "Even after you say yes, it can’t charge a card, refund a gift or pay out funds.",
  },
  {
    title: "It reaches one nonprofit",
    body: "Only the one you connect. Revoke it any time under Integrations in your dashboard.",
  },
] as const;

interface ISafety {
  classes?: string;
}

export function Safety({ classes = "" }: ISafety) {
  return (
    <section className={`${classes} py-24`}>
      <div className="page grid gap-6 lg:grid-cols-2 lg:gap-x-16 lg:gap-y-7">
        <h2 className="section-heading lg:col-start-2 lg:self-end">
          It asks before it publishes
        </h2>
        <Image
          src={girl_using_phone}
          loading="lazy"
          width={500}
          height={500}
          className="w-full max-w-76 place-self-center lg:col-start-1 lg:row-span-2 lg:row-start-1 lg:max-w-104"
        />
        <dl className="grid gap-5 lg:col-start-2 lg:self-start">
          {rules.map((r) => (
            <div key={r.title}>
              <dt className="text-xl font-bold text-balance">{r.title}</dt>
              <dd className="mt-1 text-base/relaxed text-pretty text-gray-11">
                {r.body}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}
