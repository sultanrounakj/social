import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const allowedActions = new Set([
  "login",
  "view_page",
  "presence_ping",
  "create_post",
  "join_group",
  "request_group_access",
  "logout",
]);

const allowedPages = new Set([
  "Home",
  "Explore",
  "Search",
  "Tea Room",
  "Arcade",
  "Messages",
  "Reels",
  "Groups",
  "Jobs",
  "Articles",
  "Events",
  "Notifications",
  "Saved",
  "Journal",
  "Profile",
]);

const defaultPageForAction: Record<string, string> = {
  create_post: "Home",
  join_group: "Groups",
  request_group_access: "Groups",
};

const jsonResponse = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const maskIpAddress = (address: string | null) => {
  if (!address) return null;
  const value = address.trim().replace(/^\[|\]$/g, "").split("%")[0].toLowerCase();
  const ipv4 = value.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const octets = ipv4.slice(1).map(Number);
    if (octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) return null;
    return `${octets[0]}.${octets[1]}.${octets[2]}.0/24`;
  }

  if (!value.includes(":") || !/^[0-9a-f:]+$/.test(value)) return null;
  const sections = value.split("::");
  if (sections.length > 2) return null;
  const left = sections[0] ? sections[0].split(":").filter(Boolean) : [];
  const right = sections[1] ? sections[1].split(":").filter(Boolean) : [];
  const missingSections = 8 - left.length - right.length;
  if (missingSections < 0 || (sections.length === 1 && missingSections !== 0)) return null;
  const fullAddress = [
    ...left,
    ...Array.from({ length: missingSections }, () => "0"),
    ...right,
  ];
  if (fullAddress.length !== 8 || fullAddress.some((part) => part.length > 4)) return null;
  return `${fullAddress.slice(0, 4).map((part) => part.padStart(4, "0")).join(":")}::/64`;
};

const requestIp = (request: Request) => {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return maskIpAddress(
    request.headers.get("cf-connecting-ip")
      ?? request.headers.get("x-real-ip")
      ?? forwarded
      ?? null,
  );
};

const handleRequest = async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return jsonResponse(405, { message: "Method not allowed." });

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    console.error("User activity logging is missing required Supabase configuration.");
    return jsonResponse(503, { message: "Activity logging is temporarily unavailable." });
  }

  const authorization = request.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) {
    return jsonResponse(401, { message: "Sign in to record activity." });
  }

  const userClient = createClient(supabaseUrl, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: authorization } },
  });
  const { data: userData, error: userError } = await userClient.auth.getUser();
  if (userError || !userData.user) {
    return jsonResponse(401, { message: "Your session is invalid. Please sign in again." });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(400, { message: "Invalid activity event." });
  }
  if (!isRecord(body) || typeof body.action_type !== "string" || !allowedActions.has(body.action_type)) {
    return jsonResponse(400, { message: "Unsupported activity type." });
  }

  const actionType = body.action_type;
  const metadataInput = body.metadata === undefined ? {} : body.metadata;
  if (!isRecord(metadataInput) || Object.keys(metadataInput).some((key) => key !== "page")) {
    return jsonResponse(400, { message: "Only an approved page label can be recorded." });
  }
  const page = metadataInput.page;
  if (page !== undefined && (typeof page !== "string" || !allowedPages.has(page))) {
    return jsonResponse(400, { message: "This page is not eligible for activity tracking." });
  }
  if ((actionType === "view_page" || actionType === "presence_ping") && typeof page !== "string") {
    return jsonResponse(400, { message: "A page label is required for this activity." });
  }

  const safePage = typeof page === "string" ? page : defaultPageForAction[actionType];
  const metadata = safePage ? { page: safePage } : {};
  const serviceClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  if (actionType === "presence_ping") {
    const recentCutoff = new Date(Date.now() - 45_000).toISOString();
    const { data: recentPing, error: rateLimitError } = await serviceClient
      .from("user_activity_logs")
      .select("id")
      .eq("user_id", userData.user.id)
      .eq("action_type", "presence_ping")
      .gte("created_at", recentCutoff)
      .limit(1)
      .maybeSingle();
    if (rateLimitError) {
      console.error("Could not check the activity heartbeat interval:", rateLimitError.message);
      return jsonResponse(503, { message: "Activity logging is temporarily unavailable." });
    }
    if (recentPing) return jsonResponse(200, { logged: false, reason: "heartbeat_throttled" });
  }

  const { error: insertError } = await serviceClient.from("user_activity_logs").insert({
    user_id: userData.user.id,
    action_type: actionType,
    metadata,
    ip_address: requestIp(request),
  });
  if (insertError) {
    console.error("Could not save user activity:", insertError.message);
    return jsonResponse(500, { message: "Activity could not be recorded." });
  }

  return jsonResponse(200, { logged: true });
};

Deno.serve((request) => handleRequest(request).catch((error: unknown) => {
  console.error("Unexpected user activity logging error:", error);
  return jsonResponse(500, { message: "Activity logging failed. Please try again later." });
}));
