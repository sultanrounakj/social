import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const imagePageSize = 500;
const imageRemovalBatchSize = 100;

const jsonResponse = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

type ImageRow = { image_path: string | null };
type StoryMediaRow = { media_url: string };
type VideoMediaRow = { url: string; thumbnail_url: string };
type ImagePageResult = {
  data: ImageRow[] | null;
  error: { message: string } | null;
};
type StoryMediaPageResult = {
  data: StoryMediaRow[] | null;
  error: { message: string } | null;
};
type VideoMediaPageResult = {
  data: VideoMediaRow[] | null;
  error: { message: string } | null;
};

const readImagePaths = async (
  loadPage: (start: number, end: number) => PromiseLike<ImagePageResult>,
): Promise<string[]> => {
  const paths: string[] = [];
  for (let start = 0; ; start += imagePageSize) {
    const { data, error } = await loadPage(start, start + imagePageSize - 1);
    if (error) throw new Error(`Could not find your post images: ${error.message}`);
    const page = data ?? [];
    paths.push(...page.flatMap((row) => row.image_path ? [row.image_path] : []));
    if (page.length < imagePageSize) return paths;
  }
};

const readStoryMediaPaths = async (
  loadPage: (start: number, end: number) => PromiseLike<StoryMediaPageResult>,
): Promise<string[]> => {
  const paths: string[] = [];
  for (let start = 0; ; start += imagePageSize) {
    const { data, error } = await loadPage(start, start + imagePageSize - 1);
    if (error) throw new Error(`Could not find your stories: ${error.message}`);
    const page = data ?? [];
    paths.push(...page.map((row) => row.media_url));
    if (page.length < imagePageSize) return paths;
  }
};

