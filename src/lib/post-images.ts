import type { SupabaseClient } from "@supabase/supabase-js";

export const POST_IMAGE_BUCKET = "post-images";
export const POST_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const POST_IMAGE_EXTENSIONS: Readonly<Record<string, string>> = Object.freeze({
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
});

export const downloadPostImage = async (client: SupabaseClient, path: string) => {
  const { data, error } = await client.storage.from(POST_IMAGE_BUCKET).download(path);
  if (error) throw error;
  return URL.createObjectURL(data);
};
