import { defineConfig } from "astro/config";
import { loadEnv } from "vite";
import cloudflare from "@astrojs/cloudflare";
import { sentryAstro } from "@sentry/astro/integration";

const environment = loadEnv(process.env.NODE_ENV ?? "development", process.cwd(), "PUBLIC_");
const siteUrl = new URL(environment.PUBLIC_SITE_URL?.trim() || "https://tejoc.com");
siteUrl.hostname = siteUrl.hostname.replace(/^www\./, "");

export default defineConfig({
  site: siteUrl.origin,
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
  ],
});
