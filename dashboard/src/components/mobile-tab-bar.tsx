"use client";

import { Dialog } from "@base-ui/react/dialog";
import { BarChart3, CalendarCheck, Coins, Contact, Compass, Kanban, Mail, Menu, MessageSquareText, Radar, Send, UserCheck, Users, X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

const MENU = [
  { href: "/pipeline", label: "Pipeline", icon: Kanban },
  { href: "/commerces", label: "CRM", icon: Contact },
  { href: "/missions", label: "Missions", icon: Compass },
  { href: "/messages", label: "Inbox", icon: MessageSquareText },
  { href: "/contacts", label: "Contact", icon: Mail },
  { href: "/equipe", label: "Team", icon: Users },
  { href: "/finances", label: "Finance", icon: Coins },
  { href: "/performance", label: "Stats", icon: BarChart3 },
  { href: "/obligations", label: "Legal", icon: CalendarCheck },
];

const inSection = (pathname: string, href: string) => pathname === href || pathname.startsWith(`${href}/`);
const TAB = "relative flex min-h-14 min-w-11 flex-1 flex-col items-center justify-center gap-0.5 px-1 text-[11px] font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset";

/** Barre d'onglets du QG sous 768 px (md:hidden). `menu` : bloc serveur (énergie, e-mail, déconnexion). */
export function MobileTabBar({ messagesToHandle, menu }: { messagesToHandle: number; menu: ReactNode }) {
  const pathname = usePathname();
  const radar = pathname === "/";
  const outreach = inSection(pathname, "/messages");
  const clients = inSection(pathname, "/clients");
  const qg = !outreach && ["/pipeline", "/commerces", "/missions", "/equipe", "/finances", "/performance", "/obligations"].some((h) => inSection(pathname, h));
  const state = (active: boolean) => (active ? "text-primary" : "text-muted-foreground");

  return (
    <nav aria-label="Navigation principale" className="print:hidden fixed inset-x-0 bottom-0 z-30 border-t bg-background/95 pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] backdrop-blur md:hidden">
      <div className="flex">
        <Link href="/" aria-current={radar ? "page" : undefined} className={`${TAB} ${state(radar)}`}>
          <Radar className="size-5" aria-hidden />
          Radar
        </Link>
        <Link href="/messages" aria-current={outreach ? "page" : undefined} className={`${TAB} ${state(outreach)}`}>
          <span className="relative">
            <Send className="size-5" aria-hidden />
            {messagesToHandle > 0 && (
              <span className="absolute -right-3 -top-1.5 rounded-full bg-primary px-1.5 text-[10px] font-semibold leading-4 text-primary-foreground">
                {messagesToHandle}
                <span className="sr-only"> message(s) à traiter</span>
              </span>
            )}
          </span>
          Outreach
        </Link>
        <Link href="/clients" aria-current={clients ? "page" : undefined} className={`${TAB} ${state(clients)}`}>
          <UserCheck className="size-5" aria-hidden />
          Clients
        </Link>
        <Dialog.Root>
          <Dialog.Trigger className={`${TAB} ${state(qg)}`} data-active={qg ? "" : undefined}>
            <Menu className="size-5" aria-hidden />
            QG
          </Dialog.Trigger>
          <Dialog.Portal>
            <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/40 md:hidden" />
            <Dialog.Popup className="fixed inset-x-0 bottom-0 z-50 max-h-[85dvh] overflow-y-auto rounded-t-2xl border-t bg-background p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-lg outline-none md:hidden">
              <div className="mb-2 flex items-center justify-between">
                <Dialog.Title className="font-heading text-base font-bold">Menu du QG</Dialog.Title>
                <Dialog.Close aria-label="Fermer le menu" className="inline-flex size-11 items-center justify-center rounded-md hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50">
                  <X className="size-5" aria-hidden />
                </Dialog.Close>
              </div>
              <ul className="grid gap-1">
                {MENU.map(({ href, label, icon: Icon }) => {
                  const active = inSection(pathname, href);
                  return (
                    <li key={href}>
                      <Dialog.Close
                        render={<Link href={href} aria-current={active ? "page" : undefined} />}
                        className={`flex min-h-11 items-center gap-3 rounded-lg px-3 text-sm font-medium hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 ${active ? "bg-muted text-primary" : ""}`}
                      >
                        <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                        {label}
                        {href === "/messages" && messagesToHandle > 0 && (
                          <span className="ml-auto rounded-full bg-primary px-1.5 text-[10px] font-semibold text-primary-foreground">
                            {messagesToHandle}
                            <span className="sr-only"> message(s) à traiter</span>
                          </span>
                        )}
                      </Dialog.Close>
                    </li>
                  );
                })}
              </ul>
              <div className="mt-4 space-y-3 border-t pt-4">{menu}</div>
            </Dialog.Popup>
          </Dialog.Portal>
        </Dialog.Root>
      </div>
    </nav>
  );
}
