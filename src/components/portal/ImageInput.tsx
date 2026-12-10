"use client";
import { useState } from "react";

/** File input for a payment screenshot or QR code. Large photos are shrunk on the phone before upload,
 *  so they fit the upload limit on slow data. The server checks and re-encodes the image again either way. */
export function ImageInput({ id, name, label, hint, required, keepSharp }: { id: string; name: string; label: string; hint?: string; required?: boolean; keepSharp?: boolean }) {
  const [preview, setPreview] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  async function onChange(e: React.ChangeEvent<HTMLInputElement>) {
    const input = e.currentTarget;
    const file = input.files?.[0];
    setNote(null);
    if (!file) return setPreview(null);
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) {
      setNote("Use a JPG, PNG or WebP image (a screenshot works).");
      input.value = "";
      return setPreview(null);
    }
    let out: File = file;
    if (file.size > 1_500_000 && typeof createImageBitmap === "function") {
      try {
        const bmp = await createImageBitmap(file);
        const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
        const c = document.createElement("canvas");
        c.width = Math.round(bmp.width * scale);
        c.height = Math.round(bmp.height * scale);
        c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
        const type = keepSharp ? "image/png" : "image/jpeg";
        const blob = await new Promise<Blob | null>((r) => c.toBlob(r, type, 0.85));
        if (blob && blob.size < file.size) {
          out = new File([blob], file.name.replace(/\.\w+$/, keepSharp ? ".png" : ".jpg"), { type });
          const dt = new DataTransfer();
          dt.items.add(out);
          input.files = dt.files;
        }
      } catch {
        /* keep the original; the server will say if it is too large */
      }
    }
    if (out.size > 5 * 1024 * 1024) setNote("This image is still over 5 MB. Take a screenshot instead.");
    setPreview(URL.createObjectURL(out));
  }

  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input id={id} name={name} type="file" accept="image/jpeg,image/png,image/webp" className="input" required={required} onChange={onChange} />
      {hint && <p className="hint">{hint}</p>}
      {note && <p className="field-error" role="alert">{note}</p>}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {preview && <img src={preview} alt="Selected image" className="receipt-preview" />}
    </div>
  );
}
