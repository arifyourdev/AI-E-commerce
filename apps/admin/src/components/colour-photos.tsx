import { useState } from "react";
import { MAX_PHOTOS, colourOption, movePhoto, orderPhotos, photoGroups } from "../lib/photos";
import type { Image, ProductOption } from "../lib/types";
import { ImageUploadButton } from "./image-upload";

/**
 * Photos grouped by colour. With a Colour option, every colour gets its own
 * upload area (upload the white T-shirt photos under "White", the red ones
 * under "Red"); the store shows that colour's photos when a buyer picks it.
 * Photos under "All colours" are shown for every colour (e.g. a size chart).
 * Without a Colour option there is one list.
 *
 * `onChange` receives an updater, because several uploads can finish one
 * after the other before the parent re-renders.
 */
export function ColourPhotos({
  options,
  images,
  onChange,
  altBase,
  error,
  disabled = false,
}: {
  options: ProductOption[];
  images: Image[];
  onChange: (update: (images: Image[]) => Image[]) => void;
  /** Start of the alt text for new photos, usually the product name. */
  altBase: string;
  error?: string | undefined;
  disabled?: boolean;
}) {
  const colour = colourOption(options);
  const groups = photoGroups(images, colour);
  const full = images.length >= MAX_PHOTOS;
  const change = (fn: (imgs: Image[]) => Image[]) => onChange((imgs) => orderPhotos(fn(imgs), colour));

  function add(url: string, value: string | null) {
    change((imgs) => (imgs.length >= MAX_PHOTOS ? imgs : [...imgs, { url, alt: [altBase.trim(), value].filter(Boolean).join(", "), optionValue: value }]));
  }

  return (
    <div className="colour-photos">
      {colour ? (
        <p className="muted small">
          Upload each {colour.name.toLowerCase().replace(/s$/, "")}'s own photos. The first photo of each colour is its thumbnail in the store, and the first photo
          overall is the product's main photo.
        </p>
      ) : (
        <p className="muted small">Photos of this product. For another colour, save this one and use “Add another colour”: each colour gets its own photos and store link.</p>
      )}
      {groups.map((group) => {
        if (!colour && group.value !== null) return null;
        const title = group.value ?? (colour ? "All colours" : "Photos");
        return (
          <section key={group.value ?? "*"} className="photo-group" aria-label={`${title} photos`}>
            <header className="photo-group-header">
              <h3>
                {colour && group.value !== null && <span className="colour-dot" style={{ background: group.value.toLowerCase().replace(/\s+/g, "") }} aria-hidden="true" />}
                {title} <span className="muted small">({group.items.length})</span>
              </h3>
              {!disabled && !full && <GroupActions label={title} onAdd={(url) => add(url, group.value)} />}
            </header>
            {group.items.length === 0 ? (
              <p className="muted small photo-empty">{group.value ? `No ${group.value} photos yet: the store shows the “All colours” photos for ${group.value}.` : "No photos."}</p>
            ) : (
              <ul className="photo-tiles">
                {group.items.map(({ image, index }, k) => (
                  <li key={`${index}:${image.url}`} className="photo-tile">
                    <img src={image.url} alt={image.alt} />
                    {k === 0 && <span className="photo-badge">{group.value ? "Thumbnail" : "First"}</span>}
                    {!disabled && (
                      <div className="photo-tools">
                        <button type="button" aria-label={`Move ${title} photo ${k + 1} earlier`} disabled={k === 0} onClick={() => change((imgs) => movePhoto(imgs, index, -1, colour))}>
                          ←
                        </button>
                        <button
                          type="button"
                          aria-label={`Move ${title} photo ${k + 1} later`}
                          disabled={k === group.items.length - 1}
                          onClick={() => change((imgs) => movePhoto(imgs, index, 1, colour))}
                        >
                          →
                        </button>
                        <button type="button" aria-label={`Remove ${title} photo ${k + 1}`} onClick={() => change((imgs) => imgs.filter((_, i) => i !== index))}>
                          ×
                        </button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
      {full && <p className="muted small">At most {MAX_PHOTOS} photos per product.</p>}
      {error && <p className="field-error">{error}</p>}
    </div>
  );
}

/** "Upload photos" plus "Add URL" for one group. */
function GroupActions({ label, onAdd }: { label: string; onAdd: (url: string) => void }) {
  const [pasting, setPasting] = useState(false);
  const [url, setUrl] = useState("");
  const valid = /^https:\/\/\S+$/.test(url.trim()) || /^\/(?!\/)\S*$/.test(url.trim());
  function submit() {
    if (!valid) return;
    onAdd(url.trim());
    setUrl("");
    setPasting(false);
  }
  return (
    <div className="actions-row">
      <ImageUploadButton multiple label={`Upload ${label === "Photos" ? "photos" : `${label} photos`}`} onUploaded={(img) => onAdd(img.url)} />
      {pasting ? (
        <>
          <input
            className="select-sm url-input"
            aria-label={`Photo URL for ${label}`}
            placeholder="https://… or /uploads/…"
            value={url}
            autoFocus
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                submit();
              }
            }}
          />
          <button type="button" className="btn btn-sm" disabled={!valid} onClick={submit}>
            Add
          </button>
        </>
      ) : (
        <button type="button" className="btn btn-sm btn-ghost" onClick={() => setPasting(true)}>
          Add URL
        </button>
      )}
    </div>
  );
}
