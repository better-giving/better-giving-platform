import { data } from "react-router";
import {
  hold_unfit,
  PHOTO_UPLOAD_META,
  PHOTO_UPLOAD_PRIVATE,
  PhotoUploadErrorBoundary,
  PhotoUploadView,
  send_photo,
} from "#/components/photo-upload";
import {
  read_photo_page,
  save_photo,
  save_photo_json,
} from "$/connector/photo-page";
import { db } from "$/pg/db";
import type { Route } from "./+types/photo-upload";

export { hold_unfit, send_photo };

const token_of = (request: Request): string =>
  new URL(request.url).searchParams.get("token") ?? "";

// signed out by design: the token in the query string is the whole credential
export async function loader({ request }: Route.LoaderArgs) {
  const { page, status } = await read_photo_page(db, token_of(request));
  return data(page, { status });
}

// every status explicit: the loader reruns after the action and reads a
// spent link that saved nothing as 404, and a 200 left implicit would let
// that status win
export async function action({ request }: Route.ActionArgs) {
  const { page, status } = await save_photo(db, request, token_of(request));
  return data(page, { status });
}

/** the page's own upload script asks for the page as json, so it can show
 * progress; same function and statuses as the form's native post, which still
 * renders through the action */
const upload_as_json: Route.MiddlewareFunction = async ({ request }, next) => {
  const wants_json = request.headers
    .get("accept")
    ?.toLowerCase()
    .startsWith("application/json");
  if (request.method !== "POST" || !wants_json) return next();
  // built here, so the `headers` export never reaches it
  return save_photo_json(db, request, token_of(request), PHOTO_UPLOAD_PRIVATE);
};

export const middleware = [upload_as_json];

/** static, so a thrown error answered by this route's boundary carries them too */
export function headers() {
  return PHOTO_UPLOAD_PRIVATE;
}

export function meta() {
  return PHOTO_UPLOAD_META;
}

export default function PhotoUpload({
  loaderData,
  actionData,
}: Route.ComponentProps) {
  return <PhotoUploadView loaderData={loaderData} actionData={actionData} />;
}

export function ErrorBoundary() {
  return <PhotoUploadErrorBoundary />;
}
