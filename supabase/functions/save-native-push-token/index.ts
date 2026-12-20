import { createClient } from "npm:@supabase/supabase-js@2";
import { checkRateLimit, retryAfterSeconds } from "../_shared/rate-limit.ts";

const allowedOrigins = new Set([
  "https://tejoc.com",
  "https://www.tejoc.com",
  "http://localhost",
  "https://localhost",
  "capacitor://localhost",
]);

const isAllowedOrigin = (origin: string): boolean => {
  if (allowedOrigins.has(origin)) return true;
  try {
    const url = new URL(origin);
    return url.protocol === "http:"
      && (url.hostname === "localhost" || url.hostname === "127.0.0.1");
  } catch {
    return false;
  }
};

const jsonResponse = (
  status: number,
  body: Record<string, unknown>,
  origin: string | null,
  retryAfter?: number,
) => {
  const allowedOrigin = origin && isAllowedOrigin(origin) ? origin : "https://tejoc.com";
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Access-Control-Allow-Origin": allowedOrigin,
      "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Vary": "Origin",
      "Content-Type": "application/json",
      ...(retryAfter === undefined ? {} : { "Retry-After": String(retryAfter) }),
    },
  });
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

Deno.serve(async (request) => {
  const origin = request.headers.get("origin");
  if (request.method === "OPTIONS") {
    return new Response("ok", {
      headers: {
        "Access-Control-Allow-Origin": origin && isAllowedOrigin(origin) ? origin : "https://tejoc.com",
        "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Vary": "Origin",
      },
    });
  }
  if (request.method !== "POST") {
    return jsonResponse(405, { message: "Method not allowed." }, origin);
  }
  if (origin && !isAllowedOrigin(origin)) {
    return jsonResponse(403, { message: "This app origin is not allowed." }, origin);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const authorization = request.headers.get("Authorization");
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    console.error("Native push token handling is missing Supabase configuration.");
    return jsonResponse(503, { message: "Native notifications are temporarily unavailable." }, origin);
  }
  if (!authorization?.startsWith("Bearer ")) {
    return jsonResponse(401, { message: "Sign in to manage native notifications." }, origin);
  }

  const userClient = createClient(supabaseUrl, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: authorization } },
  });
  const { data: userData, error: userError } = await userClient.auth.getUser();
  if (userError || !userData.user) {
    return jsonResponse(401, { message: "Your session is invalid. Sign in again." }, origin);
  }
  const { data: verified, error: verificationError } = await userClient.rpc("is_verified");
  if (verificationError) {
    console.error("Could not verify native push eligibility:", verificationError);
    return jsonResponse(503, { message: "Native notifications are temporarily unavailable." }, origin);
  }
  if (verified !== true) {
    return jsonResponse(403, { message: "Verify your email before enabling native notifications." }, origin);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(400, { message: "Invalid native push token request." }, origin);
  }
  if (!isRecord(body) || (body.action !== "save" && body.action !== "remove")) {
    return jsonResponse(400, { message: "Invalid native push token request." }, origin);
  }
  if (
    typeof body.token !== "string"
    || body.token.length < 20
    || body.token.length > 4096
    || /[\u0000-\u0020]/.test(body.token)
  ) {
    return jsonResponse(400, { message: "The device returned an invalid notification token." }, origin);
  }

  const serviceClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  if (body.action === "remove") {
    const { error } = await serviceClient
      .from("native_push_tokens")
      .delete()
      .eq("user_id", userData.user.id)
      .eq("token", body.token);
    if (error) {
      console.error("Could not remove a native push token:", error);
      return jsonResponse(500, { message: "Native notifications could not be disabled." }, origin);
    }
    return jsonResponse(200, { ok: true }, origin);
  }

  let allowed: boolean;
  try {
    allowed = await checkRateLimit(
      serviceClient,
      `user:${userData.user.id}:native_push_tokens`,
      10,
      3600,
    );
  } catch (error) {
    console.error("Could not check the native push token rate limit:", error);
    return jsonResponse(503, { message: "Native notifications are temporarily unavailable." }, origin);
  }
  if (!allowed) {
    return jsonResponse(429, {
      message: "You’ve reached the limit for native notification setup. Please try again later.",
    }, origin, retryAfterSeconds(3600));
  }

  const { error } = await serviceClient
    .from("native_push_tokens")
    .upsert({
      token: body.token,
      user_id: userData.user.id,
      updated_at: new Date().toISOString(),
    }, { onConflict: "token" });
  if (error) {
    console.error("Could not save a native push token:", error);
    return jsonResponse(500, { message: "Native notifications could not be enabled." }, origin);
  }
  return jsonResponse(200, { ok: true }, origin);
});
