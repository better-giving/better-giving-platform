interface IDrawing {
  src: string;
  width: number;
  height: number;
}

interface IArt {
  /** below sm */
  phone: IDrawing;
  /** from sm up */
  wide: IDrawing;
  /** `eager` for the picture in the first view */
  loading: "eager" | "lazy";
}

/** the drawn object without its words. the browser fetches only the drawing the
 *  width uses, so the switch is the same as in pictures.module.css */
export function Art({ phone, wide, loading }: IArt) {
  return (
    <picture>
      <source
        media="(width >= 40rem)"
        srcSet={wide.src}
        width={wide.width}
        height={wide.height}
      />
      <img
        alt=""
        // before `src`: safari starts the fetch as it reads `src`
        loading={loading}
        fetchPriority={loading === "eager" ? "high" : undefined}
        src={phone.src}
        width={phone.width}
        height={phone.height}
        className="block max-w-none"
      />
    </picture>
  );
}
