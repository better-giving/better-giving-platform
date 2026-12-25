import { describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { QrCode } from "./qr-code";

describe("qr code centre logo", () => {
  it("falls back to the building icon when the org's logo fails to load", async () => {
    const screen = await render(
      <QrCode
        logo="data:image/png;base64,iVBORw0KGgo="
        profile_url="https://example.com/org/1"
        donate_url="https://example.com/donate/1"
      />
    );
    await vi.waitFor(() => {
      const img =
        screen.container.querySelector<HTMLImageElement>("img[width='48']");
      expect(img?.getAttribute("src")).toMatch(/org-building/);
    });
  });
});

describe("qr code colour", () => {
  it("is written on the drawing itself, which the download is made from", async () => {
    const screen = await render(
      <QrCode
        profile_url="https://example.com/org/1"
        donate_url="https://example.com/donate/1"
      />
    );
    await screen.getByLabelText("Color").fill("#1d4ed8");
    await vi.waitFor(() => {
      const svg = screen.container.querySelector("#qr-code-svg");
      expect(new XMLSerializer().serializeToString(svg as Node)).toContain(
        'fill="#1d4ed8"'
      );
    });
  });
});
