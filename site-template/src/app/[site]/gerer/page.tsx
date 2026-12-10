import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";

import { env } from "@/lib/env";
import { ROOT_KEY } from "@/lib/host";
import {
  BANNER_MAX,
  BANNER_MIN,
  dateBounds,
  errorMessage,
  formatFrDate,
  formatParisDate,
  GERER_COOKIE,
  MAX_PHOTO_BYTES,
  okMessage,
  parseToken,
  PHOTO_TYPES,
} from "@/lib/gerer";
import { fetchSession, merchantApiConfigured, type MerchantSession } from "@/lib/merchant-api";
import { resolveSite } from "@/lib/resolve";

export async function generateStaticParams() {
  return [{ site: ROOT_KEY }];
}

// Espace privé : jamais indexé (en-têtes X-Robots-Tag, Referrer-Policy et Cache-Control posés par le proxy).
export const metadata: Metadata = {
  title: "Gérer mon site",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

const field =
  "block w-full rounded-lg border border-neutral-400 bg-white px-3 py-2 text-base text-neutral-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-900";
const primary =
  "inline-flex h-12 w-full items-center justify-center rounded-full bg-neutral-900 px-6 text-base font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-900 sm:w-auto";
const secondary =
  "inline-flex h-12 w-full items-center justify-center rounded-full border border-neutral-900 bg-white px-6 text-base font-semibold text-neutral-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-900 sm:w-auto";

export default async function GererPage({ params, searchParams }: PageProps<"/[site]/gerer">) {
  const resolved = await resolveSite((await params).site, "/gerer");
  if (resolved?.kind !== "site") notFound();

  return (
    <div className="min-h-dvh bg-neutral-50 text-neutral-900">
      <main className="mx-auto max-w-xl space-y-6 px-4 py-8">
        <Suspense fallback={<p role="status">Chargement…</p>}>
          <Content slug={resolved.site.slug} searchParams={searchParams} />
        </Suspense>
      </main>
    </div>
  );
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3 rounded-2xl border border-neutral-300 bg-white p-4">
      <h2 className="text-lg font-bold">{title}</h2>
      {children}
    </section>
  );
}

function Unavailable({ brand, message }: { brand: string; message: string }) {
  return (
    <div className="space-y-3">
      <h1 className="text-2xl font-bold">Gérer mon site</h1>
      <p role="status" className="rounded-lg border border-neutral-300 bg-white p-4">
        {message.replace("{BRAND}", brand)}
      </p>
    </div>
  );
}

async function Content({ slug, searchParams }: { slug: string; searchParams: PageProps<"/[site]/gerer">["searchParams"] }) {
  const { BRAND_NAME } = env();
  const query = await searchParams;
  const one = (value: string | string[] | undefined): string | undefined => (typeof value === "string" ? value : undefined);
  const flashError = errorMessage(one(query.erreur), BRAND_NAME);
  const flashOk = okMessage(one(query.ok), BRAND_NAME);

  if (!merchantApiConfigured()) return <Unavailable brand={BRAND_NAME} message="Espace de gestion indisponible pour le moment." />;

  const token = parseToken((await cookies()).get(GERER_COOKIE)?.value);
  if (!token) return <Unavailable brand={BRAND_NAME} message="Ce lien n'est plus valable. Demandez un nouveau lien à {BRAND}." />;

  const session = await fetchSession(slug, token);
  // Jeton refusé : la page de redirection supprime le cookie (impossible depuis un rendu), puis revient ici.
  if (!session.ok && session.code === "lien") redirect("/gerer/lien-invalide");
  if (!session.ok) return <Unavailable brand={BRAND_NAME} message="Espace de gestion indisponible pour le moment." />;

  return <Dashboard session={session.data} brand={BRAND_NAME} flashError={flashError} flashOk={flashOk} />;
}

