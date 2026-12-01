import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const bucketName = "user-data-exports";
const pageSize = 500;
const linkLifetimeSeconds = 24 * 60 * 60;

const jsonResponse = (status: number, body: Record<string, unknown>, extraHeaders: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", ...extraHeaders },
  });

type ExportRow = Record<string, unknown>;
type PageResult = {
  data: ExportRow[] | null;
  error: { message: string } | null;
};

const readAllPages = async (
  label: string,
  loadPage: (start: number, end: number) => PromiseLike<PageResult>,
): Promise<ExportRow[]> => {
  const rows: ExportRow[] = [];
  for (let start = 0; ; start += pageSize) {
    const { data, error } = await loadPage(start, start + pageSize - 1);
    if (error) throw new Error(`Could not export ${label}: ${error.message}`);
    const page = data ?? [];
    rows.push(...page);
    if (page.length < pageSize) return rows;
  }
};

const listExportObjects = async (storage: ReturnType<typeof createClient>["storage"], userId: string) => {
  const objects: Array<{ path: string; createdAt: string | null }> = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await storage.from(bucketName).list(userId, { limit: 1000, offset });
    if (error) throw new Error(`Could not inspect previous exports: ${error.message}`);
    const page = data ?? [];
    objects.push(...page.map((object) => ({
      path: `${userId}/${object.name}`,
      createdAt: object.created_at ?? null,
    })));
    if (page.length < 1000) return objects;
  }
};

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
  const resendApiKey = Deno.env.get("RESEND_API_KEY");
  const fromAddress = Deno.env.get("SECURITY_ALERT_FROM");
  const authorization = request.headers.get("Authorization");
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    console.error("Data export is missing Supabase server configuration.");
    return jsonResponse(503, { message: "Data export is not configured." });
  }
  if (!authorization) {
    return jsonResponse(401, { message: "Sign in to request your data export." });
  }

  const userClient = createClient(supabaseUrl, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: authorization } },
  });
  const { data: userData, error: userError } = await userClient.auth.getUser();
  if (userError || !userData.user) {
    return jsonResponse(401, { message: "Your session is invalid. Sign in again." });
  }
  if (!userData.user.email) {
    return jsonResponse(400, { message: "Your account does not have an email address for delivery." });
  }
  if (!resendApiKey || !fromAddress) {
    console.error("Data export email delivery is missing Resend configuration.");
    return jsonResponse(503, { message: "Data export email delivery is not configured." });
  }

  const serviceClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  try {
    const { data: allowed, error: rateLimitError } = await serviceClient.rpc("check_rate_limit", {
      p_key: `user:${userData.user.id}:data_export`,
      p_limit: 2,
      p_window_seconds: 86400,
    });
    if (rateLimitError) throw new Error(`Could not check the export rate limit: ${rateLimitError.message}`);
    if (allowed !== true) {
      return jsonResponse(
        429,
        { message: "You have requested the maximum number of data exports. Please try again tomorrow." },
        { "Retry-After": "86400" },
      );
    }

    const { data: profile, error: profileError } = await serviceClient
      .from("profiles")
      .select("id,role,full_name,email,status,avatar_url,country_code,created_at,username,bio,is_private,ai_mate_gender")
      .eq("id", userData.user.id)
      .is("deleted_at", null)
      .maybeSingle();
    if (profileError) throw new Error(`Could not export your profile: ${profileError.message}`);
    if (!profile) return jsonResponse(404, { message: "Your profile is no longer available." });

    const userId = userData.user.id;
    const [
      posts,
      comments,
      sentMessages,
      savedPosts,
      notifications,
      follows,
      stories,
      storyViews,
      videoPosts,
    ] = await Promise.all([
      readAllPages("posts", (start, end) =>
        serviceClient.from("posts").select("*").eq("author_id", userId).order("created_at").range(start, end)),
      readAllPages("comments", (start, end) =>
        serviceClient.from("post_comments").select("*").eq("user_id", userId).order("created_at").range(start, end)),
      readAllPages("sent direct messages", (start, end) =>
        serviceClient.from("direct_messages").select("*").eq("sender_id", userId).order("created_at").range(start, end)),
      readAllPages("saved posts", (start, end) =>
        serviceClient.from("saved_posts").select("*").eq("user_id", userId).order("saved_at").range(start, end)),
      readAllPages("notifications", (start, end) =>
        serviceClient.from("notifications").select("*").eq("recipient_id", userId).order("created_at").range(start, end)),
      readAllPages("follow relationships", (start, end) =>
        serviceClient
          .from("social_connections")
          .select("*")
          .or(`follower_id.eq.${userId},followee_id.eq.${userId}`)
          .order("created_at")
          .range(start, end)),
      readAllPages("stories", (start, end) =>
        serviceClient.from("stories").select("*").eq("user_id", userId).order("created_at").range(start, end)),
      readAllPages("story views", (start, end) =>
        serviceClient.from("story_views").select("*").eq("viewer_id", userId).order("viewed_at").range(start, end)),
      readAllPages("video posts", (start, end) =>
        serviceClient
          .from("post_videos")
          .select("*,posts!inner(author_id)")
          .eq("posts.author_id", userId)
          .order("created_at")
          .range(start, end)),
    ]);

    const exportData = {
      exportedAt: new Date().toISOString(),
      profile,
      posts,
      comments,
      sentDirectMessages: sentMessages,
      savedPosts,
      notifications,
      follows,
      stories,
      storyViews,
      videoPosts,
      aiMateGender: profile.ai_mate_gender,
      aiMateChatHistoryIncluded: false,
    };
    const exportPath = `${userId}/${crypto.randomUUID()}.json`;
    const { error: uploadError } = await serviceClient.storage
      .from(bucketName)
      .upload(exportPath, JSON.stringify(exportData), {
        contentType: "application/json",
        cacheControl: "0",
        upsert: false,
      });
    if (uploadError) throw new Error(`Could not save your export: ${uploadError.message}`);

    const { data: signedUrl, error: signedUrlError } = await serviceClient.storage
      .from(bucketName)
      .createSignedUrl(exportPath, linkLifetimeSeconds, { download: "iconi-data-export.json" });
    if (signedUrlError || !signedUrl?.signedUrl) {
      const { error: cleanupError } = await serviceClient.storage.from(bucketName).remove([exportPath]);
      if (cleanupError) console.error("Could not remove an export after signed-link creation failed:", cleanupError.message);
      throw new Error(`Could not create a secure download link${signedUrlError ? `: ${signedUrlError.message}` : "."}`);
    }

    let emailResponse: Response;
    try {
      const escapedLink = signedUrl.signedUrl.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
      emailResponse = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${resendApiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: fromAddress,
          to: [userData.user.email],
          subject: "Your iConi data export",
          text: `Your iConi data export is ready. Download it within 24 hours: ${signedUrl.signedUrl}\n\nIf you did not request this, you can ignore this email.`,
          html: `<p>Your iConi data export is ready.</p><p><a href="${escapedLink}">Download your data</a>. This link expires in 24 hours.</p><p>If you did not request this, you can ignore this email.</p>`,
        }),
      });
    } catch (error) {
      const { error: cleanupError } = await serviceClient.storage.from(bucketName).remove([exportPath]);
      if (cleanupError) console.error("Could not remove an export after email delivery failed:", cleanupError.message);
      console.error("Data export email provider could not be reached:", error instanceof Error ? error.message : "Unexpected network error");
      return jsonResponse(503, { message: "Your export was created, but the email could not be sent. Please try again." });
    }
    if (!emailResponse.ok) {
      const { error: cleanupError } = await serviceClient.storage.from(bucketName).remove([exportPath]);
      if (cleanupError) console.error("Could not remove an export after email delivery failed:", cleanupError.message);
      console.error("Data export email provider returned HTTP", emailResponse.status);
      return jsonResponse(503, { message: "Your export was created, but the email could not be sent. Please try again." });
    }

    try {
      const previousExports = await listExportObjects(serviceClient.storage, userId);
      const cleanupAgeMs = linkLifetimeSeconds * 1000 + 5 * 60 * 1000;
      const oldPaths = previousExports.flatMap((object) => {
        const createdAt = object.createdAt ? Date.parse(object.createdAt) : Number.NaN;
        return object.path !== exportPath
          && Number.isFinite(createdAt)
          && Date.now() - createdAt > cleanupAgeMs
          ? [object.path]
          : [];
      });
      for (let start = 0; start < oldPaths.length; start += 100) {
        const { error } = await serviceClient.storage.from(bucketName).remove(oldPaths.slice(start, start + 100));
        if (error) throw new Error(error.message);
      }
    } catch (error) {
      console.error("A prior private data export could not be removed:", error instanceof Error ? error.message : "Unexpected storage error");
    }

    return jsonResponse(200, { message: "Your data export link has been emailed to your account address." });
  } catch (error) {
    console.error("Data export failed:", error instanceof Error ? error.message : "Unexpected server error");
    return jsonResponse(500, { message: "Your data export could not be completed. Please try again." });
  }
});
