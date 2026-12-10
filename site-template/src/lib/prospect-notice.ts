/** Information de premier niveau (RGPD art. 14.3) affichée en haut d'une démo de prospect. */
export function prospectNoticeText(brandName: string, companyName: string): string {
  return `Démonstration préparée par ${brandName} pour ${companyName}, à partir de données publiques (fiche Google, SIRENE), pour vous proposer un site.`;
}
