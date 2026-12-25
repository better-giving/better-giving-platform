import { static_url } from "@/constants/urls";
import { Marquee } from "./marquee";

const partners = Array.from({ length: 16 }, (_, i) => ({
  id: i + 1,
  url: static_url(`partners/${i + 1}.webp`),
}));

interface IPartnersStrip {
  classes?: string;
}

/** horizontal partner logo strip — slow scroll, mkt pages */
export function PartnersStrip({ classes = "" }: IPartnersStrip) {
  return (
    <section className={`${classes} overflow-hidden py-8`}>
      <p className="text-center text-sm text-gray-11 px-6">
        Trusted by nonprofits, faith charities, schools &amp; universities
        worldwide
      </p>
      <Marquee
        axis="x"
        speed={30}
        classes={{
          root: "group w-full mt-5",
          copy: "items-center justify-around gap-16 px-8",
        }}
      >
        {partners.map((p) => (
          <img
            key={p.id}
            src={p.url}
            alt=""
            className="h-13 w-auto object-contain grayscale opacity-60 transition group-hover:opacity-90"
            loading="lazy"
            decoding="async"
          />
        ))}
      </Marquee>
    </section>
  );
}
