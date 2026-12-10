import { phoneOf } from "@/components/site/v2/common";
import { publicSiteUrl } from "@/lib/public-url";
import { resolveSite } from "@/lib/resolve";
import { buildVcard } from "@/lib/vcard";

/**
 * Fiche contact téléchargeable. Un route handler n'accepte pas `use cache` en Next 16 : il reste
 * dynamique, mais lit le site via `getPublicSite` (mis en cache, tag `slug:<slug>`), donc une
 * modification revalidée est vue tout de suite ; le navigateur garde la fiche 5 minutes.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ site: string }> }) {
  const siteKey = (await params).site;
  const resolved = await resolveSite(siteKey, "/contact.vcf");
  if (!resolved || resolved.kind === "root") return new Response("Not Found", { status: 404 });

  const { site } = resolved;
  if (site.hibernating) return new Response("Not Found", { status: 404 }); // essai en veille
  const phone = phoneOf(site.config.hero.ctaLink, site.config.legal.contact);
  const address = site.config.practicalInfo.address.trim();
  const body = buildVcard({
    name: site.name,
    phone: phone ? phone.href.slice("tel:".length) : null,
    address: address || null,
    url: publicSiteUrl(site, siteKey),
  });

  return new Response(body, {
    headers: {
      "Content-Type": "text/vcard; charset=utf-8",
      "Content-Disposition": `attachment; filename="${site.slug}.vcf"`,
      "Cache-Control": "public, max-age=300",
    },
  });
}
