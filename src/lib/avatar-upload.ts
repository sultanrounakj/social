import type { SupabaseClient } from "@supabase/supabase-js";
import { edgeFunctionMessage, rateLimitMessage } from "./edge-function";

export async function uploadAvatarImage(
  client: SupabaseClient,
  userId: string,
  webp: Blob,
): Promise<string> {
  if (webp.type !== "image/webp" || webp.size < 1 || webp.size > 2 * 1024 * 1024) {
    throw new Error("The profile picture must be a WebP image smaller than 2 MB.");
  }
  const { data: { session }, error: sessionError } = await client.auth.getSession();
  if (sessionError) throw sessionError;
  if (!session?.access_token) {
    throw new Error("Your session has expired. Please sign in again before saving your profile picture.");
  }

  const objectPath = `${userId}/avatar.webp`;
  const { error: uploadError } = await client.storage.from("avatars").upload(objectPath, webp, {
    cacheControl: "60",
    contentType: "image/webp",
    upsert: true,
  });
  if (uploadError) throw uploadError;

  const { data: publicUrl } = client.storage.from("avatars").getPublicUrl(objectPath);
  const avatarUrl = new URL(publicUrl.publicUrl);
  avatarUrl.searchParams.set("v", String(Date.now()));
  const { data, error } = await client.functions.invoke("social-write", {
    body: { action: "update_avatar", payload: { avatar_url: avatarUrl.href } },
    headers: { Authorization: `Bearer ${session.access_token}` },
  });
  if (error) {
    const message = rateLimitMessage(error, "profile picture updates")
      ?? await edgeFunctionMessage(error);
    throw new Error(message ?? "Your profile picture could not be saved.");
  }
  if (
    typeof data !== "object"
    || data === null
    || !("ok" in data)
    || data.ok !== true
    || !("avatar_url" in data)
    || data.avatar_url !== avatarUrl.href
  ) {
    throw new Error("The profile picture update returned an unexpected response.");
  }
  return avatarUrl.href;
}
