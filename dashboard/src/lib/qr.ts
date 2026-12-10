import { renderSVG } from "uqr";

/**
 * QR code (SVG) d'un lien `sms:` à scanner avec le téléphone.
 * Correction d'erreur « L » : un SMS de ~300 caractères encodés en URL fait un long lien,
 * un niveau plus élevé donnerait un QR trop dense pour être lu à 180 px.
 * Noir sur blanc explicite (lisible aussi en thème sombre), marge blanche de 4 modules.
 * Lève une erreur si le lien est vide (l'appelant ne doit jamais afficher un QR vide).
 */
export function smsQrSvg(link: string): string {
  if (link.length === 0) throw new Error("smsQrSvg : lien vide");
  return renderSVG(link, { ecc: "L", border: 4, blackColor: "#000000", whiteColor: "#ffffff" });
}

/** Data-URL de l'image SVG, prête pour un <img src>. */
export function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;
}
