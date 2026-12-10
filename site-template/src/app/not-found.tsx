export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-xl flex-col justify-center gap-3 px-6 text-center">
      <p className="text-sm font-semibold text-neutral-500">Erreur 404</p>
      <h1 className="text-3xl font-bold">Cette page n&apos;existe pas</h1>
      <p className="text-neutral-600">Le site demandé est introuvable ou n&apos;est plus en ligne.</p>
    </main>
  );
}
