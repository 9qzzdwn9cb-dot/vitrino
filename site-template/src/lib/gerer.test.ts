import assert from "node:assert/strict";
import { test } from "node:test";

import { configIssues } from "./env.ts";
import {
  clearedCookie,
  cleanBannerText,
  codeForStatus,
  dateBounds,
  ERROR_MESSAGES,
  errorMessage,
  exportFilenameFrom,
  formatFrDate,
  formatParisDate,
  isAllowedPhotoType,
  isLocalHost,
  isValidBannerDate,
  okMessage,
  parseToken,
  sessionCookie,
} from "./gerer.ts";
import { isKnownRoute } from "./redirects.ts";

const TOKEN = "A".repeat(43);

test("parseToken : formats valides et invalides", () => {
  assert.equal(parseToken(TOKEN), TOKEN);
  assert.equal(parseToken("a-b_C".repeat(7)), "a-b_C".repeat(7));
  assert.equal(parseToken("a".repeat(32)), "a".repeat(32));
  assert.equal(parseToken("a".repeat(64)), "a".repeat(64));
  assert.equal(parseToken("a".repeat(31)), null);
  assert.equal(parseToken("a".repeat(65)), null);
  assert.equal(parseToken(`${"a".repeat(40)}!`), null);
  assert.equal(parseToken(`${"a".repeat(40)}\n`), null);
  assert.equal(parseToken(""), null);
  assert.equal(parseToken(null), null);
  assert.equal(parseToken(undefined), null);
  assert.equal(parseToken(["a".repeat(40)]), null);
});

test("sessionCookie : HttpOnly, Lax, Path=/gerer, 90 jours, Secure hors localhost", () => {
  const c = sessionCookie(TOKEN, "boulangerie.vitro.test");
  assert.deepEqual(c, {
    name: "gerer",
    value: TOKEN,
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/gerer",
    maxAge: 7_776_000,
  });
  assert.equal(sessionCookie(TOKEN, "boulangerie.localhost:3000").secure, false);
  assert.equal(sessionCookie(TOKEN, "localhost:3000").secure, false);
  assert.equal(sessionCookie(TOKEN, "www.martin.fr").secure, true);
  assert.equal(sessionCookie(TOKEN, null).secure, true);
  assert.equal(isLocalHost("evil-localhost.com"), false);
});

test("clearedCookie : mêmes attributs, valeur vide, expiré", () => {
  const c = clearedCookie("a.vitro.test");
  assert.equal(c.value, "");
  assert.equal(c.maxAge, 0);
  assert.equal(c.path, "/gerer");
  assert.equal(c.httpOnly, true);
});

test("codes d'erreur : chaque code a un message, inconnu = null, marque substituée", () => {
  for (const code of Object.keys(ERROR_MESSAGES)) {
    const msg = errorMessage(code, "Vitro");
    assert.ok(msg && !msg.includes("{BRAND}"));
  }
  assert.equal(errorMessage("lien", "Vitro"), "Ce lien n'est plus valable. Demandez un nouveau lien à Vitro.");
  assert.equal(errorMessage("<script>", "Vitro"), null);
  assert.equal(errorMessage("toString", "Vitro"), null);
  assert.equal(errorMessage(undefined, "Vitro"), null);
  assert.match(okMessage("photo", "Vitro") ?? "", /Vitro/);
  assert.equal(okMessage("inconnu", "Vitro"), null);
});

test("codeForStatus : statut backend -> code", () => {
  assert.equal(codeForStatus(401, "bandeau"), "lien");
  assert.equal(codeForStatus(429, "photo", "Limite de 10 photos par jour atteinte."), "limite-photos");
  assert.equal(codeForStatus(429, "bandeau", "Patientez quelques secondes."), "patientez");
  assert.equal(codeForStatus(409, "retrait"), "aucun-bandeau");
  assert.equal(codeForStatus(409, "bandeau"), "erreur");
  assert.equal(codeForStatus(409, "bandeau", "Bandeau indisponible sur ce site."), "bandeau-indisponible");
  assert.equal(codeForStatus(409, "retrait", "Bandeau indisponible sur ce site."), "bandeau-indisponible");
  assert.equal(codeForStatus(409, "photo", "Bibliothèque de photos pleine."), "bibliotheque-pleine");
  assert.equal(codeForStatus(422, "bandeau"), "invalide");
  assert.equal(codeForStatus(422, "photo"), "photo-format");
  assert.equal(codeForStatus(422, "photo", "Cette photo n'a pas pu être traitée. Essayez une autre image."), "photo-refusee");
  assert.equal(codeForStatus(413, "photo"), "photo-taille");
  assert.equal(codeForStatus(503, "photo"), "indisponible");
  assert.equal(codeForStatus(500, "bandeau"), "erreur");
});

