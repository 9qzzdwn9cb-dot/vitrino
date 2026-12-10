import assert from "node:assert/strict";
import { test } from "node:test";

import { localBusinessJsonLd, type LocalBusinessInput } from "./json-ld.ts";

const base: LocalBusinessInput = {
  name: "Dahlia",
  url: "https://dahlia.vitro.test",
  image: "https://x.test/h.webp",
  telephone: "+33612345678",
  address: "1 rue A, 75001 Paris",
  hours: ["Lun–Sam : 07:30–19:15", "Dim : fermé"],
};

const parse = (input: LocalBusinessInput) => JSON.parse(localBusinessJsonLd(input));

test("LocalBusiness avec horaires", () => {
  const data = parse(base);
  assert.equal(data["@type"], "LocalBusiness");
  assert.equal(data.telephone, "+33612345678");
  assert.equal(data.address, "1 rue A, 75001 Paris");
  assert.equal(data.openingHoursSpecification.length, 6);
  assert.deepEqual(data.openingHoursSpecification[0], {
    "@type": "OpeningHoursSpecification",
    dayOfWeek: "https://schema.org/Monday",
    opens: "07:30",
    closes: "19:15",
  });
});

test("horaires illisibles : champ omis", () => {
  const data = parse({ ...base, hours: ["sur rendez-vous"] });
  assert.ok(!("openingHoursSpecification" in data));
});

test("créneau après minuit : closes sur le même objet", () => {
  const data = parse({ ...base, hours: ["Lun–Dim : 18:00–02:00"] });
  assert.equal(data.openingHoursSpecification.length, 7);
  assert.equal(data.openingHoursSpecification[0].opens, "18:00");
  assert.equal(data.openingHoursSpecification[0].closes, "02:00");
});

test("jamais de note ni d'avis ; sans téléphone, pas de champ", () => {
  const raw = localBusinessJsonLd({ ...base, telephone: null });
  assert.ok(!/aggregateRating|review/i.test(raw));
  assert.ok(!("telephone" in JSON.parse(raw)));
});

test("« < » échappé", () => {
  const raw = localBusinessJsonLd({ ...base, name: "</script><b>" });
  assert.ok(!raw.includes("<"));
  assert.equal(JSON.parse(raw).name, "</script><b>");
});
