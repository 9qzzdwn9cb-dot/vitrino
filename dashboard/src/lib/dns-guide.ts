/** Guide de branchement d'un domaine client (CNAME www + redirection du domaine nu). Pur. */

export type ProviderKey = "ovh" | "ionos" | "gandi" | "godaddy" | "hostinger" | "lws" | "o2switch" | "cloudflare" | "google" | "wix" | "other";
export type DomainStatus = "CONNECTED" | "PENDING" | "TO_FIX" | "NO_TARGET";
export type HostRecords = { a: string[]; aaaa: string[]; cname: string[] };

export type DomainInspection = {
  domain: string;
  canonical: string;
  provider: { key: ProviderKey; label: string };
  registrar: string | null;
  nameservers: string[];
  records: { apex: HostRecords; www: HostRecords };
  hasMail: boolean;
  target: string | null;
  status: DomainStatus;
  problems: string[];
  notes: string[];
  checkedAt: string;
};

export type DnsRecord = { type: string; name: string; value: string };

export type DnsGuide = {
  steps: string[];
  recordsToCreate: DnsRecord[];
  recordsToRemove: DnsRecord[];
  apexRedirect: string;
  merchantMessage: string;
};

/** Chemin de menu indicatif (les interfaces changent : formulé avec prudence). */
const MENUS: Partial<Record<ProviderKey, { dns: (d: string) => string; redirect: (d: string) => string }>> = {
  ovh: {
    dns: (d) => `OVHcloud : Noms de domaine → ${d} → onglet « Zone DNS » → « Ajouter une entrée »`,
    redirect: (d) => `OVHcloud : Noms de domaine → ${d} → onglet « Redirection » → « Ajouter une redirection »`,
  },
  ionos: {
    dns: (d) => `IONOS : Domaines & SSL → ${d} → « DNS » → « Ajouter un enregistrement »`,
    redirect: (d) => `IONOS : Domaines & SSL → ${d} → « Redirection » (ou « Transfert de domaine »)`,
  },
  gandi: {
    dns: (d) => `Gandi : Noms de domaine → ${d} → « Enregistrements DNS » → « Ajouter »`,
    redirect: (d) => `Gandi : Noms de domaine → ${d} → « Enregistrements DNS » → redirection web (enregistrement de type « Redirection »)`,
  },
  godaddy: {
    dns: (d) => `GoDaddy : Mes produits → ${d} → « DNS » → « Ajouter un nouvel enregistrement »`,
    redirect: (d) => `GoDaddy : Mes produits → ${d} → « Transfert de domaine » (ou « Redirection »)`,
  },
  hostinger: {
    dns: (d) => `Hostinger : Domaines → ${d} → « DNS / Serveurs de noms » → « Gérer les enregistrements DNS »`,
    redirect: (d) => `Hostinger : Domaines → ${d} → « Redirection de domaine »`,
  },
  lws: {
    dns: (d) => `LWS : Panel → Noms de domaine → ${d} → « Zone DNS » → « Ajouter une entrée »`,
    redirect: (d) => `LWS : Panel → Noms de domaine → ${d} → « Redirection » (ou « Redirections web »)`,
  },
  o2switch: {
    dns: () => "o2switch : cPanel → « Éditeur de zone DNS » → « Ajouter un enregistrement »",
    redirect: () => "o2switch : cPanel → « Redirections »",
  },
  cloudflare: {
    dns: (d) => `Cloudflare : tableau de bord → ${d} → « DNS » → « Enregistrements » → « Ajouter un enregistrement »`,
    redirect: (d) => `Cloudflare : ${d} → « Règles » → « Règles de redirection » (redirection 301 vers le www)`,
  },
  google: {
    dns: (d) => `Google Domains / Squarespace Domains : ${d} → « DNS » → « Enregistrements personnalisés »`,
    redirect: (d) => `Google Domains / Squarespace Domains : ${d} → « Redirection de sous-domaine » ou « Redirection de domaine »`,
  },
  wix: {
    dns: (d) => `Wix : Domaines → ${d} → « Gérer les enregistrements DNS »`,
    redirect: (d) => `Wix : Domaines → ${d} → « Redirection » (si l'option est proposée)`,
  },
};

function mxLine(hasMail: boolean): string[] {
  return hasMail ? ["Ne modifiez pas les lignes MX (messagerie)."] : [];
}

