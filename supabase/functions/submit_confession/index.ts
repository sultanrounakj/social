import { createClient } from "npm:@supabase/supabase-js@2";
import { containsProfanity } from "../_shared/moderation.ts";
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

const tags = new Set([
  "#CollegeLife",
  "#OfficeDrama",
  "#Relationships",
  "#Friendships",
  "#CityLife",
  "#WorkLife",
  "#Other",
]);

const jsonResponse = (
  status: number,
  body: Record<string, unknown>,
  retryAfter?: number,
) => new Response(JSON.stringify(body), {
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
    console.error("Tea Room is missing required Supabase environment variables.");
    return jsonResponse(503, { message: "Tea Room is temporarily unavailable." });
  }

  const authorization = request.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) {
    return jsonResponse(401, { message: "Sign in with a verified community account to use Tea Room." });
  }

  const userClient = createClient(supabaseUrl, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: authorization } },
  });
  const { data: userData, error: userError } = await userClient.auth.getUser();
  if (userError || !userData.user) {
    return jsonResponse(401, { message: "Sign in with a verified community account to use Tea Room." });
  }

  const [{ data: verified, error: verificationError }, { data: member, error: membershipError }] =
    await Promise.all([
      userClient.rpc("is_verified"),
      userClient.rpc("is_genz_social_member"),
    ]);
  if (verificationError || membershipError) {
    console.error("Could not verify Tea Room access:", verificationError ?? membershipError);
    return jsonResponse(503, { message: "Tea Room access is temporarily unavailable." });
  }
  if (verified !== true || member !== true) {
    return jsonResponse(403, { message: "Please verify your email and community account to use Tea Room." });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(400, { message: "The Tea Room request must be valid JSON." });
  }
  if (!isRecord(body) || (body.action !== "submit" && body.action !== "upvote")) {
    return jsonResponse(400, { message: "Choose a valid Tea Room action." });
  }

  const clientIp = getClientIp(request);
  if (!clientIp) {
    console.error("Tea Room request did not include a trusted client IP.");
    return jsonResponse(503, { message: "Tea Room is temporarily unavailable." });
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  if (body.action === "submit") {
    if (typeof body.collegeOrCityTag !== "string" || !tags.has(body.collegeOrCityTag)) {
      return jsonResponse(400, { message: "Choose one of the available Tea Room topics." });
    }
    if (typeof body.content !== "string") {
      return jsonResponse(400, { message: "Write a confession before you submit it." });
    }
    const content = body.content.trim();
    if (content.length < 10 || content.length > 1200) {
      return jsonResponse(400, { message: "Your confession must be between 10 and 1,200 characters." });
    }
    if (containsProfanity(content)) {
      return jsonResponse(400, { message: "Keep it clean, tea without abuse is sweeter." });
    }

    try {
      const ipFingerprint = await fingerprint(serviceRoleKey, `tea-room-submit:${clientIp}`);
      const allowed = await checkRateLimit(
        adminClient,
        `tea-room:submit:${ipFingerprint}`,
        5,
        86_400,
      );
      if (!allowed) {
        return jsonResponse(
          429,
          { message: "That’s five confessions for today. Come back tomorrow for another spill." },
          retryAfterSeconds(86_400),
        );
      }

      const { data, error } = await adminClient
        .from("confessions")
        .insert({ college_or_city_tag: body.collegeOrCityTag, content })
        .select("id, college_or_city_tag, content, created_at, upvotes")
        .single();
      if (error) {
        console.error("Tea Room confession insert failed:", error.message);
        return jsonResponse(503, { message: "Your confession could not be posted. Please try again." });
      }
      return jsonResponse(201, { confession: data });
    } catch (error) {
      console.error(
        "Tea Room submission failed:",
        error instanceof Error ? error.message : "Unexpected error",
      );
      return jsonResponse(503, { message: "Tea Room is temporarily unavailable." });
    }
  }

  if (typeof body.confessionId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.confessionId)) {
    return jsonResponse(400, { message: "Choose a valid confession to upvote." });
  }

  try {
    const ipFingerprint = await fingerprint(serviceRoleKey, `tea-room-upvote:${clientIp}:${body.confessionId}`);
    const allowed = await checkRateLimit(
      adminClient,
      `tea-room:upvote:${ipFingerprint}`,
      1,
      86_400,
    );
    if (!allowed) {
      return jsonResponse(
        429,
        { message: "You’ve already upvoted this confession today." },
        retryAfterSeconds(86_400),
      );
    }

    const { data, error } = await adminClient.rpc("upvote_confession", {
      p_confession_id: body.confessionId,
    });
    if (error) {
      const notFound = error.code === "P0002";
      if (!notFound) console.error("Tea Room upvote failed:", error.message);
      return jsonResponse(notFound ? 404 : 503, {
        message: notFound ? "That confession is no longer available." : "Your upvote could not be saved. Please try again.",
      });
    }
    if (!Number.isSafeInteger(data) || data < 1) {
      console.error("Tea Room upvote returned an invalid count.");
      return jsonResponse(503, { message: "Your upvote could not be saved. Please try again." });
    }
    return jsonResponse(200, { upvotes: data });
  } catch (error) {
    console.error(
      "Tea Room upvote failed:",
      error instanceof Error ? error.message : "Unexpected error",
    );
    return jsonResponse(503, { message: "Tea Room is temporarily unavailable." });
  }
});
