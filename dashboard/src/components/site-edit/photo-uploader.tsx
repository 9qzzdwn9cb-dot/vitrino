"use client";

import { ImagePlus } from "lucide-react";
import { useRef, useState } from "react";

import { uploadPhoto } from "@/app/(app)/commerces/[id]/edit-actions";
import { Button } from "@/components/ui/button";
import type { SitePhoto } from "@/lib/site-edits-types";

const MAX_SIDE = 2400;
const ACCEPTED = ["image/jpeg", "image/png", "image/webp"];

/** Redimensionne (côté max 2400 px) et ré-encode en JPEG 0,85 dans le navigateur. Renvoie du base64 sans préfixe. */
async function shrink(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas indisponible.");
  ctx.fillStyle = "#fff"; // PNG/WebP transparents -> fond blanc en JPEG
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
  if (!blob) throw new Error("Conversion impossible.");
  const buffer = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < buffer.length; i += 0x8000) binary += String.fromCharCode(...buffer.subarray(i, i + 0x8000));
  return btoa(binary);
}

export function PhotoUploader({ businessId, photos }: { businessId: string; photos: SitePhoto[] }) {
  const input = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [report, setReport] = useState<{ added: number; errors: string[] } | null>(null);

  const onFiles = async (files: File[]) => {
    if (files.length === 0) return;
    setReport(null);
    const errors: string[] = [];
    let added = 0;
    for (const [i, file] of files.entries()) {
      setProgress({ done: i, total: files.length });
      if (!ACCEPTED.includes(file.type)) {
        errors.push(`${file.name} : format non accepté (JPEG, PNG ou WebP).`);
        continue;
      }
      try {
        const dataBase64 = await shrink(file);
        const name = file.name.replace(/\.[^.]+$/, "") + ".jpg";
        const r = await uploadPhoto(businessId, { filename: name, contentType: "image/jpeg", dataBase64 });
        if (r.ok) added += 1;
        else errors.push(`${file.name} : ${r.message}`);
      } catch (error) {
        errors.push(`${file.name} : ${error instanceof Error ? error.message : "échec de l'envoi."}`);
      }
    }
    setProgress(null);
    setReport({ added, errors });
    if (input.current) input.current.value = "";
  };

  const busy = progress !== null;
  return (
    <div className="space-y-3">
      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        multiple
        hidden
        onChange={(e) => void onFiles(Array.from(e.target.files ?? []))}
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" variant="outline" disabled={busy} onClick={() => input.current?.click()}>
          <ImagePlus className="size-4" /> {busy ? `Envoi ${progress.done + 1}/${progress.total}…` : "Ajouter des photos"}
        </Button>
        <span className="text-xs text-muted-foreground">
          Redimensionnées avant l&apos;envoi. L&apos;IA pourra ensuite les utiliser : dites par exemple « mets la nouvelle photo en principale ».
        </span>
      </div>
      {report && (
        <div role="status" className="space-y-1 text-sm">
          {report.added > 0 && <p className="text-emerald-500">{report.added} photo(s) ajoutée(s).</p>}
          {report.errors.map((e, i) => (
            <p key={i} className="text-destructive">
              {e}
            </p>
          ))}
        </div>
      )}
      {photos.length > 0 && (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {photos.map((p) => (
            <li key={p.url} className="space-y-1">
              {/* eslint-disable-next-line @next/next/no-img-element -- miniature d'un fichier de stockage externe */}
              <img src={p.url} alt={p.alt} loading="lazy" className="aspect-square w-full rounded-lg object-cover" />
              <p className="line-clamp-2 text-xs text-muted-foreground">{p.alt || "Sans description"}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
