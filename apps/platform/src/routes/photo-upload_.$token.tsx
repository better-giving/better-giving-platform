import { data } from "react-router";
import {
  PHOTO_UPLOAD_META,
  PHOTO_UPLOAD_PRIVATE,
  PhotoUploadErrorBoundary,
  PhotoUploadView,
} from "#/components/photo-upload";
import {
  read_photo_page,
  save_photo,
  save_photo_json,
} from "$/connector/photo-page";
import { db } from "$/pg/db";
import type { Route } from "./+types/photo-upload_.$token";

// temporary compatibility route so links issued before rollout (15-minute
// upload window, 24-hour saved view) and already-open upload forms keep working
// until removed in the follow-up deploy that enables Workers traces
export async function loader({ params }: Route.LoaderArgs) {
  const { page, status } = await read_photo_page(db, params.token);
  return data(page, { status });
}

export async function action({ request, params }: Route.ActionArgs) {
  const { page, status } = await save_photo(db, request, params.token);
  return data(page, { status });
}

const upload_as_json: Route.MiddlewareFunction = async (
  { request, params },
  next
) => {
  const wants_json = request.headers
    .get("accept")
    ?.toLowerCase()
    .startsWith("application/json");
  if (request.method !== "POST" || !wants_json) return next();
  // built here, so the `headers` export never reaches it
  return save_photo_json(db, request, params.token, PHOTO_UPLOAD_PRIVATE);
};

export const middleware = [upload_as_json];

export function headers() {
  return PHOTO_UPLOAD_PRIVATE;
}

export function meta() {
  return PHOTO_UPLOAD_META;
}

export default function LegacyPhotoUpload({
  loaderData,
  actionData,
}: Route.ComponentProps) {
  return <PhotoUploadView loaderData={loaderData} actionData={actionData} />;
}

export function ErrorBoundary() {
  return <PhotoUploadErrorBoundary />;
}
