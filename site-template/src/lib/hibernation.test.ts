import assert from "node:assert/strict";
import { test } from "node:test";

import { founderWhatsapp, hibernationStart, isHibernating, reactivationLink, secondsUntilHibernation } from "./hibernation.ts";

const START = new Date("2026-11-20T10:00:00Z"); // J+0 = 20 nov. Paris ; J+8 = 28 nov. 00h00 Paris = 27 nov. 23h00 UTC

test("23h59 J+7 : pas en veille ; 00h00 J+8 : en veille", () => {
  assert.equal(hibernationStart(START).toISOString(), "2026-11-27T23:00:00.000Z");
  assert.equal(isHibernating("TRIAL", START, new Date("2026-11-27T22:59:00Z")), false);
  assert.equal(isHibernating("TRIAL", START, new Date("2026-11-27T23:00:00Z")), true);
});

test("le jour de Paris du début compte (début à 23h30 Paris = jour suivant UTC)", () => {
  const late = new Date("2026-11-20T22:30:00Z"); // 23h30 le 20 à Paris
  assert.equal(hibernationStart(late).toISOString(), "2026-11-27T23:00:00.000Z");
});

test("passage à l'heure d'été (29 mars 2026) et d'hiver (25 oct. 2026)", () => {
  // Début 21 mars -> J+8 = 29 mars, jour du passage à l'heure d'été : minuit encore en UTC+1.
  assert.equal(hibernationStart(new Date("2026-03-21T10:00:00Z")).toISOString(), "2026-03-28T23:00:00.000Z");
  // Début 22 mars -> J+8 = 30 mars, en UTC+2.
  assert.equal(hibernationStart(new Date("2026-03-22T10:00:00Z")).toISOString(), "2026-03-29T22:00:00.000Z");
  // Début 17 oct. -> J+8 = 25 oct., minuit encore en UTC+2.
  assert.equal(hibernationStart(new Date("2026-10-17T10:00:00Z")).toISOString(), "2026-10-24T22:00:00.000Z");
  // Début 18 oct. -> J+8 = 26 oct., en UTC+1.
  assert.equal(hibernationStart(new Date("2026-10-18T10:00:00Z")).toISOString(), "2026-10-25T23:00:00.000Z");
});

test("ACTIVE ou champ absent : jamais en veille", () => {
  const far = new Date("2030-01-01T00:00:00Z");
  assert.equal(isHibernating("ACTIVE", START, far), false);
  assert.equal(isHibernating("TRIAL", null, far), false);
  assert.equal(isHibernating("TRIAL", undefined, far), false);
  assert.equal(secondsUntilHibernation("ACTIVE", START, far), null);
  assert.equal(secondsUntilHibernation("TRIAL", null, far), null);
});

test("secondes avant la veille", () => {
  assert.equal(secondsUntilHibernation("TRIAL", START, new Date("2026-11-27T22:00:00Z")), 3600);
  assert.equal(secondsUntilHibernation("TRIAL", START, new Date("2026-11-27T23:00:00Z")), null);
});

test("WhatsApp du fondateur : validation et lien", () => {
  assert.equal(founderWhatsapp("+639171234567"), "+639171234567");
  assert.equal(founderWhatsapp("0612345678"), null);
  assert.equal(founderWhatsapp(undefined), null);
  assert.equal(
    reactivationLink("+639171234567", "Chez Léa & fils"),
    "https://wa.me/639171234567?text=Bonjour%2C%20je%20souhaite%20r%C3%A9activer%20le%20site%20de%20Chez%20L%C3%A9a%20%26%20fils.",
  );
});
