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
    console.error("Sign-up is missing required Supabase environment variables.");
    return jsonResponse(503, { message: "Sign-up is not configured." });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(400, { message: "Invalid sign-up request." });
  }
  if (
    !isRecord(body)
    || typeof body.fullName !== "string"
    || typeof body.username !== "string"
    || typeof body.email !== "string"
    || typeof body.password !== "string"
    || typeof body.privateProfile !== "boolean"
    || !Array.isArray(body.interests)
    || typeof body.emailRedirectTo !== "string"
  ) {
    return jsonResponse(400, { message: "Complete the required account details." });
  }

  const fullName = body.fullName.trim();
  const username = body.username.trim().toLowerCase();
  const email = body.email.trim().toLowerCase();
  const password = body.password;
  const interests = body.interests;
  if (
    fullName.length < 2
    || fullName.length > 80
    || !/^[a-z0-9_]{3,20}$/.test(username)
    || email.length > 254
    || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    || password.length < 8
    || password.length > 256
    || interests.length > 5
    || interests.some((interest) => typeof interest !== "string" || interest.length > 40)
  ) {
    return jsonResponse(400, { message: "One or more account details are invalid." });
  }

  const origin = request.headers.get("origin");
  let redirectUrl: URL;
  try {
    redirectUrl = new URL(body.emailRedirectTo);
  } catch {
    return jsonResponse(400, { message: "Invalid email confirmation redirect." });
  }
  if (!origin || redirectUrl.origin !== origin || redirectUrl.pathname !== "/login") {
    return jsonResponse(400, { message: "Invalid email confirmation redirect." });
  }

  const clientIp = getClientIp(request);
  if (!clientIp) {
    console.error("Sign-up request did not include a trusted client IP.");
    return jsonResponse(503, { message: "Sign-up is temporarily unavailable." });
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  try {
    const ipFingerprint = await fingerprint(serviceRoleKey, `signup-ip:${clientIp}`);
    const allowed = await checkRateLimit(adminClient, `signup:ip:${ipFingerprint}`, 5, 3600);
    if (!allowed) {
      const retryAfter = retryAfterSeconds(3600);
      return jsonResponse(429, {
        message: "Too many sign-up requests from this network. Please try again later.",
      }, retryAfter);
    }

    const authClient = createClient(supabaseUrl, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data, error } = await authClient.auth.signUp({
      email,
      password,
      options: {
        emailRedirectTo: redirectUrl.href,
        data: {
          full_name: fullName,
          display_name: fullName,
          handle: username,
          username,
          interests,
          private_profile: body.privateProfile,
          onboarding_complete: true,
        },
      },
    });
    if (error) {
      if (error.message.includes("profiles_username_ci_unique")) {
        return jsonResponse(409, { message: "That username is already taken." });
      }
      return jsonResponse(400, { message: error.message });
    }
    return jsonResponse(200, { user: data.user, session: data.session });
  } catch (error) {
    console.error(
      "Sign-up failed:",
      error instanceof Error ? error.message : "Unexpected error",
    );
    return jsonResponse(503, { message: "Sign-up is temporarily unavailable." });
  }
});
