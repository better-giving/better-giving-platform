import { Arrow, Content, Tooltip } from "@better-giving/ui/tooltip";
import { CircleHelp } from "lucide-react";

type Props = {
  id: string;
  classes?: string;
};

export default function Reference({ id, classes = "" }: Props) {
  return (
    <div className={classes}>
      <span className="font-semibold mr-2 text-gray-12">
        Registration reference
      </span>
      <span className="block mt-1 wrap-anywhere md:inline md:mt-0">{id}</span>

      {/* hidden outside the Tooltip: a glyph hidden inside it would leave
          the wrapping button as an invisible tab stop */}
      <span className="hidden md:inline-block ml-3">
        <Tooltip
          tip={
            <Content className="text-xs max-w-xs">
              Enter this reference on the registration page to resume your
              application.
              <Arrow />
            </Content>
          }
        >
          <CircleHelp className="inline-block icon-xs" />
        </Tooltip>
      </span>
    </div>
  );
}
