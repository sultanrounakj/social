import type { User } from "@supabase/supabase-js";
import { supabase } from "./supabase";

export class ProfileSetupError extends Error {
  constructor() {
    super("We couldn’t prepare your iConi profile. Please try again.");
    this.name = "ProfileSetupError";
  }
}

export async function ensureProfileForUser(user: User): Promise<void> {
  if (!supabase) {
    throw new ProfileSetupError();
  }

  const { data: profile, error: lookupError } = await supabase
    .from("profiles")
    .select("id")
    .eq("id", user.id)
    .maybeSingle();

  if (lookupError) {
    console.error("Profile lookup failed:", lookupError);
    throw new ProfileSetupError();
  }
  if (profile) return;

  const metadata = user.user_metadata;
  const fullName = typeof metadata.full_name === "string"
    ? metadata.full_name.trim()
    : typeof metadata.name === "string"
      ? metadata.name.trim()
      : null;

  const { error: insertError } = await supabase.from("profiles").insert({
    id: user.id,
    role: "genz",
    full_name: fullName || null,
    email: user.email ?? null,
  });

  if (!insertError) return;

  if (insertError.code === "23505") {
    const { data: existingProfile, error: retryError } = await supabase
      .from("profiles")
      .select("id")
      .eq("id", user.id)
      .maybeSingle();
    if (!retryError && existingProfile) return;
  }

  console.error("Profile creation failed:", insertError);
  throw new ProfileSetupError();
}
