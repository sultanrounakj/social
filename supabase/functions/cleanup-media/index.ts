import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const batchSize = 100;
const maxBatchesPerRun = 20;
const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const pathPatterns: Record<string, RegExp> = {
  "post-images": new RegExp(`^${uuid}/${uuid}\\.(jpg|png|webp)$`, "i"),
  "post-videos": new RegExp(`^${uuid}/${uuid}\\.(mp4|webm)$`, "i"),
  "post-video-thumbnails": new RegExp(`^${uuid}/${uuid}\\.jpg$`, "i"),
  "voice-notes": new RegExp(`^${uuid}/dm/${uuid}/${uuid}\\.(webm|m4a|ogg|mp3|wav)$`, "i"),
};
const uuidPattern = new RegExp(`^${uuid}$`, "i");
type QueueEntry = {
  id: string;
  bucket_id: string;
  object_path: string;
};
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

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
    console.error("Media cleanup is missing Supabase server configuration.");
    return jsonResponse(503, { message: "Media cleanup is not configured." });
  }
  if (request.headers.get("Authorization") !== `Bearer ${serviceRoleKey}`) {
    return jsonResponse(401, { message: "Service authorization is required." });
  }

  const serviceClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { error: enqueueError } = await serviceClient.rpc("enqueue_expired_hidden_post_media");
  if (enqueueError) {
    console.error("Expired hidden-post media could not be queued:", enqueueError);
    return jsonResponse(500, { message: "Expired hidden-post media could not be queued." });
  }

  let deletedCount = 0;
  let processedBatches = 0;
  while (processedBatches < maxBatchesPerRun) {
    const { data, error: queueError } = await serviceClient
      .from("storage_cleanup_queue")
      .select("id,bucket_id,object_path")
      .lte("delete_after", new Date().toISOString())
      .order("delete_after", { ascending: true })
      .limit(batchSize);
    if (queueError) {
      console.error("Orphaned media could not be loaded from the cleanup queue:", queueError);
      return jsonResponse(500, { message: "Orphaned media could not be loaded." });
    }
    const entries: QueueEntry[] = [];
    const queueRows: unknown[] = data ?? [];
    for (const value of queueRows) {
      if (!isRecord(value)
        || typeof value.id !== "string"
        || !uuidPattern.test(value.id)
        || typeof value.bucket_id !== "string"
        || typeof value.object_path !== "string"
        || !pathPatterns[value.bucket_id]?.test(value.object_path)
      ) {
        console.error("The media cleanup queue contains an invalid bucket or object path.");
        return jsonResponse(500, { message: "A queued media path is invalid; cleanup stopped." });
      }
      entries.push({
        id: value.id,
        bucket_id: value.bucket_id,
        object_path: value.object_path,
      });
    }
    if (!entries.length) break;

    const removedIds: string[] = [];
    for (const bucketId of Object.keys(pathPatterns)) {
      const bucketEntries = entries.filter((entry) => entry.bucket_id === bucketId);
      if (!bucketEntries.length) continue;

      const { data: removedObjects, error: storageError } = await serviceClient.storage
        .from(bucketId)
        .remove(bucketEntries.map((entry) => entry.object_path));
      if (storageError) {
        console.error(`Orphaned media in ${bucketId} could not be removed:`, storageError);
        return jsonResponse(502, { message: `Orphaned media in ${bucketId} could not be removed.` });
      }

      const { error: logError } = await serviceClient.from("system_logs").insert({
        event_name: "orphaned_storage_removed",
        details: {
          bucket: bucketId,
          object_count: removedObjects?.length ?? 0,
          queued_count: bucketEntries.length,
        },
      });
      if (logError) {
        console.error(`Removal from ${bucketId} succeeded but could not be logged:`, logError);
        return jsonResponse(500, { message: "Media was removed, but the cleanup action could not be logged." });
      }
      removedIds.push(...bucketEntries.map((entry) => entry.id));
      deletedCount += removedObjects?.length ?? 0;
    }

    if (!removedIds.length) {
      console.error("The cleanup batch contained no recognized storage buckets.");
      return jsonResponse(500, { message: "The cleanup batch could not be processed." });
    }
    const { error: acknowledgeError } = await serviceClient
      .from("storage_cleanup_queue")
      .delete()
      .in("id", removedIds);
    if (acknowledgeError) {
      console.error("Removed media could not be acknowledged in the cleanup queue:", acknowledgeError);
      return jsonResponse(500, { message: "Removed media could not be acknowledged." });
    }
    processedBatches += 1;
  }

  let morePending = false;
  if (processedBatches === maxBatchesPerRun) {
    const { count, error: pendingError } = await serviceClient
      .from("storage_cleanup_queue")
      .select("id", { count: "exact", head: true })
      .lte("delete_after", new Date().toISOString());
    if (pendingError) {
      console.error("Remaining cleanup work could not be checked:", pendingError);
      return jsonResponse(500, { message: "Remaining cleanup work could not be checked." });
    }
    morePending = (count ?? 0) > 0;
  }

  return jsonResponse(200, {
    ok: true,
    deleted_count: deletedCount,
    batches: processedBatches,
    more_pending: morePending,
  });
});
