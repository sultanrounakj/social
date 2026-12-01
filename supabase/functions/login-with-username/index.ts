import { createClient } from "npm:@supabase/supabase-js@2";
import {
  checkRateLimit,
  fingerprint,
  getClientIp,
  retryAfterSeconds,
} from "../_shared/rate-limit.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const jsonResponse = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (request.method !== "POST") {
    return jsonResponse(405, { message: "Method not allowed." });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    console.error("Username login is missing required Supabase environment variables.");
    return jsonResponse(503, { message: "Username login is not configured." });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(400, { message: "Invalid login request." });
  }

  if (
    typeof body !== "object" ||
    body === null ||
    (!("identifier" in body) && !("username" in body)) ||
    !("password" in body) ||
    (("identifier" in body) && typeof body.identifier !== "string") ||
    (("username" in body) && typeof body.username !== "string") ||
    typeof body.password !== "string"
  ) {
    return jsonResponse(400, { message: "Enter an email or username and password." });
  }

  const identifier = ("identifier" in body ? body.identifier : body.username).trim();
  const password = body.password;
  const isEmail = identifier.includes("@") && !identifier.startsWith("@");
  const normalizedIdentifier = isEmail
    ? identifier.toLowerCase()
    : identifier.replace(/^@/, "").toLowerCase();
  if (
    (isEmail
      ? normalizedIdentifier.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedIdentifier)
      : !/^[a-z0-9_]{3,20}$/.test(normalizedIdentifier))
    || password.length === 0
    || password.length > 256
  ) {
    return jsonResponse(400, { message: "Enter a valid email or username and password." });
  }

  const clientIp = getClientIp(request);
  if (!clientIp) {
    console.error("Username login request did not include a trusted client IP.");
    return jsonResponse(503, { message: "Login is temporarily unavailable." });
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  try {
    const [ipFingerprint, identifierFingerprint] = await Promise.all([
      fingerprint(serviceRoleKey, `login-ip:${clientIp}`),
      fingerprint(serviceRoleKey, `login-identifier:${normalizedIdentifier}`),
    ]);
    const ipAllowed = await checkRateLimit(adminClient, `login:ip:${ipFingerprint}`, 30, 900);
    if (!ipAllowed) {
      const retryAfter = retryAfterSeconds(900);
      return new Response(JSON.stringify({
        message: "Too many login attempts. Please wait before trying again.",
      }), {
        status: 429,
        headers: { ...corsHeaders, "Content-Type": "application/json", "Retry-After": String(retryAfter) },
      });
    }
    const identifierAllowed = await checkRateLimit(
      adminClient,
      `login:identifier:${identifierFingerprint}`,
      5,
      900,
    );
    if (!identifierAllowed) {
      const retryAfter = retryAfterSeconds(900);
      return new Response(JSON.stringify({
        message: "Too many login attempts. Please wait before trying again.",
      }), {
        status: 429,
        headers: { ...corsHeaders, "Content-Type": "application/json", "Retry-After": String(retryAfter) },
      });
    }

    let email = normalizedIdentifier;
    if (!isEmail) {
      const { data: profile, error: profileError } = await adminClient
        .from("profiles")
        .select("email")
        .eq("username", normalizedIdentifier)
        .maybeSingle();
      if (profileError) {
        console.error("Username lookup failed:", profileError.message);
        return jsonResponse(503, { message: "Login is temporarily unavailable." });
      }
      if (!profile?.email) {
        return jsonResponse(401, { message: "Invalid email or password." });
      }
      email = profile.email;
    }

    const authClient = createClient(supabaseUrl, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data, error } = await authClient.auth.signInWithPassword({
      email,
      password,
    });
    if (error || !data.session) {
      return jsonResponse(401, { message: "Invalid email or username, or password." });
    }

    return jsonResponse(200, { session: data.session });
  } catch (error) {
    console.error(
      "Login failed:",
      error instanceof Error ? error.message : "Unexpected error",
    );
    return jsonResponse(503, { message: "Login is temporarily unavailable." });
  }
});
