import { defineMiddleware } from "astro:middleware";
import { createServerClient } from "./lib/supabase";

export const onRequest = defineMiddleware(async ({ cookies, locals, request }, next) => {
  const responseHeaders: Record<string, string> = {};
  locals.supabase = createServerClient(request, cookies, (headers) => {
    Object.assign(responseHeaders, headers);
  });

  const response = await next();
  for (const [name, value] of Object.entries(responseHeaders)) {
    response.headers.set(name, value);
  }
  return response;
});
