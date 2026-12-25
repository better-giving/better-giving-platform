import { motion } from "motion/react";
import { static_url } from "@/constants/urls";
import { Marquee } from "./marquee";
import { Stats } from "./stats";

const logo_url = (num: number) => static_url(`partners/${num}.webp`);

const partners = Array.from({ length: 76 }, (_, i) => ({
  id: i + 1,
  url: logo_url(i + 1),
}));

interface Props {
  classes?: string;
  of_what?: string;
}

export function Partners({
  classes = "",
  of_what = "nonprofits, faith charities, schools and universities",
}: Props) {
  return (
    <section
      className={`${classes} grid content-start`}
      aria-labelledby="partners-heading"
    >
      <motion.h2
        id="partners-heading"
        className="section-heading font-medium text-center mb-8"
        initial={{ opacity: 0, y: 20 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, margin: "-100px" }}
        transition={{ type: "spring" }}
      >
        Join <span className="font-semibold text-primary">thousands</span> of{" "}
        {of_what}
      </motion.h2>

      <Marquee
        axis="y"
        speed={15}
        classes={{
          root: "justify-self-center w-full h-100",
          copy: "flex-wrap gap-8 py-4 justify-center",
        }}
      >
        {partners.map((partner) => (
          <img
            key={partner.id}
            src={partner.url}
            alt={`Partner ${partner.id}`}
            width={80}
            height={80}
            className="object-contain"
            loading="lazy"
            decoding="async"
          />
        ))}
      </Marquee>
      <Stats classes="mt-16" />
    </section>
  );
}
