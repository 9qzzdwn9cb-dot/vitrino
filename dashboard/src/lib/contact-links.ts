/**
 * Liens d'envoi depuis le téléphone de l'admin (aucun envoi automatique).
 * Fonctions pures : utilisables côté client comme côté serveur.
 */

/** Ouvre l'application SMS avec le destinataire et le texte pré-remplis (iOS et Android). */
export function smsLink(phoneE164: string, text: string): string {
  return `sms:${phoneE164}?&body=${encodeURIComponent(text)}`;
}

/** Ouvre une conversation WhatsApp avec le texte pré-rempli (numéro sans « + »). */
export function whatsappLink(phoneE164: string, text: string): string {
  return `https://wa.me/${phoneE164.replace(/^\+/, "")}?text=${encodeURIComponent(text)}`;
}

export { smsSegments } from "@/lib/sms";
