const MAX_ENTRIES = 10;
const MAX_LENGTH = 80;

/** Lit `payload.accent_warnings` de façon sûre : tableau de chaînes (10 max, 80 caractères max), sinon []. */
export function readAccentWarnings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((v): v is string => typeof v === "string")
    .map((v) => v.trim().slice(0, MAX_LENGTH))
    .filter((v) => v.length > 0)
    .slice(0, MAX_ENTRIES);
}