test("bornes de date : jour de Paris, +60 jours", () => {
  const now = new Date("2026-12-08T10:00:00Z");
  assert.deepEqual(dateBounds(now), { min: "2026-12-08", max: "2027-02-06" });
  assert.equal(isValidBannerDate("2026-12-08", now), true);
  assert.equal(isValidBannerDate("2027-02-06", now), true);
  assert.equal(isValidBannerDate("2027-02-07", now), false);
  assert.equal(isValidBannerDate("2026-12-07", now), false);
  assert.equal(isValidBannerDate("2026-02-30", now), false);
  assert.equal(isValidBannerDate("08/12/2026", now), false);
  assert.equal(isValidBannerDate("", now), false);
});

test("bornes de date : après 23 h UTC, Paris est déjà le lendemain", () => {
  const now = new Date("2026-12-08T23:30:00Z"); // 00 h 30 le 9 à Paris
  assert.equal(dateBounds(now).min, "2026-12-09");
  assert.equal(isValidBannerDate("2026-12-08", now), false);
});

test("cleanBannerText : espaces réduits, bornes 3 à 140", () => {
  assert.equal(cleanBannerText("  Fermé   du 24\n au 31  "), "Fermé du 24 au 31");
  assert.equal(cleanBannerText("ab"), null);
  assert.equal(cleanBannerText("abc"), "abc");
  assert.equal(cleanBannerText("x".repeat(140)), "x".repeat(140));
  assert.equal(cleanBannerText("x".repeat(141)), null);
  assert.equal(cleanBannerText("   "), null);
});

test("dates affichées et types de photo", () => {
  assert.equal(formatFrDate("2026-12-24"), "24/12/2026");
  assert.equal(formatFrDate("n'importe quoi"), "");
  assert.equal(formatParisDate("2027-03-08T23:30:00Z"), "09/03/2027");
  assert.equal(formatParisDate("pas une date"), "");
  assert.equal(isAllowedPhotoType("image/heic"), false);
  assert.equal(isAllowedPhotoType("IMAGE/JPEG"), true);
  assert.equal(isAllowedPhotoType("image/gif"), false);
  assert.equal(isAllowedPhotoType("application/pdf"), false);
});

test("/gerer est une route connue (jamais redirigée) ; configIssues : information si une seule variable", () => {
  assert.equal(isKnownRoute("/gerer"), true);
  assert.equal(isKnownRoute("/gerer/photo"), true);
  assert.equal(isKnownRoute("/gerer-autre"), false);
  assert.equal(configIssues({ VITRO_API_URL: "http://127.0.0.1:8000" }).some((i) => i.includes("MERCHANT_API_SECRET")), true);
  assert.equal(configIssues({ MERCHANT_API_SECRET: "s".repeat(32) }).some((i) => i.includes("VITRO_API_URL")), true);
  assert.equal(configIssues({}).some((i) => i.includes("/gerer")), false);
});

test("codeForStatus : export", () => {
  assert.equal(codeForStatus(401, "export"), "lien");
  assert.equal(codeForStatus(429, "export", "Patientez une minute avant un nouvel export."), "export-patientez");
  assert.equal(codeForStatus(409, "export"), "rien-a-exporter");
  assert.equal(codeForStatus(422, "export", "Export trop volumineux."), "export-volumineux");
  assert.equal(codeForStatus(413, "export", "Export trop volumineux."), "export-volumineux");
  assert.equal(codeForStatus(422, "export", "Photos illisibles"), "erreur");
  assert.equal(codeForStatus(503, "export"), "indisponible");
  assert.match(errorMessage("export-volumineux", "Vitro") ?? "", /Vitro/);
});

test("exportFilenameFrom : nom validé, sinon site.zip", () => {
  assert.equal(exportFilenameFrom('attachment; filename="boulangerie-x-site-2026-12-08.zip"'), "boulangerie-x-site-2026-12-08.zip");
  assert.equal(exportFilenameFrom('attachment; filename="../etc/passwd"'), "site.zip");
  assert.equal(exportFilenameFrom('attachment; filename="a-site-2026-12-08.zip\r\nX: y"'), "site.zip");
  assert.equal(exportFilenameFrom(null), "site.zip");
});
