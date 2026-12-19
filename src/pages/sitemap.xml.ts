import type { APIRoute } from "astro";
import { getPublicSitemapUrls } from "../lib/public-seo";

const urlsPerSitemap = 50_000;
const escapeXml = (value: string) => value
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;")
  .replaceAll("'", "&apos;");

export const GET: APIRoute = async ({ request, site }) => {
  const pageParameter = new URL(request.url).searchParams.get("page") ?? "0";
  if (!/^\d+$/.test(pageParameter)) {
    return new Response("Invalid sitemap page.", { status: 400 });
  }

  try {
    const origin = site?.origin ?? "https://tejoc.com";
    const urls = await getPublicSitemapUrls(origin);
    const page = Number(pageParameter);
    const start = page * urlsPerSitemap;
    if (!Number.isSafeInteger(start) || start >= urls.length) {
      return new Response("Sitemap page not found.", { status: 404 });
    }
    const entries = urls.slice(start, start + urlsPerSitemap)
      .map((url) => `<url><loc>${escapeXml(url)}</loc></url>`)
      .join("");
    return new Response(
      `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${entries}</urlset>`,
      {
        headers: {
          "Cache-Control": "public, max-age=300, s-maxage=3600",
          "Content-Type": "application/xml; charset=utf-8",
        },
      },
    );
  } catch (error) {
    console.error("Could not generate the sitemap:", error);
    return new Response("Sitemap is temporarily unavailable.", { status: 503 });
  }
};
