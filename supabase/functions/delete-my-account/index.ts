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
    const removeOwnedObjects = async (bucket: string, paths: string[]) => {
      const uniquePaths = [...new Set(paths)];
      let removedCount = 0;
      for (let start = 0; start < uniquePaths.length; start += imageRemovalBatchSize) {
        const { data, error } = await serviceClient.storage
          .from(bucket)
          .remove(uniquePaths.slice(start, start + imageRemovalBatchSize));
        if (error) throw new Error(`Could not remove ${bucket} objects: ${error.message}`);
        removedCount += data?.length ?? 0;
      }
      if (uniquePaths.length > 0) {
        const { error } = await serviceClient.from("system_logs").insert({
          event_name: "account_storage_removed",
          details: { bucket, object_count: removedCount, requested_count: uniquePaths.length },
        });
        if (error) throw new Error(`Could not log removal of ${bucket} objects: ${error.message}`);
      }
    };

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
    const allImagePaths = new Set(imagePaths);
    for (let start = 0; ; start += imagePageSize) {
      const { data, error } = await serviceClient
        .from("post_images")
        .select("image_path,posts!inner(author_id)")
        .eq("posts.author_id", userData.user.id)
        .range(start, start + imagePageSize - 1);
      if (error) throw new Error(`Could not find carousel images: ${error.message}`);
      const page = data ?? [];
      for (const row of page) {
        if (typeof row.image_path !== "string") {
          throw new Error("An account post contains an invalid carousel image path.");
        }
        allImagePaths.add(row.image_path);
      }
      if (page.length < imagePageSize) break;
    }
    const imagePathPattern = new RegExp(
      `^${userData.user.id}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.(jpg|png|webp)$`,
      "i",
    );
    if ([...allImagePaths].some((path) => !imagePathPattern.test(path))) {
      throw new Error("Account deletion found an invalid post image path.");
    }

    const storyMediaPaths = await readStoryMediaPaths((start, end) =>
      serviceClient
        .from("stories")
        .select("media_url")
        .eq("user_id", userData.user.id)
        .range(start, end));
    const storyPathPattern = new RegExp(
      `^${userData.user.id}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.(jpg|png|webp|mp4|webm|mov)$`,
      "i",
    );
    if (storyMediaPaths.some((path) => !storyPathPattern.test(path))) {
      throw new Error("Account deletion found an invalid Story media path.");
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
      throw new Error("Account deletion found an invalid video media path.");
    }

    const resumePaths = new Set<string>();
    for (let start = 0; ; start += imagePageSize) {
      const { data, error } = await serviceClient
        .from("resumes")
        .select("url")
        .eq("user_id", userData.user.id)
        .range(start, start + imagePageSize - 1);
      if (error) throw new Error(`Could not find managed resumes: ${error.message}`);
      const page = data ?? [];
      for (const row of page) {
        if (typeof row.url !== "string") throw new Error("An account resume has an invalid storage path.");
        resumePaths.add(row.url);
      }
      if (page.length < imagePageSize) break;
    }

    for (let start = 0; ; start += imagePageSize) {
      const { data, error } = await serviceClient
        .from("job_applications")
        .select("resume_url,job_id")
        .eq("applicant_id", userData.user.id)
        .range(start, start + imagePageSize - 1);
      if (error) throw new Error(`Could not find application resumes: ${error.message}`);
      const page = data ?? [];
      for (const row of page) {
        if (typeof row.resume_url !== "string" || typeof row.job_id !== "string") {
          throw new Error("A job application has an invalid resume path.");
        }
        resumePaths.add(row.resume_url);
      }
      if (page.length < imagePageSize) break;
    }
    const managedResumePattern = new RegExp(
      `^${userData.user.id}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.(pdf|doc|docx)$`,
      "i",
    );
    const applicationResumePattern = new RegExp(
      `^${userData.user.id}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.(pdf|doc|docx)$`,
      "i",
    );
    if ([...resumePaths].some((path) => !managedResumePattern.test(path) && !applicationResumePattern.test(path))) {
      throw new Error("Account deletion found an invalid resume path.");
    }

    const articleCoverPaths: string[] = [];
    for (let start = 0; ; start += imagePageSize) {
      const { data, error } = await serviceClient
        .from("articles")
        .select("cover_url")
        .eq("author_id", userData.user.id)
        .not("cover_url", "is", null)
        .range(start, start + imagePageSize - 1);
      if (error) throw new Error(`Could not find article covers: ${error.message}`);
      const page = data ?? [];
      for (const row of page) {
        if (typeof row.cover_url !== "string") throw new Error("An article cover has an invalid storage path.");
        articleCoverPaths.push(row.cover_url);
      }
      if (page.length < imagePageSize) break;
    }
    const articleCoverPattern = new RegExp(
      `^${userData.user.id}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.(jpg|png|webp)$`,
      "i",
    );
    if (articleCoverPaths.some((path) => !articleCoverPattern.test(path))) {
      throw new Error("Account deletion found an invalid article cover path.");
    }

    const exportPaths: string[] = [];
    const exportFilenamePattern = new RegExp(
      `^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.json$`,
      "i",
    );
    for (let offset = 0; ; offset += 100) {
      const { data, error } = await serviceClient.storage
        .from("user-data-exports")
        .list(userData.user.id, { limit: 100, offset });
      if (error) throw new Error(`Could not find private data exports: ${error.message}`);
      const page = data ?? [];
      for (const item of page) {
        if (!item.id) continue;
        if (!exportFilenamePattern.test(item.name)) {
          throw new Error("Account deletion found an invalid data export path.");
        }
        exportPaths.push(`${userData.user.id}/${item.name}`);
      }
      if (page.length < 100) break;
    }

    await removeOwnedObjects("post-images", [...allImagePaths]);
    await removeOwnedObjects("stories", storyMediaPaths);
    await removeOwnedObjects("post-videos", videoMedia.map((media) => media.url));
    await removeOwnedObjects("post-video-thumbnails", videoMedia.map((media) => media.thumbnail_url));
    await removeOwnedObjects("resumes", [...resumePaths]);
    await removeOwnedObjects("article-covers", articleCoverPaths);
    await removeOwnedObjects("user-data-exports", exportPaths);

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
