import type { ImageContent } from "../types.ts";

/** Renders base64 image content blocks as thumbnails linking to the full image. */
export function ImageGrid({ images }: { images: ImageContent[] }) {
  if (!images || images.length === 0) return null;
  return (
    <div className="image-grid">
      {images.map((image, index) => {
        const src = `data:${image.mimeType};base64,${image.data}`;
        return (
          <a
            key={`${index}:${image.mimeType}`}
            className="image-link"
            href={src}
            target="_blank"
            rel="noopener noreferrer"
            title="Open image"
          >
            <img src={src} alt={`Image attachment ${index + 1}`} loading="lazy" />
          </a>
        );
      })}
    </div>
  );
}