const readVideoMediaPaths = async (
  loadPage: (start: number, end: number) => PromiseLike<VideoMediaPageResult>,
): Promise<VideoMediaRow[]> => {
  const media: VideoMediaRow[] = [];
  for (let start = 0; ; start += imagePageSize) {
    const { data, error } = await loadPage(start, start + imagePageSize - 1);
    if (error) throw new Error(`Could not find your video posts: ${error.message}`);
    const page = data ?? [];
    media.push(...page);
    if (page.length < imagePageSize) return media;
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
  const authorization = request.headers.get("Authorization");
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    console.error("Account deletion is missing Supabase server configuration.");
    return jsonResponse(503, { message: "Account deletion is not configured." });
  }
  if (!authorization) {
    return jsonResponse(401, { message: "Sign in to delete your account." });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(400, { message: "Enter your username to confirm account deletion." });
  }
  if (typeof body !== "object" || body === null || !("username" in body) || typeof body.username !== "string") {
    return jsonResponse(400, { message: "Enter your username to confirm account deletion." });
  }
  const confirmedUsername = body.username.trim().replace(/^@/, "").toLocaleLowerCase("en");
  if (!confirmedUsername || confirmedUsername.length > 50) {
    return jsonResponse(400, { message: "Enter your username to confirm account deletion." });
  }

  const userClient = createClient(supabaseUrl, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: authorization } },
  });
  const { data: userData, error: userError } = await userClient.auth.getUser();
  if (userError || !userData.user) {
    return jsonResponse(401, { message: "Your session is invalid. Sign in again." });
  }

  const serviceClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  try {
    const { data: profile, error: profileError } = await serviceClient
      .from("profiles")
      .select("username,is_admin,role")
      .eq("id", userData.user.id)
      .maybeSingle();
    if (profileError) throw new Error(`Could not verify the account: ${profileError.message}`);

    const storedUsername = profile?.username ?? userData.user.user_metadata?.username;
    if (typeof storedUsername !== "string" || storedUsername.trim().toLocaleLowerCase("en") !== confirmedUsername) {
      return jsonResponse(400, { message: "The username does not match this account." });
    }
    if (profile?.is_admin === true || profile?.role === "admin" || profile?.role === "super_admin") {
      return jsonResponse(403, { message: "Administrator accounts require a separate deletion process." });
    }

    const imagePaths = await readImagePaths((start, end) =>
      serviceClient
        .from("posts")
        .select("image_path")
        .eq("author_id", userData.user.id)
        .not("image_path", "is", null)
        .range(start, end));
    for (let start = 0; start < imagePaths.length; start += imageRemovalBatchSize) {
      const { error } = await serviceClient.storage
        .from("post-images")
        .remove(imagePaths.slice(start, start + imageRemovalBatchSize));
      if (error) {
        console.error("Post images could not be removed during account deletion:", error.message);
        return jsonResponse(502, { message: "Your post images could not all be removed. No account data was deleted; please try again." });
      }
    }

    const storyMediaPaths = await readStoryMediaPaths((start, end) =>
      serviceClient
        .from("stories")
        .select("media_url")
        .eq("user_id", userData.user.id)
        .range(start, end));
    const storyPathPattern = new RegExp(
      `^${userData.user.id}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.(jpg|png|webp)$`,
      "i",
    );
    if (storyMediaPaths.some((path) => !storyPathPattern.test(path))) {
      console.error("Account deletion found an invalid Story media path.");
      return jsonResponse(500, {
        message: "Your Story media could not be safely removed. No account data was deleted; please contact support.",
      });
    }
    for (let start = 0; start < storyMediaPaths.length; start += imageRemovalBatchSize) {
      const { error } = await serviceClient.storage
        .from("stories")
        .remove(storyMediaPaths.slice(start, start + imageRemovalBatchSize));
      if (error) {
        console.error("Story media could not be removed during account deletion:", error.message);
        return jsonResponse(502, {
          message: "Your story media could not all be removed. No account data was deleted; please try again.",
        });
      }
    }

    const videoMedia = await readVideoMediaPaths((start, end) =>
      serviceClient
        .from("post_videos")
        .select("url,thumbnail_url,posts!inner(author_id)")
        .eq("posts.author_id", userData.user.id)
        .range(start, end));
    const videoPathPattern = new RegExp(
      `^${userData.user.id}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.(mp4|webm)$`,
      "i",
    );
    const videoThumbnailPattern = new RegExp(
      `^${userData.user.id}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.jpg$`,
      "i",
    );
    if (videoMedia.some((media) =>
      !videoPathPattern.test(media.url) || !videoThumbnailPattern.test(media.thumbnail_url)
    )) {
      console.error("Account deletion found an invalid video media path.");
      return jsonResponse(500, {
        message: "Your video media could not be safely removed. No account data was deleted; please contact support.",
      });
    }
    for (let start = 0; start < videoMedia.length; start += imageRemovalBatchSize) {
      const batch = videoMedia.slice(start, start + imageRemovalBatchSize);
      const [videoRemoval, thumbnailRemoval] = await Promise.all([
        serviceClient.storage.from("post-videos").remove(batch.map((media) => media.url)),
        serviceClient.storage
          .from("post-video-thumbnails")
          .remove(batch.map((media) => media.thumbnail_url)),
      ]);
      if (videoRemoval.error || thumbnailRemoval.error) {
        console.error("Video media could not be removed during account deletion:", {
          videoError: videoRemoval.error,
          thumbnailError: thumbnailRemoval.error,
        });
        return jsonResponse(502, {
          message: "Your video media could not all be removed. No account data was deleted; please try again.",
        });
      }
    }

    const { error: prepareError } = await serviceClient.rpc("prepare_social_account_deletion", {
      p_user_id: userData.user.id,
    });
    if (prepareError) {
      console.error("Account data could not be prepared for deletion:", prepareError.message);
      return jsonResponse(500, { message: "Your account data could not be prepared for deletion. Please try again." });
    }

    const { error: deleteError } = await serviceClient.auth.admin.deleteUser(userData.user.id);
    if (deleteError) {
      console.error("The Auth account could not be deleted after its social data was scrubbed:", deleteError.message);
      return jsonResponse(502, {
        message: "Your social data was scrubbed, but your sign-in account could not be removed. Please retry account deletion.",
      });
    }

    return jsonResponse(200, { message: "Your iConi account and associated data have been deleted." });
  } catch (error) {
    console.error("Account deletion failed:", error instanceof Error ? error.message : "Unexpected server error");
    return jsonResponse(500, { message: "Account deletion could not be completed. Please try again." });
  }
});
