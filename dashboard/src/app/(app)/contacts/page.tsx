import type { Metadata } from "next";
import Link from "next/link";

import { ContactActions } from "@/components/contacts/contact-actions";
import { Card, CardContent } from "@/components/ui/card";
import { requireAdmin } from "@/lib/auth";
import { pageTitle } from "@/lib/brand";
import { listContactRequests } from "@/lib/contact-requests";
import { CONTACT_STATUS_LABELS, countNewContacts, mailHref, sortContacts, telHref } from "@/lib/contact-requests-view";

export function generateMetadata(): Metadata {
  return { title: pageTitle("Messages de contact") };
}

const dateFormat = new Intl.DateTimeFormat("fr-FR", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Paris" });

export default async function ContactsPage() {
  await requireAdmin();
  const { available, items } = await listContactRequests();
  const sorted = sortContacts(items);
  const newCount = countNewContacts(items);

  return (
    <main className="mx-auto max-w-3xl space-y-6 p-4">
      <div>
        <h1 className="font-heading text-xl font-bold tracking-tight">Messages de contact</h1>
        <p className="text-xs text-muted-foreground">
          Messages laissés sur la page d&apos;accueil de l&apos;agence. {newCount > 0 ? `${newCount} à traiter.` : "Rien à traiter."} Conservation : 12 mois.
        </p>
      </div>

      {!available && (
        <p role="status" className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">
          La table des messages de contact n&apos;existe pas encore : appliquez la migration 033.
        </p>
      )}
      {available && sorted.length === 0 && <p className="text-sm text-muted-foreground">Aucun message pour l&apos;instant.</p>}

      <ul className="space-y-3">
        {sorted.map((c) => {
          const tel = telHref(c.phone);
          const mail = mailHref(c.email);
          const isNew = c.status === "NEW";
          return (
            <li key={c.id}>
              <Card className={isNew ? "border-primary ring-1 ring-primary/30" : "opacity-80"}>
                <CardContent className="space-y-2 pt-4">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <p className="font-medium">
                      {c.name}
                      {c.businessName && <span className="font-normal text-muted-foreground"> · {c.businessName}</span>}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      <span className={isNew ? "font-semibold text-primary" : ""}>{CONTACT_STATUS_LABELS[c.status]}</span> ·{" "}
                      {dateFormat.format(new Date(c.createdAt))}
                    </p>
                  </div>
                  <p className="whitespace-pre-wrap text-sm">{c.message}</p>
                  <p className="flex flex-wrap gap-x-4 text-sm">
                    {c.phone && (tel ? <a href={tel} className="underline underline-offset-4">{c.phone}</a> : <span>{c.phone}</span>)}
                    {c.email && (mail ? <a href={mail} className="underline underline-offset-4">{c.email}</a> : <span>{c.email}</span>)}
                  </p>
                  <Link href={`/commerces/ajouter?contact=${c.id}`} className="inline-block text-sm underline underline-offset-4">
                    Créer la fiche
                  </Link>
                  {isNew && <ContactActions id={c.id} />}
                </CardContent>
              </Card>
            </li>
          );
        })}
      </ul>
    </main>
  );
}
