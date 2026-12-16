import { vi } from "vitest";

export const OLD_PRIVATE = "https://private.example";
export const OLD_PUBLIC = "https://public.example";

vi.mock("$/legacy-doc-origins.json", async () => {
  const { createHash } = await import("node:crypto");
  const digest = (origin: string) =>
    createHash("sha256").update(origin).digest("hex");
  return {
    default: { private: [digest(OLD_PRIVATE)], public: [digest(OLD_PUBLIC)] },
  };
});