/** « de OVH » -> « d'OVH » (élision devant une voyelle). */
function deLabel(label: string): string {
  return /^[aeiouyAEIOUY]/.test(label) ? `d'${label}` : `de ${label}`;
}

export function dnsGuide(inspection: DomainInspection, brandName: string): DnsGuide {
  const { domain, canonical, provider, target, hasMail, records } = inspection;
  const www = records.www;

  const recordsToCreate: DnsRecord[] = target ? [{ type: "CNAME", name: "www", value: target }] : [];
  const recordsToRemove: DnsRecord[] = [
    ...www.a.map((value) => ({ type: "A", name: "www", value })),
    ...www.aaaa.map((value) => ({ type: "AAAA", name: "www", value })),
    // Un CNAME www vers une autre cible est à remplacer.
    ...www.cname.filter((value) => !target || normalizeTarget(value) !== normalizeTarget(target)).map((value) => ({ type: "CNAME", name: "www", value })),
  ];

  const known = provider.key !== "other" ? MENUS[provider.key] : undefined;
  const providerName = known ? provider.label : "votre registrar";
  const apexRedirect = `Redirigez ${domain} vers https://${canonical} (redirection permanente / 301) depuis l'outil de redirection ${known ? deLabel(provider.label) : "de votre registrar"}.`;

  const steps: string[] = [];
  if (!target) {
    steps.push("Cible non configurée : la cible CNAME de Vitro n'est pas encore définie côté serveur. Renseignez-la avant de brancher le domaine.");
  }
  steps.push(
    known
      ? `Connectez-vous chez ${provider.label}. Chemin indicatif, l'interface peut varier : ${known.dns(domain)}.`
      : `Connectez-vous chez le registrar du domaine${inspection.registrar ? ` (${inspection.registrar})` : ""}, puis ouvrez la gestion de la zone DNS du domaine ${domain} (souvent nommée « Zone DNS » ou « Enregistrements DNS »).`,
  );
  for (const r of recordsToRemove) steps.push(`Supprimez l'enregistrement ${r.type} « ${r.name} » qui pointe vers ${r.value}.`);
  if (target) steps.push(`Ajoutez un enregistrement de type CNAME, nom « www », valeur « ${target} » (si le champ demande le nom complet : ${canonical}).`);
  steps.push(
    known
      ? `Pour la redirection du domaine nu, chemin indicatif : ${known.redirect(domain)}. ${apexRedirect}`
      : `${apexRedirect} Cherchez une option « Redirection », « Redirection web » ou « Forwarding ».`,
  );
  steps.push(...mxLine(hasMail));
  steps.push("La propagation peut prendre jusqu'à 24 h ; utilisez ensuite « Vérifier le branchement ».");

  const merchantLines = [
    "Bonjour,",
    "",
    `Pour mettre votre nouveau site en ligne sur ${domain}, deux réglages sont à faire chez ${providerName}, dans la gestion de votre nom de domaine.`,
    "",
    target
      ? `1) Dans la zone DNS, créez un enregistrement de type CNAME, nom « www », valeur « ${target} ».${recordsToRemove.length ? ` Supprimez au préalable ${recordsToRemove.length > 1 ? "les anciennes lignes" : "l'ancienne ligne"} « www » (${recordsToRemove.map((r) => `${r.type} ${r.value}`).join(", ")}).` : ""}`
      : "1) La valeur du CNAME « www » vous sera communiquée très prochainement.",
    `2) Redirigez ${domain} vers https://${canonical} (redirection permanente, dite 301), avec l'outil de redirection ${known ? deLabel(provider.label) : "de votre registrar"}.`,
    ...(hasMail ? ["", "Ne modifiez pas les lignes MX (messagerie) : votre messagerie continuera de fonctionner normalement."] : []),
    "",
    "Le changement peut mettre jusqu'à 24 heures à être effectif. Dites-moi quand c'est fait, je vérifie de mon côté.",
    "",
    "Cordialement,",
    brandName,
  ];

  return { steps, recordsToCreate, recordsToRemove, apexRedirect, merchantMessage: merchantLines.join("\n") };
}

function normalizeTarget(value: string): string {
  return value.trim().toLowerCase().replace(/\.$/, "");
}
