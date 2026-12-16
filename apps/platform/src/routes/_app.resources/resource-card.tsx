import { Badge } from "@better-giving/ui";
import { Download, ExternalLink, FileText } from "lucide-react";
import { useState } from "react";
import {
  type Resource,
  resource_file,
  type ResourceType,
  TYPE_LABELS,
} from "./data";

const badge_variants: Record<ResourceType, "neutral" | "success" | "primary"> =
  {
    templates: "neutral",
    guides: "success",
    whitepapers: "primary",
  };

export function ResourceCard({ resource }: { resource: Resource }) {
  const [pending, set_pending] = useState(false);
  return (
    <div className="card grid grid-rows-[auto_auto_1fr_auto_auto] gap-3">
      <div className="flex items-center gap-3">
        <FileText className="text-primary shrink-0 icon-xs" />
        <Badge variant={badge_variants[resource.type]}>
          {TYPE_LABELS[resource.type]}
        </Badge>
      </div>

      <h3 className="font-semibold leading-snug">{resource.name}</h3>

      <p className="text-sm text-gray-11 leading-relaxed">
        {resource.description}
      </p>

      <div className="flex gap-2 mt-1">
        <button
          type="button"
          disabled={pending}
          onClick={async () => {
            set_pending(true);
            try {
              const file = resource_file(resource);
              const res = await fetch(
                `/api/resources/download/${encodeURIComponent(file)}`
              );
              // a failed response is not saved as a PDF; the route answers
              // with an error status rather than a document
              if (!res.ok) return;
              const blob = await res.blob();
              const a = document.createElement("a");
              a.href = URL.createObjectURL(blob);
              a.download = file;
              a.click();
              URL.revokeObjectURL(a.href);
            } finally {
              set_pending(false);
            }
          }}
          className="btn btn-sm btn-primary gap-1.5"
        >
          <Download className="icon-xs" />
          {pending ? "Downloading..." : "Download"}
        </button>
        <a
          href={resource.url}
          target="_blank"
          rel="noopener noreferrer"
          className="btn btn-sm btn-secondary gap-1.5"
        >
          <ExternalLink className="icon-xs" />
          View
        </a>
      </div>

      {resource.size && <p className="text-xs text-gray-11">{resource.size}</p>}
    </div>
  );
}
