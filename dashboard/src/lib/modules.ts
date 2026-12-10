/** Modules d'un site (bloc « Modules » de la fiche) : types, libellés et corps de requête. Fonctions pures. */

export const MODULE_KEYS = [
  "flash_banner",
  "faq",
  "quote_request",
  "booking_button",
  "gallery",
  "testimonials",
  "reviews_page",
  "missed_call_net",
  "sub_pages",
] as const;
export type ModuleKey = (typeof MODULE_KEYS)[number];

export const MODULE_STATUSES = ["active", "off", "expired", "scheduled", "hidden_by_plan", "fallback", "unavailable", "coming_soon"] as const;
export type ModuleStatus = (typeof MODULE_STATUSES)[number];

export type ModuleView = {
  key: ModuleKey;
  label: string;
  enabled: boolean;
  status: ModuleStatus;
  message: string;
  params: Record<string, unknown>;
  requires: string[];
  settable: boolean;
};

export const MODULE_STATUS_LABELS: Record<ModuleStatus, string> = {
  active: "Actif",
  off: "Éteint",
  scheduled: "Programmé",
  expired: "Expiré",
  hidden_by_plan: "Masqué par la formule",
  fallback: "Repli",
  unavailable: "Indisponible",
  coming_soon: "Bientôt",
};

export type StatusTone = "good" | "neutral" | "warn";

export function statusTone(status: ModuleStatus): StatusTone {
  if (status === "active") return "good";
  if (status === "off" || status === "coming_soon" || status === "scheduled") return "neutral";
  return "warn";
}

/** L'interrupteur est utilisable : réglable, et pas un module sans moyen de l'allumer. */
export function canToggle(view: Pick<ModuleView, "settable" | "status" | "enabled">): boolean {
  if (!view.settable || view.status === "coming_soon") return false;
  // Indisponible : on peut seulement éteindre un module resté allumé, jamais l'allumer.
  if (view.status === "unavailable") return view.enabled;
  return true;
}

export type ModuleBody = { enabled: boolean; params?: Record<string, unknown> };

/** Corps du PUT : `params` absent quand il n'y a rien à envoyer (réglages stockés réutilisés). */
export function buildPutBody(enabled: boolean, params?: Record<string, unknown> | null): ModuleBody {
  if (!params || Object.keys(params).length === 0) return { enabled };
  return { enabled, params };
}

/** Lecture tolérante de la réponse GET : entrées inconnues ou mal formées écartées, ordre du backend conservé. */
export function parseModules(data: unknown): ModuleView[] {
  const list = (data as { modules?: unknown } | null)?.modules;
  if (!Array.isArray(list)) return [];
  const out: ModuleView[] = [];
  for (const raw of list) {
    const m = raw as Partial<ModuleView> | null;
    if (!m || typeof m !== "object") continue;
    if (!MODULE_KEYS.includes(m.key as ModuleKey) || !MODULE_STATUSES.includes(m.status as ModuleStatus)) continue;
    out.push({
      key: m.key as ModuleKey,
      label: typeof m.label === "string" ? m.label : String(m.key),
      enabled: m.enabled === true,
      status: m.status as ModuleStatus,
      message: typeof m.message === "string" ? m.message : "",
      params: m.params && typeof m.params === "object" ? (m.params as Record<string, unknown>) : {},
      requires: Array.isArray(m.requires) ? m.requires.filter((r): r is string => typeof r === "string") : [],
      settable: m.settable === true,
    });
  }
  return out;
}

/** URL de réservation acceptée : https uniquement. */
export function isHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" && url.hostname.includes(".");
  } catch {
    return false;
  }
}
