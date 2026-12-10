import Link from "next/link";
import { BarChart3, Bell, CalendarCheck, Coins, Compass, Contact, Kanban, Mail, Sun, MessageSquareText, Users } from "lucide-react";

import { signOut } from "@/app/login/actions";
import { NotificationsPanel } from "@/components/notifications-panel";
import { MobileTabBar } from "@/components/mobile-tab-bar";
import { EnergyBar } from "@/components/game/energy-bar";
import { Button } from "@/components/ui/button";
import { requireAdmin } from "@/lib/auth";
import { env } from "@/lib/env";
import { getEnergy } from "@/lib/game";
import { adminDb } from "@/lib/supabase/admin";

const NAV = [
  { href: "/", label: "Today", icon: Sun },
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

export default async function AppLayout({ children }: LayoutProps<"/">) {
  const admin = await requireAdmin();
  const [energy, { count: messagesToHandle }] = await Promise.all([
    getEnergy(),
    adminDb()
      .from("agent_tasks")
      .select("id", { count: "exact", head: true })
      .eq("action_type", "SEND_MESSAGE")
      .in("status", ["PENDING_APPROVAL", "APPROVED"]),
  ]);

  return (
    <div className="flex min-h-dvh flex-col pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] md:pb-[env(safe-area-inset-bottom)]">
      <header className="print:hidden sticky top-0 z-20 border-b bg-background/90 pt-[env(safe-area-inset-top)] backdrop-blur">
        <div className="flex h-14 items-center justify-between gap-2 px-3 sm:gap-4 sm:px-4">
          <div className="flex min-w-0 items-center gap-2 sm:gap-4">
            <Link href="/" className="font-heading font-bold text-base sm:text-lg tracking-tight shrink-0">
              QG {env().BRAND_NAME}
            </Link>
            <nav className="hidden min-w-0 items-center gap-1 overflow-x-auto text-xs sm:text-sm md:flex">
              {NAV.map((item) => {
                const Icon = item.icon;
                return (
                  <Link
                    key={item.label}
                    title={item.label}
                    href={item.href}
                    className="inline-flex items-center gap-1.5 rounded-md px-2 py-1.5 hover:bg-muted whitespace-nowrap text-foreground font-medium"
                  >
                    <Icon className="size-3.5 sm:size-4 shrink-0 text-muted-foreground" />
                    <span className="sr-only lg:not-sr-only">{item.label}</span>
                    {item.href === "/messages" && (messagesToHandle ?? 0) > 0 && (
                      <span className="rounded-full bg-primary px-1.5 text-[10px] font-semibold text-primary-foreground">
                        {messagesToHandle}
                        <span className="sr-only"> message(s) à traiter</span>
                      </span>
                    )}
                  </Link>
                );
              })}
            </nav>
          </div>
          <div className="hidden items-center gap-2 sm:gap-3 shrink-0 md:flex">
            <EnergyBar energy={energy} />
            <details className="relative">
              <summary className="flex h-8 cursor-pointer list-none items-center gap-1.5 rounded-md border px-2 text-xs hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none [&::-webkit-details-marker]:hidden">
                <Bell className="size-3.5" aria-hidden />
                <span className="sr-only xl:not-sr-only">Notifications</span>
              </summary>
              <div className="absolute right-0 z-30 mt-2 w-80 rounded-lg border bg-background p-3 shadow-lg">
                <NotificationsPanel />
              </div>
            </details>
            <span className="hidden text-xs text-muted-foreground 2xl:inline">{admin.email}</span>
            <form action={signOut}>
              <Button variant="outline" size="sm" type="submit" className="h-8 px-2 text-xs sm:px-3">
                Déconnexion
              </Button>
            </form>
          </div>
        </div>
      </header>
      <div className="flex-1 pb-[calc(3.5rem+env(safe-area-inset-bottom))] md:pb-0">{children}</div>
      <MobileTabBar
        messagesToHandle={messagesToHandle ?? 0}
        menu={
          <>
            <EnergyBar energy={energy} />
            <NotificationsPanel />
            <p className="break-all text-xs text-muted-foreground">{admin.email}</p>
            <form action={signOut}>
              <Button variant="outline" type="submit" className="h-11 w-full">
                Déconnexion
              </Button>
            </form>
          </>
        }
      />
    </div>
  );
}
