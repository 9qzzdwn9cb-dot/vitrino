import assert from "node:assert/strict";
import { test } from "node:test";

import { findPage, isGoogleReviewUrl, pageOverridesRedirect, pageSlugsOf, reviewsPageVisible, sanitizePages } from "./pages.ts";
import { findRedirect } from "./redirects.ts";
import { parseSiteConfig } from "./site-config.ts";

const URL_OK = "https://search.google.com/local/writereview?placeid=ChIJabc_-1";
const page = { kind: "reviews", slug: "avis", title: "Votre avis compte", intro: null, googleReviewUrl: URL_OK };

test("lien Google : formes acceptées", () => {
  for (const u of [URL_OK, "https://g.page/r/CaBc-12", "https://g.page/r/CaBc-12/", "https://g.page/r/CaBc-12/review", "https://g.page/r/CaBc-12/review/"]) {
    assert.equal(isGoogleReviewUrl(u), true, u);
  }
});

test("lien Google : formes refusées", () => {
  for (const u of [
    "http://search.google.com/local/writereview?placeid=x",
    "https://search.google.com.evil.fr/local/writereview?placeid=x",
    "https://evil.fr/?https://search.google.com/local/writereview?placeid=x",
    "https://search.google.com/local/writereview?placeid=",
    "https://search.google.com/local/writereview?placeid=x&a=b",
    "https://search.google.com/local/writereview?a=b",
    "https://search.google.com/local/writereview?placeid=x#f",
    "https://search.google.com:444/local/writereview?placeid=x",
    "https://user@search.google.com/local/writereview?placeid=x",
    "https://search.google.com/local/writereview?placeid=a b",
    "https://search.google.com/local/other?placeid=x",
    "https://g.page/r/abc?x=1",
    "https://g.page/r/abc/other",
    "https://g.page/r/",
    "https://g.page\\@evil.fr/r/abc",
    "javascript:alert(1)",
  ]) {
    assert.equal(isGoogleReviewUrl(u), false, u);
  }
});

test("sanitizePages : pages invalides ignorées, slug unique", () => {
  assert.equal(sanitizePages([{ ...page, googleReviewUrl: "https://evil.fr" }]), null);
  assert.equal(sanitizePages("x"), null);
  assert.equal(sanitizePages([page, page])?.length, 1);
  assert.deepEqual(pageSlugsOf([page]), ["avis"]);
});

test("findPage et priorité page > redirection", () => {
  assert.equal(findPage([page as never], "/avis")?.slug, "avis");
  assert.equal(findPage([page as never], "/autre"), null);
  assert.equal(findPage(null, "/avis"), null);
  assert.equal(pageOverridesRedirect(["avis"], "/avis"), true);
  assert.equal(pageOverridesRedirect(["avis"], "/carte"), false);
  assert.equal(pageOverridesRedirect([], "/avis"), false);
  // Sans page, /avis reste une source de redirection valide.
  const map = { "/avis": "/#avis" };
  assert.equal(pageOverridesRedirect([], "/avis") ? null : findRedirect(map, "/avis"), "/#avis");
  assert.equal(pageOverridesRedirect(["avis"], "/avis") ? null : findRedirect(map, "/avis"), null);
});

test("visibilité : même règle que le devis", () => {
  assert.equal(reviewsPageVisible("GENERATED", null), true);
  assert.equal(reviewsPageVisible("READY_TO_SEND", null), true);
  assert.equal(reviewsPageVisible("TRIAL", null), true);
  assert.equal(reviewsPageVisible("ACTIVE", "PREMIUM"), true);
  assert.equal(reviewsPageVisible("PAST_DUE", "PREMIUM"), true);
  assert.equal(reviewsPageVisible("TRIAL", null, true), false);
  assert.equal(reviewsPageVisible("TRIAL", null, false), true);
  assert.equal(reviewsPageVisible("ACTIVE", "ESSENTIEL"), false);
  assert.equal(reviewsPageVisible("ACTIVE", null), false);
});

const base = {
  theme: { primaryColor: "#112233", secondaryColor: "#445566", fontStyle: "modern" },
  hero: { headline: "Titre", subheadline: "Sous-titre", ctaText: "Appeler", ctaLink: "tel:+33102030405", heroImage: "https://x.fr/a.webp" },
  socialProof: { rating: 4.5, reviewCount: 10, featuredReviews: [] },
  servicesOrMenu: [{ name: "Pain" }],
  practicalInfo: { hours: ["Lundi : 9h-18h"], address: "1 rue A, Paris", googleMapsEmbedUrl: "https://www.google.com/maps/embed?pb=x" },
  legal: { companyName: "Martin", siret: "12345678901234", address: "1 rue A", contact: "+33102030405" },
  flashBanner: { text: "Congés", kind: "closure", endsOn: "2999-01-01" },
};

test("site_config : page valide conservée", () => {
  const cfg = parseSiteConfig({ ...base, pages: [page] }, "t");
  assert.equal(cfg?.pages?.[0]?.googleReviewUrl, URL_OK);
});

test("site_config : page invalide retirée sans perdre le reste", () => {
  const cfg = parseSiteConfig({ ...base, pages: [{ ...page, googleReviewUrl: "https://evil.fr" }], redirects: { "/Bad": "/" } }, "t");
  assert.ok(cfg);
  assert.equal(cfg.pages, null);
  assert.ok(cfg.flashBanner);
});

test("site_config : slug en double refusé puis page retirée", () => {
  const cfg = parseSiteConfig({ ...base, pages: [page, page] }, "t");
  assert.ok(cfg);
  assert.equal(cfg.pages?.length, 1);
});
