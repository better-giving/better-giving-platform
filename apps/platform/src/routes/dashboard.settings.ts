import { href } from "react-router";
import { moved } from "#/helpers/moved";

/** the alert settings page is gone; the donation and banking emails already
 * sent still link here, so they land on the donor dashboard */
export const loader = () => moved(href("/dashboard"));
