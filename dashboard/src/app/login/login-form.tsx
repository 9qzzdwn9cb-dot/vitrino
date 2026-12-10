"use client";

import { useActionState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

import { sendMagicLink, verifyCode, verifyLink, type LoginState } from "./actions";

export function LoginForm() {
  const [state, action, pending] = useActionState<LoginState, FormData>(sendMagicLink, { status: "idle" });
  const [codeState, codeAction, codePending] = useActionState<LoginState, FormData>(verifyCode, { status: "idle" });
  const [linkState, linkAction, linkPending] = useActionState<LoginState, FormData>(verifyLink, { status: "idle" });

  if (state.status === "sent") {
    return (
      <div className="space-y-4">
        <p role="status" className="rounded-lg bg-muted p-4 text-sm">
          {state.message} Pensez à vérifier vos spams.
        </p>
        <form action={linkAction} className="space-y-3">
          <input type="hidden" name="email" value={state.email ?? ""} />
          <div className="space-y-2">
            <Label htmlFor="link">Dans l&apos;app installée sur iPhone : collez le lien reçu</Label>
            <p className="text-xs text-muted-foreground">Dans l&apos;e-mail, appui long sur « Sign in » → Copier le lien.</p>
            <Input id="link" name="link" type="url" inputMode="url" autoComplete="off" maxLength={2000} required placeholder="https://…supabase.co/auth/v1/verify?…" />
          </div>
          {linkState.status === "sent" && linkState.message && (
            <p role="alert" className="text-sm text-destructive">
              {linkState.message}
            </p>
          )}
          <Button type="submit" className="w-full" disabled={linkPending}>
            {linkPending ? "Vérification…" : "Se connecter avec le lien"}
          </Button>
        </form>
        <form action={codeAction} className="space-y-3">
          <input type="hidden" name="email" value={state.email ?? ""} />
          <div className="space-y-2">
            <Label htmlFor="code">Ou saisissez le code reçu par e-mail</Label>
            <Input
              id="code"
              name="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6,8}"
              minLength={6}
              maxLength={8}
              required
              placeholder="123456"
            />
          </div>
          {codeState.status === "sent" && codeState.message && (
            <p role="alert" className="text-sm text-destructive">
              {codeState.message}
            </p>
          )}
          <Button type="submit" className="w-full" disabled={codePending}>
            {codePending ? "Vérification…" : "Se connecter"}
          </Button>
        </form>
      </div>
    );
  }

  return (
    <form action={action} className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="email">Email</Label>
        <Input id="email" name="email" type="email" autoComplete="email" required placeholder="vous@exemple.fr" />
      </div>
      {state.status === "error" && <p className="text-sm text-destructive">{state.message}</p>}
      <Button type="submit" className="w-full" disabled={pending}>
        {pending ? "Envoi…" : "Recevoir un lien de connexion"}
      </Button>
    </form>
  );
}
