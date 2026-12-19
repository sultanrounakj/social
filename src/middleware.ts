import { defineMiddleware } from "astro:middleware";
import { SITE_URL } from "./config/site";
import { createServerClient } from "./lib/supabase";

export const onRequest = defineMiddleware(async ({ cookies, locals, request }, next) => {
  const url = new URL(request.url);
  const canonicalSiteUrl = new URL(SITE_URL);
  const isLocalHost = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (!isLocalHost && (url.protocol !== "https:" || url.host !== canonicalSiteUrl.host)) {
    url.protocol = "https:";
    url.host = canonicalSiteUrl.host;
    return new Response(null, {
      status: request.method === "GET" || request.method === "HEAD" ? 301 : 308,
      headers: { Location: url.href },
    });
  }

  const responseHeaders: Record<string, string> = {};
  locals.supabase = createServerClient(request, cookies, (headers) => {
    Object.assign(responseHeaders, headers);
  });

  if (locals.supabase) {
    const { data: sessionData, error: sessionError } = await locals.supabase.auth.getSession();
    if (sessionError) {
      console.error("Could not read the request session for activity tracking:", sessionError);
    } else if (sessionData.session?.user) {
      const { error: activityError } = await locals.supabase.rpc("touch_profile_activity");
      if (activityError) {
        console.warn("Could not update profile activity for this request:", activityError);
      }
    }
  }

  const response = await next();
  for (const [name, value] of Object.entries(responseHeaders)) {
    response.headers.set(name, value);
  }
  return response;
});
