import { Plus } from "lucide-react";
import { useState } from "react";
import type { UseFieldArrayReturn } from "react-hook-form";
import { List } from "./list";
import type { FV } from "./types";
import { VideoModal } from "./video-modal";

interface IVideos extends UseFieldArrayReturn<FV, "videos", "id"> {
  classes?: string;
  /** the label and its button alone until there is a video */
  no_hint?: boolean;
}
export function Videos({ classes = "", no_hint, ...props }: IVideos) {
  const [open, set_open] = useState(false);
  return (
    <div className={`grid content-start @container ${classes}`}>
      <div className="flex gap-x-2 items-center mb-1">
        <p className="label">Videos</p>
        <button
          aria-label="Add a video"
          onClick={() => set_open(true)}
          type="button"
          className="text-success"
        >
          <Plus className="icon-md" />
        </button>
      </div>
      {!no_hint && (
        <p id="videos-description" className="text-gray-11 text-sm mb-2">
          Upload a video or two about your campaign. You can use a video from
          your nonprofit.
        </p>
      )}
      <VideoModal
        open={open}
        set_open={set_open}
        onSubmit={(url) => {
          props.append({ url });
          set_open(false);
        }}
      />
      {(!no_hint || props.fields.length > 0) && <List {...props} />}
    </div>
  );
}
