import { createClient } from "npm:@supabase/supabase-js@2";
import { checkRateLimit, retryAfterSeconds } from "../_shared/rate-limit.ts";
import { isValidPushEndpoint } from "../_shared/push-endpoint.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const jsonResponse = (status: number, body: Record<string, unknown>, retryAfter?: number) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
      ...(retryAfter === undefined ? {} : { "Retry-After": String(retryAfter) }),
    },
  });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isBase64Url = (value: unknown, minLength: number, maxLength: number): value is string =>
  typeof value === "string"
  && value.length >= minLength
  && value.length <= maxLength
  && /^[A-Za-z0-9_-]+$/.test(value);

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (request.method !== "POST") {
    return jsonResponse(405, { message: "Method not allowed." });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const authorization = request.headers.get("Authorization");
  if (!supabaseUrl || !anonKey) {
    console.error("Push subscription saving is missing Supabase configuration.");
    return jsonResponse(503, { message: "Push notifications are temporarily unavailable." });
  }
  if (!authorization?.startsWith("Bearer ")) {
    return jsonResponse(401, { message: "Sign in to manage browser notifications." });
  }

  const userClient = createClient(supabaseUrl, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: authorization } },
  });
  const { data: userData, error: userError } = await userClient.auth.getUser();
  if (userError || !userData.user) {
    return jsonResponse(401, { message: "Your session is invalid. Sign in again." });
  }

  const { data: verified, error: verificationError } = await userClient.rpc("is_verified");
  if (verificationError) {
    console.error("Could not verify push subscription eligibility:", verificationError);
    return jsonResponse(503, { message: "Push notifications are temporarily unavailable." });
  }
  if (verified !== true) {
    return jsonResponse(403, { message: "Verify your email before enabling browser notifications." });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(400, { message: "Invalid push subscription request." });
  }
  if (!isRecord(body) || (body.action !== "save" && body.action !== "remove")) {
    return jsonResponse(400, { message: "Invalid push subscription request." });
  }

  if (
    typeof body.endpoint !== "string"
    || body.endpoint.length > 2048
    || !isValidPushEndpoint(body.endpoint)
  ) {
    return jsonResponse(400, { message: "The browser returned an invalid push endpoint." });
  }

  if (body.action === "remove") {
    const { error } = await userClient
      .from("push_subscriptions")
      .delete()
      .eq("user_id", userData.user.id)
      .eq("endpoint", body.endpoint);
    if (error) {
      console.error("Could not remove the browser push subscription:", error);
      return jsonResponse(500, { message: "The browser notification subscription could not be removed." });
    }
    return jsonResponse(200, { ok: true });
  }

  if (
    !isRecord(body.keys)
    || !isBase64Url(body.keys.p256dh, 80, 120)
    || !isBase64Url(body.keys.auth, 16, 32)
  ) {
    return jsonResponse(400, { message: "The browser returned invalid push encryption keys." });
  }

  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!serviceRoleKey) {
    console.error("Push subscription saving is missing the service-role configuration.");
    return jsonResponse(503, { message: "Push notifications are temporarily unavailable." });
  }
  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  let allowed: boolean;
  try {
    allowed = await checkRateLimit(
      adminClient,
      `user:${userData.user.id}:push_subscriptions`,
      10,
      3600,
    );
  } catch (error) {
    console.error("Could not check the push-subscription rate limit:", error);
    return jsonResponse(503, { message: "Push notifications are temporarily unavailable." });
  }
  if (!allowed) {
    return jsonResponse(429, {
      message: "You’ve reached the limit for browser notification setup. Please try again later.",
    }, retryAfterSeconds(3600));
  }

  const { error } = await userClient
    .from("push_subscriptions")
    .upsert({
      user_id: userData.user.id,
      endpoint: body.endpoint,
      keys: { p256dh: body.keys.p256dh, auth: body.keys.auth },
    }, { onConflict: "user_id,endpoint" });
  if (error) {
    console.error("Could not save the browser push subscription:", error);
    return jsonResponse(500, { message: "The browser notification subscription could not be saved." });
  }
  return jsonResponse(200, { ok: true });
});
