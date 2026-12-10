import type { Metadata } from "next";

import { AgentAvatar } from "@/components/game/agent-avatar";
import { DraftCard } from "@/components/messages/draft-card";
import { ReviewQueue } from "@/components/messages/review-queue";
import { LaunchOutreach } from "@/components/messages/launch-outreach";
import { formatPhone } from "@/components/pipeline/business-card";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { pageTitle } from "@/lib/brand";
import { requireAdmin } from "@/lib/auth";
import { getDraftInsights, listDrafts } from "@/lib/outreach";
import { sortForReview } from "@/lib/preflight";
import { getSmsInfo } from "@/lib/hunter-server";
import { smsBlockReason } from "@/lib/hunter";
import { smsLink } from "@/lib/contact-links";
import { smsQrSvg, svgDataUrl } from "@/lib/qr";
import { isSendingWindow, nextWindowLabel } from "@/lib/sending-window";
import { adminDb } from "@/lib/supabase/admin";

export function generateMetadata(): Metadata {
  return { title: pageTitle("Messages") };
}

async function countReadyWithoutMessage(): Promise<number> {
  const db = adminDb();
  const [{ data: ready }, { data: tasks }] = await Promise.all([
    db.from("businesses").select("id").eq("status", "READY_TO_SEND"),
    db.from("agent_tasks").select("business_id").eq("action_type", "SEND_MESSAGE").in("status", ["PENDING_APPROVAL", "APPROVED", "EXECUTED"]),
  ]);
  const handled = new Set((tasks ?? []).map((t) => t.business_id));
  return (ready ?? []).filter((b) => !handled.has(b.id)).length;
}

export default async function MessagesPage() {
  await requireAdmin();
  const [drafts, readyCount] = await Promise.all([listDrafts(), countReadyWithoutMessage()]);
  const insights = await getDraftInsights([...new Set(drafts.map((d) => d.businessId))]).catch(() => null);
  const toSend = drafts.filter((d) => d.status === "APPROVED");
  const infos = await getSmsInfo([...new Set(drafts.map((d) => d.businessId))]).catch(() => null);
  const now = new Date();
  const sendingWindow = isSendingWindow(now);
  const nextLabel = nextWindowLabel(now);
  const view = (d: (typeof drafts)[number]) => {
    const info = infos?.get(d.businessId);
    const blockReason = info
      ? smsBlockReason({ phone: info.phone, to: d.to, siretStatus: info.siretStatus })
      : "Vérification du numéro impossible : rechargez la page.";
    // QR calculé côté serveur, uniquement pour un SMS approuvé, envoyable et dans la fenêtre d'envoi.
    const qrSrc =
      d.status === "APPROVED" && sendingWindow && !blockReason && d.message ? svgDataUrl(smsQrSvg(smsLink(d.to, d.message))) : null;
    const insight = insights?.get(d.businessId);
    const alerts = insight?.alerts ?? ["Vérification du site impossible"];
    return { ...d, score: insight?.score ?? null, alerts, toDisplay: formatPhone(d.to), blockReason, sendingWindow, nextWindowLabel: nextLabel, qrSrc };
  };

  const toReview = sortForReview(
    drafts
      .filter((d) => d.status === "PENDING_APPROVAL")
      .map(view)
      .map((v) => ({ ...v, blocked: v.blockReason !== null })),
  );

  return (
    <main className="mx-auto max-w-3xl space-y-6 p-4">
      <div className="flex items-center gap-3">
        <AgentAvatar agent="OUTREACH" state="idle" size={56} />
        <div>
          <h1 className="font-heading text-xl font-bold tracking-tight">Messages de prospection</h1>
          <p className="text-xs text-muted-foreground">
            L&apos;Outreach rédige, vous relisez et envoyez vous-même depuis votre téléphone (premier contact par SMS).
          </p>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="font-heading text-base">Préparer de nouveaux messages</CardTitle>
        </CardHeader>
        <CardContent>
          <LaunchOutreach readyCount={readyCount} />
        </CardContent>
      </Card>

      <section className="space-y-3">
        <h2 className="font-heading text-lg font-semibold">À relire ({toReview.length})</h2>
        {toReview.length === 0 && <p className="text-sm text-muted-foreground">Aucun brouillon en attente.</p>}
        {toReview.length > 0 && <ReviewQueue drafts={toReview} />}
      </section>

      <section className="space-y-3">
        <h2 className="font-heading text-lg font-semibold">Approuvés, à envoyer ({toSend.length})</h2>
        {toSend.length === 0 && <p className="text-sm text-muted-foreground">Rien à envoyer pour l&apos;instant.</p>}
        {toSend.map((d) => <DraftCard key={d.taskId} draft={view(d)} />)}
      </section>
    </main>
  );
}
