import { useEffect, useRef, useState } from "react";
import { static_url } from "@/constants/urls";
import about_poster from "./about.webp";
import bg_calculator_poster from "./bg-calculator.webp";

type VideoStatus = "loading" | "error" | "loaded";

interface Vid {
  url: string;
  poster: string;
  subtitle?: string;
}
interface Props {
  classes?: string;
  vid: Vid;
}

export const videos = {
  about: {
    url: static_url("about-better-giving-HXqlfIWwctto66xyOTStih3rWj9Ajg"),
    poster: about_poster,
    subtitle: "",
  },
  donation_calculator: {
    url: static_url("donation-calculator-SZju4lCvUjU6HUYWi2adrQVR9NDCaz"),
    poster: bg_calculator_poster,
  },
};

export const Video = ({ classes = "", vid }: Props) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [isIntersecting, setIsIntersecting] = useState<boolean>(false);
  const [status, setStatus] = useState<VideoStatus>("loading");

  useEffect(() => {
    const observer = new IntersectionObserver(
      ([entry]: IntersectionObserverEntry[]) => {
        setIsIntersecting(entry.isIntersecting);
      },
      { rootMargin: "50px", threshold: 0.1 }
    );

    if (containerRef.current) {
      observer.observe(containerRef.current);
    }

    return () => {
      if (containerRef.current) {
        observer.unobserve(containerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (isIntersecting && status === "loading") {
      const video = videoRef.current;
      if (video) {
        video.load();
        setStatus("loaded");
      }
    }
  }, [isIntersecting, status]);

  const handleError = (
    e: React.SyntheticEvent<HTMLVideoElement, Event>
  ): void => {
    setStatus("error");
    console.error("Video loading error:", e);
  };

  return (
    <div className={`w-full ${classes}`}>
      <div
        ref={containerRef}
        className="relative w-full"
        style={{ paddingBottom: "56.25%" }}
      >
        <div className="absolute inset-0 bg-gray-3 rounded overflow-hidden">
          {status === "loading" && (
            <div className="absolute inset-0 flex items-center justify-center">
              <div className="text-gray-11">Loading…</div>
            </div>
          )}
          {status === "error" && (
            <div className="absolute inset-0 flex items-center justify-center">
              <div className="text-destructive-subtle-fg">
                Failed to load video
              </div>
            </div>
          )}
          <video
            poster={vid.poster}
            src={vid.url}
            ref={videoRef}
            className={"absolute top-0 left-0 w-full h-full object-cover"}
            playsInline
            controls
            autoPlay
            muted
            loop
            preload="none"
            onError={handleError}
          >
            {vid.subtitle && (
              <track
                kind="captions"
                src={vid.subtitle}
                srcLang="en"
                label="English"
                default
              />
            )}
            <p>Your browser doesn't support HTML5 video.</p>
          </video>
        </div>
      </div>
    </div>
  );
};
