import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { env } from "@/lib/env";
import { pageTitle } from "@/lib/brand";
import { getAdmin } from "@/lib/auth";

import { LoginForm } from "./login-form";

export function generateMetadata(): Metadata {
  return { title: pageTitle("Connexion") };
}

const ERRORS: Record<string, string> = {
  forbidden: "Ce compte n'est pas autorisé à accéder au QG.",
  link: "Lien de connexion invalide ou expiré. Demandez-en un nouveau.",
};

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  if (await getAdmin()) redirect("/");
  const { error } = await searchParams;
  const message = typeof error === "string" ? ERRORS[error] : undefined;

  return (
    <main className="flex min-h-dvh items-center justify-center bg-muted/40 p-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))]">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle className="text-xl">QG {env().BRAND_NAME}</CardTitle>
          <CardDescription>Connexion par lien magique, sans mot de passe.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {message && <p className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive">{message}</p>}
          <LoginForm />
        </CardContent>
      </Card>
    </main>
  );
}