function Dashboard({
  session,
  brand,
  flashError,
  flashOk,
}: {
  session: MerchantSession;
  brand: string;
  flashError: string | null;
  flashOk: string | null;
}) {
  const { min, max } = dateBounds(new Date());
  const { banner, photosLeftToday } = session;
  return (
    <>
      <header className="space-y-1">
        <h1 className="text-2xl font-bold">{session.name}</h1>
        <p className="text-sm text-neutral-700">
          Votre espace de gestion{formatParisDate(session.expiresAt) && <> · lien valable jusqu&apos;au {formatParisDate(session.expiresAt)}</>}
        </p>
      </header>

      {flashOk && (
        <p role="status" className="rounded-lg border border-green-700 bg-green-50 p-3 text-green-900">
          {flashOk}
        </p>
      )}
      {flashError && (
        <p role="alert" className="rounded-lg border border-red-700 bg-red-50 p-3 text-red-900">
          {flashError}
        </p>
      )}

      <Card title="Fermeture temporaire">
        {!session.bannerSupported ? (
          <p className="text-neutral-700">
            Le bandeau de fermeture n&apos;est pas encore disponible sur votre site. Prévenez {brand} par message.
          </p>
        ) : (
        <>
        {banner ? (
          <div className="space-y-3">
            <p>
              Bandeau actuel : <strong>{banner.text}</strong> (jusqu&apos;au {formatFrDate(banner.endsOn)})
            </p>
            <form method="post" action="/gerer/bandeau">
              <input type="hidden" name="action" value="retirer" />
              <button type="submit" className={secondary}>
                Retirer le bandeau
              </button>
            </form>
          </div>
        ) : (
          <p className="text-neutral-700">Aucun bandeau de fermeture n&apos;est affiché.</p>
        )}
        <form method="post" action="/gerer/bandeau" className="space-y-3">
          <input type="hidden" name="action" value="publier" />
          <div className="space-y-1">
            <label htmlFor="bandeau-texte" className="font-semibold">
              Message affiché
            </label>
            <textarea
              id="bandeau-texte"
              name="text"
              required
              minLength={BANNER_MIN}
              maxLength={BANNER_MAX}
              rows={3}
              placeholder="Fermé du 24 au 31 décembre. Réouverture le 2 janvier."
              className={field}
            />
            <p className="text-sm text-neutral-700">{BANNER_MIN} à {BANNER_MAX} caractères, sans lien internet.</p>
          </div>
          <div className="space-y-1">
            <label htmlFor="bandeau-fin" className="font-semibold">
              Date de fin
            </label>
            <input id="bandeau-fin" name="endsOn" type="date" required min={min} max={max} className={field} />
          </div>
          <p className="text-sm text-neutral-700">Le bandeau s&apos;affiche en haut de votre site jusqu&apos;à la date choisie.</p>
          <button type="submit" className={primary}>
            Publier le bandeau
          </button>
        </form>
        </>
        )}
      </Card>

      <Card title="Envoyer une photo">
        <form method="post" action="/gerer/photo" encType="multipart/form-data" className="space-y-3">
          <div className="space-y-1">
            <label htmlFor="photo-fichier" className="font-semibold">
              Photo
            </label>
            <input id="photo-fichier" name="photo" type="file" required accept={PHOTO_TYPES.join(",")} className={field} />
          </div>
          <p className="text-sm text-neutral-700">
            10 photos par jour au maximum, {MAX_PHOTO_BYTES / (1024 * 1024)} Mo chacune. {brand} l&apos;ajoutera à votre site.
          </p>
          <p role="status" className="text-sm font-semibold">
            Photos restantes aujourd&apos;hui : {photosLeftToday}
          </p>
          <button type="submit" disabled={photosLeftToday === 0} className={`${primary} disabled:opacity-50`}>
            Envoyer
          </button>
        </form>
      </Card>

      <Card title="Télécharger mon site">
        <form method="post" action="/gerer/export" className="space-y-3">
          <p className="text-sm text-neutral-700">
            Textes, horaires, prestations et photos de votre site, dans un fichier .zip. Votre domaine et vos données vous appartiennent.
          </p>
          <button type="submit" className={secondary}>
            Télécharger (.zip)
          </button>
        </form>
      </Card>

      <form method="post" action="/gerer/deconnexion">
        <button type="submit" className="min-h-11 text-sm underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-900">
          Se déconnecter de cet appareil
        </button>
      </form>
    </>
  );
}
