import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const batchSize = 100;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    console.error("Story cleanup is missing Supabase server configuration.");
    return jsonResponse(503, { message: "Story cleanup is not configured." });
  }
  if (request.headers.get("Authorization") !== `Bearer ${serviceRoleKey}`) {
    return jsonResponse(401, { message: "Service authorization is required." });
  }

  const serviceClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  let deletedCount = 0;
  let removedMediaCount = 0;

  for (;;) {
    const { data, error: storyQueryError } = await serviceClient.rpc(
      "list_expired_unhighlighted_stories_for_cleanup",
      { p_limit: batchSize },
    );
    if (storyQueryError) {
      console.error("Could not load expired stories:", storyQueryError);
      return jsonResponse(500, { message: "Expired stories could not be loaded." });
    }

    const expiredStories = data ?? [];
    if (!expiredStories.length) break;
    if (expiredStories.some((story) =>
      typeof story.id !== "string"
      || !uuidPattern.test(story.id)
      || typeof story.user_id !== "string"
      || !uuidPattern.test(story.user_id)
      || typeof story.media_url !== "string"
      || !new RegExp(
        `^${story.user_id}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.(jpg|png|webp|mp4|webm|mov)$`,
        "i",
      ).test(story.media_url)
    )) {
      console.error("Expired stories contain an invalid media path; cleanup stopped.");
      return jsonResponse(500, { message: "An expired story has an invalid media path." });
    }

    const paths = expiredStories.map((story) => story.media_url);
    const { data: removedMedia, error: storageError } = await serviceClient.storage.from("stories").remove(paths);
    if (storageError) {
      console.error("Expired story media could not be removed:", storageError);
      return jsonResponse(502, { message: "Expired story media could not be removed." });
    }
    removedMediaCount += removedMedia?.length ?? 0;

    const storyIds = expiredStories.map((story) => story.id);
    const { error: deleteError } = await serviceClient.from("stories").delete().in("id", storyIds);
    if (deleteError) {
      console.error("Expired story records could not be removed:", deleteError);
      return jsonResponse(500, { message: "Expired story records could not be removed." });
    }
    deletedCount += expiredStories.length;
  }

  if (deletedCount > 0) {
    const { error: logError } = await serviceClient.from("system_logs").insert({
      event_name: "expired_story_storage_removed",
      details: { bucket: "stories", object_count: removedMediaCount, story_count: deletedCount },
    });
    if (logError) {
      console.error("Expired stories were removed but the cleanup action could not be logged:", logError);
      return jsonResponse(500, { message: "Expired stories were removed, but the cleanup action could not be logged." });
    }
  }

  return jsonResponse(200, { ok: true, deleted_count: deletedCount });
});
