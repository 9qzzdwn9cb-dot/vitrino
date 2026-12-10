"use client";

import { BellOff, BellRing } from "lucide-react";
import { useEffect, useId, useState, useTransition } from "react";

import { deletePushSubscription, getPushPublicKey, savePushSubscription, sendTestPush } from "@/app/(app)/push-actions";
import { Button } from "@/components/ui/button";
import { base64UrlToBytes, deviceLabel, subscriptionSchema } from "@/lib/push-client";

type State =
  | { kind: "loading" }
  | { kind: "unsupported" }
  | { kind: "ios-install" }
  | { kind: "denied" }
  | { kind: "unconfigured" }
  | { kind: "error"; message: string }
  | { kind: "off"; publicKey: string }
  | { kind: "on"; publicKey: string; endpoint: string };

const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
/** Vrai si l'abonnement existant a été créé avec cette clé VAPID (sinon il ne recevra rien). */
function sameKey(subscription: PushSubscription, publicKey: string): boolean {
  const current = subscription.options.applicationServerKey;
  if (!current) return false;
  const a = new Uint8Array(current);
  const b = base64UrlToBytes(publicKey);
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error("délai dépassé")), ms)),
  ]);
}

/** Envoie l'abonnement au serveur (upsert idempotent). */
async function saveSubscription(subscription: PushSubscription) {
  const json = subscription.toJSON();
  const parsed = subscriptionSchema.safeParse({ endpoint: json.endpoint, keys: json.keys, label: deviceLabel(navigator.userAgent) });
  if (!parsed.success) return { ok: false, message: "Cet appareil a renvoyé un abonnement invalide." };
  return savePushSubscription(parsed.data);
}

const isStandalone = () =>
  window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

/** Réglage des notifications push de cet appareil (clic obligatoire sur iOS pour demander la permission). */
export function NotificationsPanel() {
  const titleId = useId();
  const [state, setState] = useState<State>({ kind: "loading" });
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const set = (next: State) => {
        if (!cancelled) setState(next);
      };
      if (isIos() && !isStandalone()) return set({ kind: "ios-install" });
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return set({ kind: "unsupported" });
      const key = await getPushPublicKey();
      if (!key.ok) return set({ kind: "error", message: key.message });
      if (!key.publicKey) return set({ kind: "unconfigured" });
      if (Notification.permission === "denied") return set({ kind: "denied" });
      try {
        // Enregistré dès l'ouverture : au clic, iOS n'a plus qu'à demander la permission et s'abonner.
        const registration = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
        const existing = await registration?.pushManager.getSubscription();
        if (!existing || Notification.permission !== "granted" || !sameKey(existing, key.publicKey)) {
          return set({ kind: "off", publicKey: key.publicKey });
        }
        // Resynchronise le serveur (ligne supprimée après un échec, base réinitialisée…).
        const saved = await saveSubscription(existing);
        set(saved.ok ? { kind: "on", publicKey: key.publicKey, endpoint: existing.endpoint } : { kind: "off", publicKey: key.publicKey });
      } catch {
        set({ kind: "off", publicKey: key.publicKey });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const enable = (publicKey: string) =>
    startTransition(async () => {
      setResult(null);
      let step = "permission";
      try {
        // iOS : la demande de permission doit partir directement du geste (avant toute autre attente).
        const permission = await Notification.requestPermission();
        if (permission !== "granted") {
          setState(permission === "denied" ? { kind: "denied" } : { kind: "off", publicKey });
          setResult({ ok: false, message: "Permission non accordée." });
          return;
        }
        step = "service worker";
        await navigator.serviceWorker.register("/sw.js", { scope: "/" });
        const registration = await withTimeout(navigator.serviceWorker.ready, 10_000);
        step = "abonnement";
        let subscription = await registration.pushManager.getSubscription();
        if (subscription && !sameKey(subscription, publicKey)) {
          await subscription.unsubscribe(); // créé avec une ancienne clé : ne recevrait rien
          subscription = null;
        }
        subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64UrlToBytes(publicKey) });
        step = "enregistrement";
        const saved = await saveSubscription(subscription);
        if (!saved.ok) {
          await subscription.unsubscribe();
          setResult(saved);
          return;
        }
        setState({ kind: "on", publicKey, endpoint: subscription.endpoint });
        setResult(saved);
      } catch (error) {
        // Nom et message de l'erreur du navigateur (aucun secret) : indispensable pour diagnostiquer sur iPhone.
        const detail = error instanceof Error ? `${error.name} : ${error.message}`.slice(0, 200) : "erreur inconnue";
        setResult({ ok: false, message: `Activation impossible (étape ${step}) — ${detail}` });
      }
    });

  const disable = (publicKey: string, endpoint: string) =>
    startTransition(async () => {
      setResult(null);
      try {
        const registration = await navigator.serviceWorker.getRegistration("/");
        await (await registration?.pushManager.getSubscription())?.unsubscribe();
      } catch {
        // l'abonnement local sera purgé côté serveur au prochain échec d'envoi
      }
      const removed = await deletePushSubscription(endpoint);
      if (removed.ok) setState({ kind: "off", publicKey });
      setResult(removed);
    });

  const test = () =>
    startTransition(async () => {
      setResult(null);
      setResult(await sendTestPush());
    });

  return (
    <section aria-labelledby={titleId} className="space-y-2 text-sm">
      <h3 id={titleId} className="flex items-center gap-2 font-semibold">
        {state.kind === "on" ? <BellRing className="size-4 text-primary" aria-hidden /> : <BellOff className="size-4 text-muted-foreground" aria-hidden />}
        Notifications
      </h3>
      <div role="status" aria-live="polite" className="space-y-2">
        {state.kind === "loading" && <p className="text-muted-foreground">Vérification…</p>}
        {state.kind === "unsupported" && <p className="text-muted-foreground">Les notifications ne sont pas prises en charge par ce navigateur.</p>}
        {state.kind === "ios-install" && (
          <p className="text-muted-foreground">Ajoutez le QG à l&apos;écran d&apos;accueil (Partager, puis « Sur l&apos;écran d&apos;accueil »), puis ouvrez-le depuis l&apos;icône pour activer les notifications.</p>
        )}
        {state.kind === "denied" && (
          <p className="text-muted-foreground">Notifications refusées. Pour les réactiver : Réglages de l&apos;appareil, Notifications, QG, puis autorisez-les et rouvrez le QG.</p>
        )}
        {state.kind === "unconfigured" && <p className="text-muted-foreground">Les notifications ne sont pas configurées sur le serveur.</p>}
        {state.kind === "error" && <p className="text-destructive">{state.message}</p>}
        {state.kind === "off" && <p className="text-muted-foreground">Désactivées sur cet appareil.</p>}
        {state.kind === "on" && <p className="text-muted-foreground">Activées sur cet appareil.</p>}
        {result && <p className={result.ok ? "text-emerald-500" : "text-destructive"}>{result.message}</p>}
      </div>
      {state.kind === "off" && (
        <Button type="button" className="h-11 w-full" disabled={pending} onClick={() => enable(state.publicKey)}>
          {pending ? "Activation…" : "Activer les notifications"}
        </Button>
      )}
      {state.kind === "on" && (
        <div className="grid gap-2">
          <Button type="button" variant="outline" className="h-11 w-full" disabled={pending} onClick={test}>
            Envoyer un test
          </Button>
          <Button type="button" variant="ghost" className="h-11 w-full" disabled={pending} onClick={() => disable(state.publicKey, state.endpoint)}>
            Désactiver
          </Button>
        </div>
      )}
    </section>
  );
}
