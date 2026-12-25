import { useEffect, useState } from "react";

type Result = "copied" | "failed";

/** copies `text`, and holds how the last press went for `wait` ms */
export function use_copy(text: string, wait: number) {
  // a new object per press, so pressing again restarts the wait
  const [result, set_result] = useState<{ is: Result }>();
  useEffect(() => {
    if (!result) return;
    const id = setTimeout(set_result, wait, undefined);
    return () => clearTimeout(id);
  }, [result, wait]);

  // the browser refuses in a frame without clipboard permission, and has no
  // `navigator.clipboard` at all on a page served over http
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      set_result({ is: "copied" });
    } catch {
      set_result({ is: "failed" });
    }
  };

  return { result: result?.is, copy };
}
