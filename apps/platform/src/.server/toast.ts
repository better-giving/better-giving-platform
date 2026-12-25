import { createCookieSessionStorage } from "react-router";
import { createToastUtilsWithCustomSession } from "remix-toast";
import { session_secret } from "$/env-site";

const session = createCookieSessionStorage({
  cookie: {
    name: "bg-toast",
    secrets: [session_secret],
    sameSite: "lax",
    httpOnly: true,
    secure: true,
    path: "/",
  },
});

export const {
  getToast,
  redirectWithSuccess,
  replaceWithSuccess,
  dataWithSuccess,
  dataWithError,
} = createToastUtilsWithCustomSession(session);
