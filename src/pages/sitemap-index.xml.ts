import type { APIRoute } from "astro";
import { getPublicSitemapUrls } from "../lib/public-seo";

const urlsPerSitemap = 50_000;
const escapeXml = (value: string) => value
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;")
  .replaceAll("'", "&apos;");

export const GET: APIRoute = async ({ site }) => {
  try {
    const origin = site?.origin ?? "https://tejoc.com";
    const urls = await getPublicSitemapUrls(origin);
    const sitemapCount = Math.ceil(urls.length / urlsPerSitemap);
    const sitemapEntries = Array.from({ length: sitemapCount }, (_, index) => {
      const sitemapUrl = new URL("/sitemap.xml", origin);
      sitemapUrl.searchParams.set("page", String(index));
      return `<sitemap><loc>${escapeXml(sitemapUrl.href)}</loc></sitemap>`;
    }).join("");
    return new Response(
      `<?xml version="1.0" encoding="UTF-8"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${sitemapEntries}</sitemapindex>`,
      {
        headers: {
          "Cache-Control": "public, max-age=300, s-maxage=3600",
          "Content-Type": "application/xml; charset=utf-8",
        },
      },
    );
  } catch (error) {
    console.error("Could not generate the sitemap index:", error);
    return new Response("Sitemap is temporarily unavailable.", { status: 503 });
  }
};
