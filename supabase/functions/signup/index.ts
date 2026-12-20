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
    return jsonResponse(400, { message: "The sign-up request is not valid JSON." });
  }
  if (!isRecord(body)) {
    return jsonResponse(400, { message: "The sign-up request must be a JSON object." });
  }
  if (typeof body.fullName !== "string" || !body.fullName.trim()) {
    return jsonResponse(400, { message: "Enter your name to create an account." });
  }
  if (typeof body.username !== "string" || !body.username.trim()) {
    return jsonResponse(400, { message: "Choose a username to create an account." });
  }
  if (typeof body.email !== "string" || !body.email.trim()) {
    return jsonResponse(400, { message: "Enter your email address to create an account." });
  }
  if (typeof body.password !== "string" || !body.password) {
    return jsonResponse(400, { message: "Enter a password to create an account." });
  }
  if (body.adultConfirmed !== true) {
    return jsonResponse(400, { message: "You must confirm that you are 18 or older to create an account." });
  }
  if (typeof body.privateProfile !== "boolean") {
    return jsonResponse(400, { message: "Your profile privacy choice is missing. Please try again." });
  }
  if (!Array.isArray(body.interests)) {
    return jsonResponse(400, { message: "Your interests must be sent as a list. Please choose them again." });
  }
  if (typeof body.emailRedirectTo !== "string" || !body.emailRedirectTo) {
    return jsonResponse(400, { message: "The email confirmation link is missing. Please refresh and try again." });
  }
  if (
    body.referralCode !== undefined
    && body.referralCode !== null
    && typeof body.referralCode !== "string"
  ) {
    return jsonResponse(400, { message: "The invite code is not valid." });
  }
  if (
    body.source !== undefined
    && body.source !== "web"
    && body.source !== "apk"
  ) {
    return jsonResponse(400, { message: "The sign-up source is not valid." });
  }

  const fullName = body.fullName.trim();
  const username = body.username.trim().toLowerCase();
  const email = body.email.trim().toLowerCase();
  const password = body.password;
  const interests = body.interests;
  const referralCode = typeof body.referralCode === "string"
    ? body.referralCode.trim().toUpperCase()
    : "";
  const source = body.source === "apk" ? "apk" : "web";
  if (fullName.length < 2 || fullName.length > 80) {
    return jsonResponse(400, { message: "Your name must be between 2 and 80 characters." });
  }
  if (!/^[a-z0-9_]{3,20}$/.test(username)) {
    return jsonResponse(400, { message: "Your username must be 3–20 letters, numbers, or underscores." });
  }
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return jsonResponse(400, { message: "Enter a valid email address." });
  }
  if (password.length < 8) {
    return jsonResponse(400, { message: "Your password must be at least 8 characters." });
  }
  if (password.length > 256) {
    return jsonResponse(400, { message: "Your password must be no more than 256 characters." });
  }
  if (referralCode && !/^[A-Z0-9_-]{3,20}$/.test(referralCode)) {
    return jsonResponse(400, { message: "The invite code must be 3–20 letters, numbers, underscores, or hyphens." });
  }
  if (interests.length > 5) {
    return jsonResponse(400, { message: "Choose no more than five interests." });
  }
  if (
    interests.some(
      (interest) => typeof interest !== "string" || !interest.trim() || interest.length > 40,
    )
  ) {
    return jsonResponse(400, { message: "One or more selected interests are not valid. Please choose them again." });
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
          age_18_confirmed: true,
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

    let referralTrackingUnavailable = false;
    if (data.user && data.user.identities?.length !== 0 && referralCode) {
      const { error: referralError } = await adminClient.rpc("create_referral_for_signup", {
        p_referee_id: data.user.id,
        p_referral_code: referralCode,
        p_source: source,
      });
      if (referralError) {
        console.error("Could not record signup referral attribution:", referralError.message);
        referralTrackingUnavailable = true;
      }
    }

    return jsonResponse(200, {
      user: data.user,
      session: data.session,
      referralTrackingUnavailable,
    });
  } catch (error) {
    console.error(
      "Sign-up failed:",
      error instanceof Error ? error.message : "Unexpected error",
    );
    return jsonResponse(503, { message: "Sign-up is temporarily unavailable." });
  }
});
