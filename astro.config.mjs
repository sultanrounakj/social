import { defineConfig } from "astro/config";
import cloudflare from "@astrojs/cloudflare";
import sitemap from "@astrojs/sitemap";
import { sentryAstro } from "@sentry/astro/integration";

export default defineConfig({
  site: "https://iconi.in",
  output: "server",
  adapter: cloudflare(),
  integrations: [
    sentryAstro({
      org: process.env.SENTRY_ORG,
      project: process.env.SENTRY_PROJECT,
      authToken: process.env.SENTRY_AUTH_TOKEN,
      enabled: { client: true, server: true },
      autoInstrumentation: { requestHandler: true },
      telemetry: false,
    }),
    sitemap({
      filter: (page) => {
        const pathname = new URL(page).pathname;
        const isPublicProfile = pathname.startsWith("/member/")
          && pathname !== "/member/"
          && !pathname.includes("/_dynamic/");
        const isPublishedArticle = pathname.startsWith("/articles/")
          && !pathname.includes("/_dynamic/");
        return pathname === "/" || isPublicProfile || isPublishedArticle;
      },
    }),
  ],
});
