"use client";

export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-xl flex-col justify-center gap-4 px-6 text-center">
      <h1 className="text-2xl font-bold">Le site est momentanément indisponible</h1>
      <p className="text-neutral-600">Merci de réessayer dans quelques instants.</p>
      <button
        type="button"
        onClick={reset}
        className="mx-auto rounded-full bg-neutral-900 px-5 py-2 font-semibold text-white"
      >
        Réessayer
      </button>
    </main>
  );
}
