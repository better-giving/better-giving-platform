import { useRef } from "react";
import screen_phone from "#/assets/landing/assistant-screen-phone.webp";
import screen_wide from "#/assets/landing/assistant-screen.webp";
import { Art } from "./art";
import { ASK, campaigns, type ICampaign, NONPROFIT } from "./example";
import { Figure } from "./figure";
import { use_play } from "./use-play";
import styles from "./pictures.module.css";

/** someone asks their assistant about their campaigns, and the answer comes */
export function Screen() {
  const ref = useRef<HTMLDivElement>(null);
  const play_again = use_play(ref);

  return (
    <div
      ref={ref}
      role="img"
      aria-label="Example. Someone asks “Show me my published campaigns.” The answer lists three: Spring planting, Greenhouse repairs and Seed library, each with money raised, goal and end date."
      onPointerEnter={play_again}
      className={styles.screen}
    >
      {/* hidden for the page's markdown version too: it keeps what `role="img"`
          alone would hide, and the amounts are made up */}
      <div aria-hidden inert className={styles.stage}>
        <Art
          loading="eager"
          phone={{ src: screen_phone, width: 363, height: 649 }}
          wide={{ src: screen_wide, width: 830, height: 590 }}
        />
        <div className={styles.face}>
          <p className={styles.title}>
            <b>Your AI assistant</b>
            <span>Example</span>
          </p>
          <p className={styles.question}>{ASK}</p>
          <p className={styles.reply}>
            {NONPROFIT} has 3&nbsp;published campaigns.
          </p>
          <div className={styles.campaigns}>
            {campaigns.map((c) => (
              <Campaign key={c.name} {...c} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function Campaign({ name, raised, goal, percent, ends }: ICampaign) {
  return (
    <div className={styles.campaign}>
      <p className={styles.name}>{name}</p>
      <p className={styles.raised}>
        <Figure amount={raised} />
        <span>of {goal}</span>
      </p>
      <div className={styles.meter}>
        <div className={styles.bar}>
          <div className={styles.filled} style={{ width: `${percent}%` }} />
        </div>
        <b>{percent}%</b>
      </div>
      <p className={styles.ends}>{ends}</p>
    </div>
  );
}
