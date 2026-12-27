import { vi } from "vitest";

export interface IDownload {
  name: string;
  /** byte order mark included */
  text: string;
}

const read = async (blob: Blob) =>
  new TextDecoder("utf-8", { ignoreBOM: true }).decode(
    await blob.arrayBuffer()
  );

/** catches the files a page saves through an `<a download>` on a blob url */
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
    const blob = blobs.get(this.href);
    if (blob) read(blob).then((text) => files.push({ name, text }));
  });
  return files;
}

/** a saved csv's header, its rows and each row's first cell */
export function csv_of(file: IDownload) {
  const [header, ...rows] = file.text.replace(/^\uFEFF/, "").split("\n");
  return { header, rows, ids: rows.map((x) => x.split(",")[0]) };
}
