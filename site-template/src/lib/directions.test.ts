import assert from "node:assert/strict";
import { test } from "node:test";

import { directionLinks } from "./directions.ts";

test("directionLinks : adresse accentuée avec « & »", () => {
  const links = directionLinks("12 rue de l'Été & Fils, 75011 Paris");
  const q = "12%20rue%20de%20l'%C3%89t%C3%A9%20%26%20Fils%2C%2075011%20Paris";
  assert.deepEqual(
    links.map((l) => l.href),
    [
      `https://maps.apple.com/?q=${q}`,
      `https://www.google.com/maps/search/?api=1&query=${q}`,
      `https://waze.com/ul?q=${q}&navigate=yes`,
    ],
  );
  assert.ok(links.every((l) => !l.href.includes("& ")));
});
