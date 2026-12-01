import { defineConfig } from "astro/config";
import sitemap from "@astrojs/sitemap";

export default defineConfig({
  site: "https://iconi.in",
  integrations: [
    sitemap({
      filter: (page) => {
        const pathname = new URL(page).pathname;
        return !["/signup/", "/login/", "/forgot-password/", "/reset-password/", "/social/"].includes(pathname)
          && !pathname.startsWith("/hashtag/")
          && !(pathname.startsWith("/groups/") && pathname !== "/groups/")
          && !(pathname.startsWith("/pages/") && pathname !== "/pages/")
          && !(pathname.startsWith("/events/") && pathname !== "/events/")
          && !pathname.startsWith("/articles/");
      },
    }),
  ],
});
