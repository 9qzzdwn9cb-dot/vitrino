/** Fiche contact vCard 3.0 (RFC 2426). Module PUR, sans import. */

export type VcardInput = {
  name: string;
  /** Numéro tel que stocké (ex. « +33612345678 »), sans « tel: ». */
  phone: string | null;
  address: string | null;
  url: string;
};

/** Échappement des valeurs texte : \ , ; et retours à la ligne. */
export function escapeVcardText(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/;/g, "\;").replace(/,/g, "\\,").replace(/\r\n|\r|\n/g, "\\n");
}

const encoder = new TextEncoder();

/** Plie une ligne à 75 octets maximum (continuation = CRLF + espace), sans couper un caractère UTF-8. */
export function foldLine(line: string): string {
  const parts: string[] = [];
  let current = "";
  let size = 0;
  let limit = 75;
  for (const char of line) {
    const bytes = encoder.encode(char).length;
    if (size + bytes > limit) {
      parts.push(current);
      current = "";
      size = 0;
      limit = 74; // l'espace de continuation compte dans les 75 octets
    }
    current += char;
    size += bytes;
  }
  parts.push(current);
  return parts.join("\r\n ");
}

export function buildVcard(input: VcardInput): string {
  const name = escapeVcardText(input.name);
  const lines = ["BEGIN:VCARD", "VERSION:3.0", `FN:${name}`, `N:${name};;;;`, `ORG:${name}`];
  if (input.phone) lines.push(`TEL;TYPE=WORK,VOICE:${escapeVcardText(input.phone)}`);
  if (input.address) lines.push(`ADR;TYPE=WORK:;;${escapeVcardText(input.address)};;;;`);
  lines.push(`URL:${escapeVcardText(input.url)}`, "END:VCARD");
  return lines.map(foldLine).join("\r\n") + "\r\n";
}
