import type { SupabaseClient } from "@supabase/supabase-js";

interface PublicVerificationRow {
  user_id: string;
  verified_at: string;
}

interface PublicPageVerificationRow {
  id: string;
  verified_at: string | null;
}

const isPublicVerificationRow = (value: unknown): value is PublicVerificationRow => {
  if (typeof value !== "object" || value === null) return false;
  const row = value as Record<string, unknown>;
  return typeof row.user_id === "string" && typeof row.verified_at === "string";
};

const isPublicPageVerificationRow = (value: unknown): value is PublicPageVerificationRow => {
  if (typeof value !== "object" || value === null) return false;
  const row = value as Record<string, unknown>;
  return typeof row.id === "string"
    && (typeof row.verified_at === "string" || row.verified_at === null);
};

export const loadVerifiedProfileIds = async (
  client: SupabaseClient,
  userIds: string[],
): Promise<Set<string>> => {
  const uniqueIds = [...new Set(userIds)];
  const verifiedIds = new Set<string>();

  for (let offset = 0; offset < uniqueIds.length; offset += 100) {
    const { data, error } = await client.rpc("get_public_verified_profiles", {
      p_user_ids: uniqueIds.slice(offset, offset + 100),
    });
    if (error) throw error;
    if (!Array.isArray(data) || !data.every(isPublicVerificationRow)) {
      throw new Error("Public verification data returned an unexpected format.");
    }
    data.forEach((row) => verifiedIds.add(row.user_id));
  }

  return verifiedIds;
};

export const loadVerifiedPageIds = async (
  client: SupabaseClient,
  pageIds: string[],
): Promise<Set<string>> => {
  const uniqueIds = [...new Set(pageIds)];
  const verifiedIds = new Set<string>();

  for (let offset = 0; offset < uniqueIds.length; offset += 100) {
    const { data, error } = await client
      .from("pages")
      .select("id,verified_at")
      .in("id", uniqueIds.slice(offset, offset + 100));
    if (error) throw error;
    if (!Array.isArray(data) || !data.every(isPublicPageVerificationRow)) {
      throw new Error("Public Page verification data returned an unexpected format.");
    }
    data.forEach((row) => {
      if (row.verified_at !== null) verifiedIds.add(row.id);
    });
  }

  return verifiedIds;
};

export const createVerifiedBadge = (): HTMLSpanElement => {
  const badge = document.createElement("span");
  badge.className = "verified-badge";
  badge.setAttribute("role", "img");
  badge.setAttribute("aria-label", "Verified account");
  badge.title = "Verified account";

  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 20 20");
  svg.setAttribute("aria-hidden", "true");
  const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
  circle.setAttribute("cx", "10");
  circle.setAttribute("cy", "10");
  circle.setAttribute("r", "9");
  circle.setAttribute("fill", "currentColor");
  const check = document.createElementNS("http://www.w3.org/2000/svg", "path");
  check.setAttribute("d", "m5.4 10.1 3 3 6.3-6.2");
  check.setAttribute("fill", "none");
  check.setAttribute("stroke", "#fff");
  check.setAttribute("stroke-linecap", "round");
  check.setAttribute("stroke-linejoin", "round");
  check.setAttribute("stroke-width", "2");
  svg.append(circle, check);
  badge.append(svg);
  return badge;
};
