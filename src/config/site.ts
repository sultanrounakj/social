const configuredSiteUrl = import.meta.env.PUBLIC_SITE_URL?.trim() || "https://tejoc.com";
const parsedSiteUrl = new URL(configuredSiteUrl);
const siteDomain = parsedSiteUrl.hostname.replace(/^www\./, "");

if (parsedSiteUrl.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(parsedSiteUrl.hostname)) {
  throw new Error("PUBLIC_SITE_URL must use HTTPS.");
}

parsedSiteUrl.hostname = siteDomain;

export const SITE_NAME = import.meta.env.PUBLIC_SITE_NAME?.trim() || "Tejoc";
export const SITE_DOMAIN = siteDomain;
export const SITE_URL = parsedSiteUrl.origin;
export const GTM_CONTAINER_ID = import.meta.env.PUBLIC_GTM_ID?.trim() || "GTM-MG7SH9X4";
export const SITE_TAGLINE = "Spill the Tea. Get Roasted. Vanish.";
export const SOCIAL_HANDLE = "@tejocapp";
export const FOUNDER_NAME = "MD Sultan Ahmad";
export const COMPANY_NAME = "Rdelab Technologies Private Limited";
export const CONTACT_EMAIL = import.meta.env.PUBLIC_CONTACT_EMAIL?.trim() || "hello@tejoc.com";
