import { createClient } from "npm:@supabase/supabase-js@2";

export const fingerprint = async (secret: string, value: string): Promise<string> => {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(value));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
};

export const getClientIp = (request: Request): string | null => {
  const forwardedIp = request.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim();
  const clientIp = request.headers.get("cf-connecting-ip")?.trim() || forwardedIp;
  return clientIp && clientIp.length <= 128 ? clientIp : null;
};

export const retryAfterSeconds = (windowSeconds: number): number =>
  Math.max(1, windowSeconds - Math.floor(Date.now() / 1000) % windowSeconds);

export const checkRateLimit = async (
  adminClient: ReturnType<typeof createClient>,
  key: string,
  limit: number,
  windowSeconds: number,
): Promise<boolean> => {
  const { data, error } = await adminClient.rpc("check_rate_limit", {
    p_key: key,
    p_limit: limit,
    p_window_seconds: windowSeconds,
  });
  if (error) throw error;
  if (typeof data !== "boolean") {
    throw new Error("The rate-limit service returned an invalid response.");
  }
  return data;
};
