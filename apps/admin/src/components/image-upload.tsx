import { useRef, useState } from "react";
import { ApiError } from "../lib/api";
import { IMAGE_ACCEPT, uploadImage, type UploadedImage } from "../lib/upload";

/**
 * "Upload image" button: opens the file picker, uploads the chosen file(s) to
 * the API's uploads folder and reports each stored image. With `multiple`,
 * files upload one after the other.
 */
export function ImageUploadButton({
  onUploaded,
  multiple = false,
  label = "Upload image",
  className = "btn btn-sm",
}: {
  onUploaded: (image: UploadedImage, file: File) => void;
  multiple?: boolean;
  label?: string;
  className?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function onFiles(files: FileList | null) {
    if (!files?.length) return;
    setError(null);
    const list = Array.from(files);
    for (const [i, file] of list.entries()) {
      setBusy(list.length > 1 ? `Uploading ${i + 1} of ${list.length}…` : "Uploading…");
      try {
        onUploaded(await uploadImage(file), file);
      } catch (e) {
        setError(e instanceof ApiError ? e.message : `Could not upload ${file.name}.`);
        break;
      }
    }
    setBusy(null);
    if (input.current) input.current.value = "";
  }

  return (
    <div className="upload">
      <input ref={input} type="file" accept={IMAGE_ACCEPT} multiple={multiple} hidden onChange={(e) => void onFiles(e.target.files)} />
      <button type="button" className={className} disabled={busy !== null} onClick={() => input.current?.click()}>
        {busy ?? label}
      </button>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
