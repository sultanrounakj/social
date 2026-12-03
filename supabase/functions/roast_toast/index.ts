import { createClient } from "npm:@supabase/supabase-js@2";
import { containsProfanity } from "../_shared/moderation.ts";
import { checkRateLimit, retryAfterSeconds } from "../_shared/rate-limit.ts";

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
    console.error("Roast & Toast is missing required Supabase environment variables.");
    return jsonResponse(503, { message: "Roast & Toast is temporarily unavailable." });
  }

  const authorization = request.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) {
    return jsonResponse(401, { message: "Sign in with a verified community account to use Roast & Toast." });
  }

  const userClient = createClient(supabaseUrl, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: authorization } },
  });
  const { data: userData, error: userError } = await userClient.auth.getUser();
  if (userError || !userData.user) {
    return jsonResponse(401, { message: "Sign in with a verified community account to use Roast & Toast." });
  }

  const [{ data: verified, error: verificationError }, { data: member, error: membershipError }] =
    await Promise.all([
      userClient.rpc("is_verified"),
      userClient.rpc("is_genz_social_member"),
    ]);
  if (verificationError || membershipError) {
    console.error("Could not verify Roast & Toast access:", verificationError ?? membershipError);
    return jsonResponse(503, { message: "Roast & Toast access is temporarily unavailable." });
  }
  if (verified !== true || member !== true) {
    return jsonResponse(403, { message: "Please verify your email and community account to use Roast & Toast." });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(400, { message: "The Roast & Toast request must be valid JSON." });
  }
  if (!isRecord(body) || typeof body.action !== "string") {
    return jsonResponse(400, { message: "Choose a valid Roast & Toast action." });
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  if (body.action === "opt_in") {
    if (typeof body.optedIn !== "boolean") {
      return jsonResponse(400, { message: "Choose whether you want to appear on the Roast Board." });
    }

    const operation = body.optedIn
      ? adminClient.from("roast_toast_opt_ins").upsert({
        user_id: userData.user.id,
        opted_in: true,
        updated_at: new Date().toISOString(),
      })
      : adminClient.from("roast_toast_opt_ins").delete().eq("user_id", userData.user.id);
    const { error } = await operation;
    if (error) {
      console.error("Could not update Roast Board opt-in:", error.message);
      return jsonResponse(503, { message: "Your Roast Board preference could not be saved." });
    }
    return jsonResponse(200, { optedIn: body.optedIn });
  }

  if (body.action === "board") {
    const [{ data: board, error: boardError }, { data: ownOptIn, error: optInError }] = await Promise.all([
      userClient.rpc("list_roast_toast_board"),
      adminClient
        .from("roast_toast_opt_ins")
        .select("user_id")
        .eq("user_id", userData.user.id)
        .maybeSingle(),
    ]);
    if (boardError || optInError) {
      console.error("Could not load the Roast Board:", boardError ?? optInError);
      return jsonResponse(503, { message: "The Roast Board could not be loaded. Please try again." });
    }
    return jsonResponse(200, { board, optedIn: Boolean(ownOptIn) });
  }

  if (body.action !== "submit") {
    return jsonResponse(400, { message: "Choose a valid Roast & Toast action." });
  }
  if (
    typeof body.targetUserId !== "string"
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.targetUserId)
  ) {
    return jsonResponse(400, { message: "Choose someone from today’s Roast Board." });
  }
  if (body.type !== "roast" && body.type !== "toast") {
    return jsonResponse(400, { message: "Choose Roast or Toast." });
  }
  if (body.targetUserId === userData.user.id) {
    return jsonResponse(400, { message: "You can’t roast or toast yourself." });
  }
  if (typeof body.text !== "string") {
    return jsonResponse(400, { message: "Write a short message before you send it." });
  }
  const text = body.text.trim();
  const textLength = Array.from(text).length;
  if (textLength < 1 || textLength > 100) {
    return jsonResponse(400, { message: "Keep your message between 1 and 100 characters." });
  }
  if (containsProfanity(text)) {
    return jsonResponse(400, { message: "Keep it playful—no abusive language." });
  }

  const { data: board, error: boardError } = await userClient.rpc("list_roast_toast_board");
  if (boardError) {
    console.error("Could not verify Roast Board eligibility:", boardError.message);
    return jsonResponse(503, { message: "Today’s Roast Board could not be checked. Please try again." });
  }
  if (!Array.isArray(board) || !board.some((entry) => isRecord(entry) && entry.target_user_id === body.targetUserId)) {
    return jsonResponse(403, { message: "That person is not on today’s Roast Board." });
  }

  try {
    const allowed = await checkRateLimit(
      adminClient,
      `user:${userData.user.id}:roast-toast`,
      30,
      86_400,
    );
    if (!allowed) {
      return jsonResponse(
        429,
        { message: "You’ve reached today’s Roast & Toast limit. Come back tomorrow for more." },
        retryAfterSeconds(86_400),
      );
    }

    const { data: event, error: insertError } = await adminClient
      .from("roast_toast_events")
      .insert({
        target_user_id: body.targetUserId,
        sender_id: userData.user.id,
        type: body.type,
        text,
      })
      .select("id, target_user_id, sender_id, type, text, created_at")
      .single();
    if (insertError) {
      console.error("Could not create Roast & Toast event:", insertError.message);
      return jsonResponse(503, { message: "Your message could not be sent. Please try again." });
    }
    return jsonResponse(201, { event });
  } catch (error) {
    console.error(
      "Roast & Toast submission failed:",
      error instanceof Error ? error.message : "Unexpected error",
    );
    return jsonResponse(503, { message: "Roast & Toast is temporarily unavailable." });
  }
});
