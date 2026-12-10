import Link from "next/link";

import { prospectNoticeText } from "@/lib/prospect-notice";

const LINK_CLASS =
  "inline-flex min-h-6 items-center underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current";

/** Bande d'information en haut d'une démo de prospect (non fixe, aucun JS navigateur). */
export function ProspectNotice({
  companyName,
  brandName,
  v2,
}: {
  companyName: string;
  brandName: string;
  v2: boolean;
}) {
  const tone = v2
    ? "border-b border-line bg-surface text-muted"
    : "border-b border-black/5 bg-neutral-100 text-neutral-700";
  return (
    <aside aria-label="Information sur cette démonstration" className={`${tone} text-xs sm:text-sm`}>
      <p className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-2 gap-y-1 px-4 py-2">
        <span>{prospectNoticeText(brandName, companyName)}</span>
        <span className="flex flex-wrap items-center gap-x-2">
          <Link href="/confidentialite" className={LINK_CLASS}>
            Confidentialité
          </Link>
          <span aria-hidden="true">·</span>
          <Link href="/ne-plus-etre-contacte" className={LINK_CLASS}>
            Ne plus être contacté
          </Link>
        </span>
      </p>
    </aside>
  );
}
