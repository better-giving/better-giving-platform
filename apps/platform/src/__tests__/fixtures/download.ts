import { vi } from "vitest";

export interface IDownload {
  name: string;
  text: string;
}

/** catches the files a page saves through an `<a download>` on a blob url. the
 * caller restores the spies with `vi.restoreAllMocks()` */
export function catch_downloads(): IDownload[] {
  const blobs = new Map<string, Blob>();
  const files: IDownload[] = [];
  vi.spyOn(URL, "createObjectURL").mockImplementation((x) => {
    const url = `blob:test-${blobs.size}`;
    blobs.set(url, x as Blob);
    return url;
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement
  ) {
    const name = this.download;
    blobs
      .get(this.href)
      ?.text()
      .then((text) => files.push({ name, text }));
  });
  return files;
}

/** a saved csv's lines under its header, each cut to its first cell */
export const first_cells = (file: IDownload): string[] =>
  file.text
    .split("\n")
    .slice(1)
    .map((line) => line.split(",")[0]);
