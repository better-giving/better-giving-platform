import { popup_anim, popup_text } from "../../popup";
import { popup_cls, popup_scrollbar_cls } from "../classes";

/** the popup tracks its control unless the host says otherwise. */
export const popup_class = (width = "w-(--anchor-width)", classes = "") =>
  `${popup_cls} ${popup_scrollbar_cls} ${popup_anim} ${popup_text} ${width} ${classes}`;
