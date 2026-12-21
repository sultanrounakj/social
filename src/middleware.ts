import { defineMiddleware } from "astro:middleware";
import { SITE_URL } from "./config/site";
import { createServerClient } from "./lib/supabase";

export const onRequest = defineMiddleware(async ({ cookies, locals, request }, next) => {
  const url = new URL(request.url);
  const userAgent = request.headers.get("user-agent") ?? "";
  const isNativeApp = /tejocapp|capacitor/i.test(userAgent);
  const isNativeLanding = isNativeApp && url.pathname === "/";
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

  let nativeDestination = `/login${url.search}`;
  if (locals.supabase) {
    const { data: sessionData, error: sessionError } = await locals.supabase.auth.getSession();
    if (sessionError) {
      console.error("Could not read the request session for activity tracking:", sessionError);
    } else if (sessionData.session?.user) {
      if (isNativeLanding) {
        const { data: userData, error: userError } = await locals.supabase.auth.getUser();
        if (userError) {
          console.error("Could not validate the native app session:", userError);
        } else if (userData.user) {
          nativeDestination = "/social";
        }
      }

      const { error: activityError } = await locals.supabase.rpc("touch_profile_activity");
      if (activityError) {
        console.warn("Could not update profile activity for this request:", activityError);
      }
    }
  }

  if (isNativeLanding) {
    const redirectResponse = new Response(null, {
      status: 302,
      headers: { Location: new URL(nativeDestination, url.origin).href },
    });
    for (const [name, value] of Object.entries(responseHeaders)) {
      redirectResponse.headers.set(name, value);
    }
    return redirectResponse;
  }

  const response = await next();
  for (const [name, value] of Object.entries(responseHeaders)) {
    response.headers.set(name, value);
  }
  return response;
});
