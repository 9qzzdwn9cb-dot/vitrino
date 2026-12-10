import { z } from "zod";

/** Libellé de métier ou de ville : même règle que le backend (lettres, chiffres, espaces, - et apostrophes). */
export const placeLabel = (max: number) =>
  z
    .string()
    .trim()
    .transform((v) => v.replaceAll("’", "'"))
    .pipe(z.string().min(2).max(max).regex(/^[\p{L}\p{N}][\p{L}\p{N}' -]*$/u, "Caractères non autorisés"));

/** Paramètres d'une mission Hunter (formulaire Missions et propositions des agents). */
export const huntSchema = z.object({
  niche: placeLabel(40),
  city: placeLabel(60),
  max_places: z.coerce.number().int().min(1).max(50),
  generate: z.boolean(),
});

