import type { ImageContent } from "../types.ts";

/**
 * Renders base64 image content blocks as thumbnails linking to the full image
 * (`target="_blank"`; the browser's own image viewer is the lightbox, so the
 * full-size view is one click away and Escape/back closes it).
 *
 * Tailwind + host tokens only: the thumbnail box (`max-w-[min(240px,100%)]`,
 * `max-h-[200px]`) keeps a tall screenshot from pushing the transcript.
 */
export function ImageGrid({ images }: { images: ImageContent[] }) {
  if (!images || images.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {images.map((image, index) => {
        const src = `data:${image.mimeType};base64,${image.data}`;
        return (
          <a
            key={`${index}:${image.mimeType}`}
            className="inline-flex overflow-hidden rounded-lg border border-border bg-card transition-colors hover:border-input focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-strong)]"
            href={src}
            target="_blank"
            rel="noopener noreferrer"
            title="Open image"
          >
            <img
              className="block max-h-[200px] max-w-[min(240px,100%)] object-contain"
              src={src}
              alt={`Image attachment ${index + 1}`}
              loading="lazy"
            />
          </a>
        );
      })}
    </div>
  );
}
