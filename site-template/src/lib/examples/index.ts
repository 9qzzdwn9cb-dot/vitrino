import type { PublicSite } from "@/lib/site";

import { boulangerie } from "./boulangerie";
import { buildExampleSite, type ExampleDef } from "./build";
import { coiffure } from "./coiffure";

const DEFS: Record<string, ExampleDef> = { coiffure, boulangerie };

export const EXAMPLE_TYPES = Object.keys(DEFS);

/** Site d'exemple validé (zod) pour `/exemples/<type>`, ou null si le type n'existe pas. */
export function exampleSite(type: string): PublicSite | null {
  const def = Object.hasOwn(DEFS, type) ? DEFS[type] : undefined;
  return def ? buildExampleSite(def) : null;
}
