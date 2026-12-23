import { ArrowRight } from "lucide-react";
import { motion } from "motion/react";
import { href, Link } from "react-router";
import { BOOK_A_DEMO, STATIC_ORIGIN } from "@/constants/urls";

const hero_img = `${STATIC_ORIGIN}/landing/fsa-hero.webp`;

export function Hero() {
  return (
    <section className="relative overflow-hidden min-h-90 md:min-h-105 lg:min-h-120 flex items-center bg-primary-deep">
      {/* full-bleed background image — anchor right to keep illustration visible */}
      <img
        src={hero_img}
        alt=""
        className="absolute inset-0 w-full h-full object-cover object-right"
      />

      {/* gradient overlay — full cover on mobile, left-to-right on desktop */}
      <div className="absolute inset-0 bg-primary-deep/70 md:bg-transparent md:bg-linear-to-r md:from-primary-deep md:via-primary-deep/80 md:via-35% md:to-transparent md:to-60%" />

      <div className="page relative py-20 md:py-28">
        <motion.div
          className="grid gap-5 max-w-xl"
          initial={{ opacity: 0, y: 30 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6, ease: "easeOut" }}
        >
          <h1 className="hero-heading font-bold text-primary-fg drop-shadow-lg">
            Local Mission.
            <br />
            Global Support.
          </h1>

          <p className="text-base md:text-xl text-primary-fg drop-shadow">
            Tap into $499 Billion in US donations without the cost of setting up
            a US entity. Secure grants, DAFs, and crypto gifts for your UK
            charity.
          </p>

          <div className="flex flex-col lg:flex-row gap-3 md:gap-4 mt-2">
            <Link
              to={href("/register")}
              className="btn md:btn-lg btn-primary text-nowrap capitalize inline-flex items-center gap-2"
            >
              Join us today!
              <ArrowRight className="icon-sm md:icon-lg" />
            </Link>
            <Link
              to={BOOK_A_DEMO}
              target="_blank"
              className="btn md:btn-lg btn-outline text-nowrap capitalize backdrop-blur-sm text-primary-fg"
            >
              Or book a demo with our UK team
            </Link>
          </div>
        </motion.div>
      </div>
    </section>
  );
}
