import { createClient } from "npm:@supabase/supabase-js@2";
import { checkRateLimit, retryAfterSeconds } from "../_shared/rate-limit.ts";
import { reportEdgeError, type EdgeErrorContext } from "../_shared/sentry.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-retry-count, traceparent, tracestate, baggage",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const jsonResponse = (status: number, body: Record<string, unknown>, retryAfter?: number) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
      ...(retryAfter === undefined ? {} : { "Retry-After": String(retryAfter) }),
    },
  });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isText = (value: unknown, maxLength: number): value is string =>
  typeof value === "string" && value.trim().length > 0 && value.length <= maxLength;
const isOptionalText = (value: unknown, maxLength: number) =>
  value === undefined
  || value === null
  || (typeof value === "string" && value.length <= maxLength);
const optionalText = (value: unknown) =>
  typeof value === "string" ? value.trim() : "";

const isUuid = (value: unknown): value is string =>
  typeof value === "string"
  && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const isResumeObjectPath = (value: unknown, applicantId: string, jobId: string) =>
  typeof value === "string"
  && value.startsWith(`${applicantId}/${jobId}/`)
  && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|doc|docx)$/i
    .test(value.slice(`${applicantId}/${jobId}/`.length));
const isManagedResumeObjectPath = (value: unknown, userId: string): value is string =>
  typeof value === "string"
  && value.startsWith(`${userId}/`)
  && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|doc|docx)$/i
    .test(value.slice(`${userId}/`.length));
const safeResumeFilename = (value: string) =>
  value.replace(/[\u0000-\u001f/\\]/g, "_").trim().slice(0, 255) || "resume";
const isOwnedPostImagePath = (value: unknown, userId: string): value is string => {
  if (typeof value !== "string") return false;
  const match = /^([0-9a-f-]{36})\/([0-9a-f-]{36})\.(jpg|png|webp)$/i.exec(value);
  return Boolean(match && match[1].toLowerCase() === userId.toLowerCase() && isUuid(match[2]));
};
const postImagesFromPayload = (
  images: unknown,
  legacyImagePath: unknown,
  userId: string,
): { image_path: string; order_index: number; alt_text: string }[] | null => {
  if (images === undefined) {
    if (legacyImagePath === undefined) return [];
    return isOwnedPostImagePath(legacyImagePath, userId)
      ? [{ image_path: legacyImagePath, order_index: 0, alt_text: "Post image" }]
      : null;
  }
  if (legacyImagePath !== undefined || !Array.isArray(images) || images.length > 10) return null;

  const normalized: { image_path: string; order_index: number; alt_text: string }[] = [];
  const paths = new Set<string>();
  for (const [index, value] of images.entries()) {
    if (
      !isRecord(value)
      || !isOwnedPostImagePath(value.image_path, userId)
      || value.order_index !== index
      || (value.alt_text !== undefined && typeof value.alt_text !== "string")
      || paths.has(value.image_path)
    ) {
      return null;
    }
    const altText = typeof value.alt_text === "string" ? value.alt_text.trim() : "Post image";
    if (altText.length > 500) return null;
    paths.add(value.image_path);
    normalized.push({
      image_path: value.image_path,
      order_index: index,
      alt_text: altText || "Post image",
    });
  }
  return normalized;
};
const isGroupPrivacy = (value: unknown): value is "public" | "private" =>
  value === "public" || value === "private";
const isGroupSlug = (value: unknown): value is string =>
  typeof value === "string"
  && value.length <= 60
  && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
const isPageSlug = isGroupSlug;
const isArticleSlug = (value: unknown): value is string =>
  typeof value === "string"
  && value.length <= 100
  && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
const pageCompanySizeRanges = ["1-10", "11-50", "51-200", "201-500", "500+"] as const;
const isPageAdminRole = (value: unknown): value is "editor" | "viewer" =>
  value === "editor" || value === "viewer";
const isPageImageUrl = (value: unknown): value is string =>
  typeof value === "string"
  && value.length <= 2048
  && (
    (value.startsWith("/") && !value.startsWith("//"))
    || (() => {
      try {
        return new URL(value).protocol === "https:";
      } catch {
        return false;
      }
    })()
  );
const pageImageUrl = (value: unknown): string | null | undefined =>
  value === undefined || value === null || value === ""
    ? null
    : isPageImageUrl(value) ? value : undefined;
const isEventRsvpStatus = (value: unknown): value is "going" | "interested" | "not_going" =>
  value === "going" || value === "interested" || value === "not_going";
const isJobEmploymentType = (value: unknown): value is "full-time" | "part-time" | "contract" | "internship" =>
  value === "full-time" || value === "part-time" || value === "contract" || value === "internship";
const isJobApplicationStatus = (value: unknown): value is "reviewed" | "rejected" | "hired" =>
  value === "reviewed" || value === "rejected" || value === "hired";
const resumeFileTypes: Record<string, string> = {
  "application/pdf": "pdf",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
};
const articleCoverFileTypes: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};
const isPollDuration = (value: unknown): value is 86400 | 259200 | 604800 =>
  value === 86400 || value === 259200 || value === 604800;
const pollOptions = (value: unknown): value is string[] =>
  Array.isArray(value)
  && value.length >= 2
  && value.length <= 4
  && value.every((option) => isText(option, 120))
  && new Set(value.map((option) => option.trim().toLowerCase())).size === value.length;
const isEventTimeRange = (startValue: unknown, endValue: unknown) => {
  if (typeof startValue !== "string" || typeof endValue !== "string") return false;
  const start = Date.parse(startValue);
  const end = Date.parse(endValue);
  return Number.isFinite(start) && Number.isFinite(end) && end > start;
};
const isDateOnly = (value: unknown): value is string => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};
const yearFromPayload = (value: unknown): number | null => {
  const year = typeof value === "number"
    ? value
    : typeof value === "string" && /^\d{4}$/.test(value)
      ? Number(value)
      : Number.NaN;
  return Number.isInteger(year) && year >= 1900 && year <= 2200 ? year : null;
};
const isHttpsUrl = (value: string) => {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
};
const isOwnedAvatarUrl = (value: string, userId: string, supabaseUrl: string) => {
  try {
    const parsedUrl = new URL(value);
    const configuredOrigin = new URL(supabaseUrl).origin;
    return parsedUrl.origin === configuredOrigin
      && parsedUrl.username === ""
      && parsedUrl.password === ""
      && parsedUrl.pathname === `/storage/v1/object/public/avatars/${userId}/avatar.webp`
      && parsedUrl.hash === ""
      && (parsedUrl.search === "" || /^\?v=\d+$/.test(parsedUrl.search));
  } catch {
    return false;
  }
};

const postStatuses = ["published", "draft", "scheduled"] as const;
type PostStatus = (typeof postStatuses)[number];
const isPostStatus = (value: unknown): value is PostStatus =>
  typeof value === "string" && postStatuses.some((status) => status === value);
const postAudiences = ["public", "followers", "close_friends", "private"] as const;
type PostAudience = (typeof postAudiences)[number];
const isPostAudience = (value: unknown): value is PostAudience =>
  typeof value === "string" && postAudiences.some((audience) => audience === value);
const scheduledAtFor = (status: PostStatus, value: unknown): string | null | undefined => {
  if (status !== "scheduled") {
    return value === undefined || value === null ? null : undefined;
  }
  if (typeof value !== "string") return undefined;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && timestamp > Date.now()
    ? new Date(timestamp).toISOString()
    : undefined;
};

const reactionTypes = ["like", "love", "celebrate", "support", "insightful"] as const;
const isReactionType = (value: unknown): value is (typeof reactionTypes)[number] =>
  typeof value === "string" && reactionTypes.some((type) => type === value);
const panicPinIterations = 210_000;
const isPanicPin = (value: unknown): value is string =>
  typeof value === "string" && /^\d{6,12}$/.test(value);
const toBase64 = (bytes: Uint8Array) => {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};
const fromBase64 = (value: string): Uint8Array | null => {
  try {
    return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
  } catch {
    return null;
  }
};
const derivePanicPin = async (pin: string, salt: Uint8Array, iterations: number) => {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({
    name: "PBKDF2",
    hash: "SHA-256",
    salt,
    iterations,
  }, key, 256);
  return new Uint8Array(bits);
};
const hashPanicPin = async (pin: string) => {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await derivePanicPin(pin, salt, panicPinIterations);
  return `pbkdf2-sha256$${panicPinIterations}$${toBase64(salt)}$${toBase64(hash)}`;
};
const verifyPanicPin = async (pin: string, storedHash: string) => {
  const [algorithm, iterationValue, saltValue, hashValue, extra] = storedHash.split("$");
  const iterations = Number(iterationValue);
  const salt = fromBase64(saltValue ?? "");
  const expectedHash = fromBase64(hashValue ?? "");
  if (
    algorithm !== "pbkdf2-sha256"
    || extra !== undefined
    || !Number.isInteger(iterations)
    || iterations < 100_000
    || iterations > 1_000_000
    || !salt
    || salt.length !== 16
    || !expectedHash
    || expectedHash.length !== 32
  ) {
    return false;
  }
  const actualHash = await derivePanicPin(pin, salt, iterations);
  let mismatch = 0;
  for (let index = 0; index < expectedHash.length; index += 1) {
    mismatch |= actualHash[index] ^ expectedHash[index];
  }
  return mismatch === 0;
};
const storyMediaExtensions: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};
const directMessageMediaExtensions: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "video/mp4": "mp4",
  "video/webm": "webm",
};
const voiceNoteMediaExtensions: Record<string, string> = {
  "audio/webm": "webm",
  "audio/mp4": "m4a",
  "audio/ogg": "ogg",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
};
const vanishVoiceNoteRetentionMs = 30 * 24 * 60 * 60 * 1000;
const isFile = (value: unknown): value is File => value instanceof File;
const isVaultPin = (value: unknown): value is string =>
  typeof value === "string" && /^\d{4}$/.test(value);

const handleSocialWrite = async (
  request: Request,
  monitoringContext: EdgeErrorContext,
): Promise<Response> => {
  if (request.method !== "POST") {
    return jsonResponse(405, { message: "Method not allowed." });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!supabaseUrl || !anonKey) {
    console.error("Social writes are missing required Supabase configuration.");
    return jsonResponse(503, { message: "This action is temporarily unavailable." });
  }

  const authorization = request.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) {
    return jsonResponse(401, { message: "Sign in to continue." });
  }
  const userClient = createClient(supabaseUrl, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: authorization } },
  });
  const { data: userData, error: userError } = await userClient.auth.getUser();
  if (userError || !userData.user) {
    return jsonResponse(401, { message: "Your session is invalid. Please sign in again." });
  }
  monitoringContext.userId = userData.user.id;

  let body: unknown;
  if (request.headers.get("content-type")?.toLowerCase().startsWith("multipart/form-data")) {
    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      return jsonResponse(400, { message: "Invalid social action." });
    }
    const action = formData.get("action");
    if (action === "create_story") {
      body = {
        action,
        payload: {
          caption: formData.get("caption"),
          media: formData.get("media"),
        },
      };
    } else if (action === "apply_job") {
      body = {
        action,
        payload: {
          job_id: formData.get("job_id"),
          cover_note: formData.get("cover_note"),
          resume: formData.get("resume"),
        },
      };
    } else if (action === "upload_resume") {
      body = {
        action,
        payload: {
          resume: formData.get("resume"),
        },
      };
    } else if (action === "create_article") {
      body = {
        action,
        payload: {
          article_id: formData.get("article_id"),
          title: formData.get("title"),
          slug: formData.get("slug"),
          body_md: formData.get("body_md"),
          status: formData.get("status"),
          remove_cover: formData.get("remove_cover"),
          cover: formData.get("cover"),
        },
      };
    } else if (action === "send_message") {
      body = {
        action,
        payload: {
          conversation_id: formData.get("conversation_id"),
          body: formData.get("body"),
          is_vanish_mode: formData.get("is_vanish_mode") === "true",
          media: formData.get("media"),
        },
      };
    } else if (action === "send_vault_media") {
      body = {
        action,
        payload: {
          conversation_id: formData.get("conversation_id"),
          media: formData.get("media"),
        },
      };
    } else {
      return jsonResponse(400, { message: "Invalid social action." });
    }
  } else {
    try {
      body = await request.json();
    } catch {
      return jsonResponse(400, { message: "Invalid social action." });
    }
  }
  if (!isRecord(body) || typeof body.action !== "string" || !isRecord(body.payload)) {
    return jsonResponse(400, { message: "Invalid social action." });
  }
  monitoringContext.action = body.action;
  const payload = body.payload;
  let result: { error: { code?: string; message: string } | null };
  const retryAfter = retryAfterSeconds(3600);
  const createAdminClient = () => {
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!serviceRoleKey) return null;
    return createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
  };
  const requireVerifiedCommunityMember = async (
    action: string,
    feature = "group features",
  ): Promise<Response | null> => {
    const [{ data: verified, error: verificationError }, { data: isMember, error: membershipError }] =
      await Promise.all([
        userClient.rpc("is_verified"),
        userClient.rpc("is_genz_social_member"),
      ]);
    if (verificationError || membershipError) {
      console.error(`Could not verify access for ${action}:`, verificationError ?? membershipError);
      return jsonResponse(503, { message: `${action} is temporarily unavailable.` });
    }
    if (verified !== true) {
      return jsonResponse(403, { message: `Please verify your email before using ${feature}.` });
    }
    if (isMember !== true) {
      return jsonResponse(403, { message: `A community account is required to use ${feature}.` });
    }
    return null;
  };
  const takeRateLimit = async (
    adminClient: ReturnType<typeof createClient>,
    key: string,
    limit: number,
    windowSeconds: number,
    action: string,
  ): Promise<Response | null> => {
    try {
      if (await checkRateLimit(adminClient, key, limit, windowSeconds)) return null;
    } catch (error) {
      console.error(`Could not check the ${action} rate limit:`, error);
      return jsonResponse(503, { message: `${action} is temporarily unavailable.` });
    }
    return jsonResponse(429, { message: `You’ve reached the limit for ${action}. Please try again later.` },
      retryAfterSeconds(windowSeconds));
  };
  const authorizeConversation = async (
    conversationId: string,
    intent: "read" | "send",
  ): Promise<{ receiverId: string } | { response: Response }> => {
    const accessRpc = intent === "send" ? "can_send_social_message" : "can_access_social_conversation";
    const accessParams = intent === "send"
      ? { target_conversation_id: conversationId }
      : { target_conversation_id: conversationId };
    const [{ data: allowed, error: accessError }, { data: conversation, error: conversationError }] =
      await Promise.all([
        userClient.rpc(accessRpc, accessParams),
        userClient.from("direct_conversations")
          .select("user_one_id,user_two_id")
          .eq("id", conversationId)
          .maybeSingle(),
      ]);
    if (accessError || conversationError) {
      console.error(`Could not verify ${intent} access to the conversation:`, accessError ?? conversationError);
      return { response: jsonResponse(503, { message: "This conversation is temporarily unavailable." }) };
    }
    if (allowed !== true || !conversation) {
      return { response: jsonResponse(403, { message: "You cannot access this conversation." }) };
    }
    const receiverId = conversation.user_one_id === userData.user.id
      ? conversation.user_two_id
      : conversation.user_one_id;
    return { receiverId };
  };

  let ghostModeEnabled = false;
  if (body.action !== "panic_unlock") {
    const { data: privacyStatus, error: privacyStatusError } = await userClient.rpc("get_my_privacy_status");
    if (
      privacyStatusError
      || !isRecord(privacyStatus)
      || typeof privacyStatus.is_panicked !== "boolean"
      || typeof privacyStatus.ghost_mode !== "boolean"
    ) {
      console.error("Could not verify the account's panic status:", privacyStatusError);
      return jsonResponse(503, { message: "Account protection is temporarily unavailable." });
    }
    if (privacyStatus.is_panicked) {
      return jsonResponse(423, { message: "Your account is locked. Enter your Panic PIN to continue." });
    }
    ghostModeEnabled = privacyStatus.ghost_mode;
  }

  const isJobManager = async (
    adminClient: ReturnType<typeof createClient>,
    job: { posted_by: string; page_id: string | null },
  ): Promise<boolean | null> => {
    if (job.posted_by === userData.user.id) return true;
    if (!job.page_id) return false;
    const { data: pageAdmin, error } = await adminClient.from("page_admins")
      .select("role")
      .eq("page_id", job.page_id)
      .eq("user_id", userData.user.id)
      .maybeSingle();
    if (error) {
      console.error("Could not check job management access:", error);
      return null;
    }
    return pageAdmin?.role === "owner" || pageAdmin?.role === "editor";
  };

  const areSocialUsersBlockedOrMuted = async (
    adminClient: ReturnType<typeof createClient>,
    firstUserId: string,
    secondUserId: string,
  ): Promise<boolean | null> => {
    const [
      { data: forwardBlock, error: forwardBlockError },
      { data: reverseBlock, error: reverseBlockError },
      { data: forwardMute, error: forwardMuteError },
      { data: reverseMute, error: reverseMuteError },
    ] = await Promise.all([
      adminClient.from("user_blocks").select("blocker_id")
        .eq("blocker_id", firstUserId).eq("blocked_id", secondUserId).maybeSingle(),
      adminClient.from("user_blocks").select("blocker_id")
        .eq("blocker_id", secondUserId).eq("blocked_id", firstUserId).maybeSingle(),
      adminClient.from("user_mutes").select("muter_id")
        .eq("muter_id", firstUserId).eq("muted_id", secondUserId).maybeSingle(),
      adminClient.from("user_mutes").select("muter_id")
        .eq("muter_id", secondUserId).eq("muted_id", firstUserId).maybeSingle(),
    ]);
    const error = forwardBlockError ?? reverseBlockError ?? forwardMuteError ?? reverseMuteError;
    if (error) {
      console.error("Could not check the social interaction block list:", error);
      return null;
    }
    return Boolean(forwardBlock || reverseBlock || forwardMute || reverseMute);
  };

  const handleProfessionalProfileMutation = async (action: string): Promise<Response> => {
    const sectionActions = new Set([
      "add_experience",
      "update_experience",
      "delete_experience",
      "add_education",
      "update_education",
      "delete_education",
      "add_skill",
      "update_skill",
      "delete_skill",
    ]);
    if (!sectionActions.has(action)) {
      return jsonResponse(400, { message: "Choose a valid professional profile action." });
    }

    const [operation, section] = action.split("_");
    const table = section === "experience"
      ? "experiences"
      : section === "education"
        ? "educations"
        : "skills";
    const idField = section === "experience"
      ? "experience_id"
      : section === "education"
        ? "education_id"
        : "skill_id";
    const isOptionalText = (value: unknown, maxLength: number): value is string =>
      typeof value === "string" && value.length <= maxLength;
    const isRequiredText = (value: unknown, maxLength: number): value is string =>
      isOptionalText(value, maxLength) && value.trim().length > 0;
    let values: Record<string, unknown> = {};

    if (operation !== "delete") {
      if (section === "experience") {
        const startDate = payload.start_date;
        const endDate = payload.end_date === "" || payload.end_date === null ? null : payload.end_date;
        if (
          !isRequiredText(payload.title, 120)
          || !isRequiredText(payload.company, 120)
          || !isOptionalText(payload.location, 120)
          || !isOptionalText(payload.description, 2000)
          || !isDateOnly(payload.start_date)
          || (endDate !== null && !isDateOnly(endDate))
          || (typeof endDate === "string" && isDateOnly(startDate) && endDate < startDate)
        ) {
          return jsonResponse(400, { message: "Enter valid experience details and a valid date range." });
        }
        values = {
          title: payload.title.trim(),
          company: payload.company.trim(),
          location: payload.location.trim(),
          start_date: startDate,
          end_date: endDate,
          description: payload.description.trim(),
        };
      } else if (section === "education") {
        const endYear = payload.end_year === "" || payload.end_year === null
          ? null
          : yearFromPayload(payload.end_year);
        const startYear = yearFromPayload(payload.start_year);
        if (
          !isRequiredText(payload.school, 120)
          || !isOptionalText(payload.degree, 120)
          || !isOptionalText(payload.field, 120)
          || !isOptionalText(payload.description, 2000)
          || startYear === null
          || (endYear === null && payload.end_year !== "" && payload.end_year !== null)
          || (typeof endYear === "number" && endYear < startYear)
        ) {
          return jsonResponse(400, { message: "Enter valid education details and a valid year range." });
        }
        values = {
          school: payload.school.trim(),
          degree: payload.degree.trim(),
          field: payload.field.trim(),
          start_year: startYear,
          end_year: endYear,
          description: payload.description.trim(),
        };
      } else {
        if (!isRequiredText(payload.name, 60)) {
          return jsonResponse(400, { message: "Enter a skill name of 60 characters or fewer." });
        }
        values = { name: payload.name.trim() };
      }
    }

    const id = payload[idField];
    if (operation !== "add" && !isUuid(id)) {
      return jsonResponse(400, { message: "Choose a valid professional profile item." });
    }

    const accessError = await requireVerifiedCommunityMember(
      "Professional profile updates",
      "professional profile sections",
    );
    if (accessError) return accessError;

    const adminClient = createAdminClient();
    if (!adminClient) {
      console.error("Professional profile updates are missing the service-role configuration.");
      return jsonResponse(503, { message: "Professional profile updates are temporarily unavailable." });
    }
    const rateLimitError = await takeRateLimit(
      adminClient,
      `user:${userData.user.id}:professional_profile_sections`,
      20,
      86400,
      "professional profile updates",
    );
    if (rateLimitError) return rateLimitError;

    if (operation === "add") {
      const { error } = await adminClient.from(table).insert({
        profile_id: userData.user.id,
        ...values,
      });
      if (error) {
        console.error(`Could not add a professional profile ${section}:`, error);
        if (error.code === "23505") {
          return jsonResponse(409, { message: "That skill is already on your profile." });
        }
        return jsonResponse(500, { message: `The ${section} could not be added.` });
      }
      return jsonResponse(200, { ok: true });
    }

    if (operation === "update") {
      const { data, error } = await adminClient.from(table)
        .update(values)
        .eq("id", id)
        .eq("profile_id", userData.user.id)
        .select("id")
        .maybeSingle();
      if (error) {
        console.error(`Could not update a professional profile ${section}:`, error);
        if (error.code === "23505") {
          return jsonResponse(409, { message: "That skill is already on your profile." });
        }
        return jsonResponse(500, { message: `The ${section} could not be updated.` });
      }
      if (!data) return jsonResponse(404, { message: "That professional profile item was not found." });
      return jsonResponse(200, { ok: true });
    }

    const { data, error } = await adminClient.from(table)
      .delete()
      .eq("id", id)
      .eq("profile_id", userData.user.id)
      .select("id")
      .maybeSingle();
    if (error) {
      console.error(`Could not delete a professional profile ${section}:`, error);
      return jsonResponse(500, { message: `The ${section} could not be deleted.` });
    }
    if (!data) return jsonResponse(404, { message: "That professional profile item was not found." });
    return jsonResponse(200, { ok: true });
  };

  switch (body.action) {
    case "update_avatar": {
      if (
        Object.keys(payload).length !== 1
        || !isText(payload.avatar_url, 2048)
        || !isOwnedAvatarUrl(payload.avatar_url, userData.user.id, supabaseUrl)
      ) {
        return jsonResponse(400, { message: "Upload your avatar image before saving it." });
      }

      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Avatar updates are missing the service-role configuration.");
        return jsonResponse(503, { message: "Your profile picture cannot be updated right now." });
      }
      const rateLimitError = await takeRateLimit(
        adminClient,
        `user:${userData.user.id}:avatar-updates`,
        5,
        86400,
        "daily avatar updates",
      );
      if (rateLimitError) return rateLimitError;

      const { data, error } = await adminClient.from("profiles")
        .update({ avatar_url: payload.avatar_url })
        .eq("id", userData.user.id)
        .select("id")
        .maybeSingle();
      if (error) {
        console.error("Could not save the profile picture:", error);
        return jsonResponse(500, { message: "Your profile picture could not be saved." });
      }
      if (!data) return jsonResponse(404, { message: "Your account profile was not found." });
      return jsonResponse(200, { ok: true, avatar_url: payload.avatar_url });
    }
    case "onboarding_status": {
      if (Object.keys(payload).length > 0) {
        return jsonResponse(400, { message: "Invalid onboarding status request." });
      }
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Onboarding is missing the service-role configuration.");
        return jsonResponse(503, { message: "Onboarding is temporarily unavailable." });
      }
      const { data: profile, error } = await adminClient.from("profiles")
        .select("has_completed_onboarding,panic_pin,vault_pin_hash")
        .eq("id", userData.user.id)
        .maybeSingle();
      if (error) {
        console.error("Could not check onboarding status:", error);
        return jsonResponse(503, { message: "Onboarding status could not be loaded." });
      }
      if (!profile) return jsonResponse(404, { message: "Your account profile was not found." });
      return jsonResponse(200, {
        has_completed_onboarding: profile.has_completed_onboarding === true,
        has_panic_pin: typeof profile.panic_pin === "string",
        has_vault_pin: typeof profile.vault_pin_hash === "string",
      });
    }
    case "complete_onboarding": {
      const allowedKeys = new Set([
        "panic_pin",
        "panic_pin_confirm",
        "vault_pin",
        "vault_pin_confirm",
      ]);
      if (Object.keys(payload).some((key) => !allowedKeys.has(key))) {
        return jsonResponse(400, { message: "Invalid onboarding details." });
      }

      const panicPin = payload.panic_pin === "" ? undefined : payload.panic_pin;
      const panicPinConfirm = payload.panic_pin_confirm === "" ? undefined : payload.panic_pin_confirm;
      const vaultPin = payload.vault_pin === "" ? undefined : payload.vault_pin;
      const vaultPinConfirm = payload.vault_pin_confirm === "" ? undefined : payload.vault_pin_confirm;
      if (
        (panicPin !== undefined && !isPanicPin(panicPin))
        || (panicPinConfirm !== undefined && !isPanicPin(panicPinConfirm))
        || (panicPin !== undefined && panicPinConfirm !== panicPin)
        || (panicPin === undefined && panicPinConfirm !== undefined)
        || (vaultPin !== undefined && !isVaultPin(vaultPin))
        || (vaultPinConfirm !== undefined && !isVaultPin(vaultPinConfirm))
        || (vaultPin !== undefined && vaultPinConfirm !== vaultPin)
        || (vaultPin === undefined && vaultPinConfirm !== undefined)
      ) {
        return jsonResponse(400, {
          message: "Enter matching Panic and Vault PINs, or leave either option blank.",
        });
      }

      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Onboarding is missing the service-role configuration.");
        return jsonResponse(503, { message: "Onboarding is temporarily unavailable." });
      }
      const rateLimitError = await takeRateLimit(
        adminClient,
        `user:${userData.user.id}:complete-onboarding`,
        5,
        3600,
        "onboarding updates",
      );
      if (rateLimitError) return rateLimitError;

      const pinSetupRequested = typeof panicPin === "string" || typeof vaultPin === "string";
      try {
        const changes: {
          has_completed_onboarding: boolean;
          panic_pin?: string;
          vault_pin_hash?: string;
        } = { has_completed_onboarding: true };
        if (typeof panicPin === "string") changes.panic_pin = await hashPanicPin(panicPin);
        if (typeof vaultPin === "string") changes.vault_pin_hash = await hashPanicPin(vaultPin);
        const { data, error } = await adminClient.from("profiles")
          .update(changes)
          .eq("id", userData.user.id)
          .select("id")
          .maybeSingle();
        if (error) {
          console.error("Could not save onboarding settings:", error);
          return jsonResponse(500, {
            message: pinSetupRequested
              ? "Failed to save PIN. Please try again."
              : "Onboarding could not be saved. Please try again.",
          });
        }
        if (!data) return jsonResponse(404, { message: "Your account profile was not found." });
        return jsonResponse(200, {
          ok: true,
          has_completed_onboarding: true,
          has_panic_pin: typeof panicPin === "string" || undefined,
          has_vault_pin: typeof vaultPin === "string" || undefined,
        });
      } catch (error) {
        console.error("Could not save onboarding settings:", error);
        return jsonResponse(500, {
          message: pinSetupRequested
            ? "Failed to save PIN. Please try again."
            : "Onboarding could not be saved. Please try again.",
        });
      }
    }
    case "update_privacy_settings": {
      const hasGhostMode = Object.prototype.hasOwnProperty.call(payload, "ghost_mode");
      const hasPin = Object.prototype.hasOwnProperty.call(payload, "panic_pin");
      if (
        (!hasGhostMode && !hasPin)
        || Object.keys(payload).some((key) => key !== "ghost_mode" && key !== "panic_pin")
        || (hasGhostMode && typeof payload.ghost_mode !== "boolean")
        || (hasPin && !isPanicPin(payload.panic_pin))
      ) {
        return jsonResponse(400, { message: "Choose valid Ghost Mode or Panic PIN settings." });
      }

      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Privacy settings are missing the service-role configuration.");
        return jsonResponse(503, { message: "Privacy settings are temporarily unavailable." });
      }
      const rateLimitError = await takeRateLimit(
        adminClient,
        `user:${userData.user.id}:update_privacy_settings`,
        10,
        3600,
        "privacy settings updates",
      );
      if (rateLimitError) return rateLimitError;

      const changes: { ghost_mode?: boolean; panic_pin?: string } = {};
      if (typeof payload.ghost_mode === "boolean") changes.ghost_mode = payload.ghost_mode;
      if (typeof payload.panic_pin === "string" && isPanicPin(payload.panic_pin)) {
        changes.panic_pin = await hashPanicPin(payload.panic_pin);
      }
      const { data, error } = await adminClient.from("profiles")
        .update(changes)
        .eq("id", userData.user.id)
        .select("id")
        .maybeSingle();
      if (error) {
        console.error("Could not save privacy settings:", error);
        return jsonResponse(500, { message: "Privacy settings could not be saved." });
      }
      if (!data) return jsonResponse(404, { message: "Your account profile was not found." });
      return jsonResponse(200, { ok: true, has_panic_pin: hasPin });
    }
    case "vault_status": {
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Secret Vault is missing the service-role configuration.");
        return jsonResponse(503, { message: "Secret Vault is temporarily unavailable." });
      }
      const { data: profile, error } = await adminClient.from("profiles")
        .select("vault_pin_hash")
        .eq("id", userData.user.id)
        .maybeSingle();
      if (error) {
        console.error("Could not check Secret Vault setup:", error);
        return jsonResponse(503, { message: "Secret Vault is temporarily unavailable." });
      }
      if (!profile) return jsonResponse(404, { message: "Your account profile was not found." });
      return jsonResponse(200, { has_pin: typeof profile.vault_pin_hash === "string" });
    }
    case "set_vault_pin": {
      if (!isVaultPin(payload.pin) || Object.keys(payload).some((key) => key !== "pin")) {
        return jsonResponse(400, { message: "Choose a four-digit Vault PIN." });
      }
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Secret Vault is missing the service-role configuration.");
        return jsonResponse(503, { message: "Secret Vault is temporarily unavailable." });
      }
      const rateLimitError = await takeRateLimit(
        adminClient,
        `user:${userData.user.id}:vault-pin`,
        5,
        3600,
        "Vault PIN updates",
      );
      if (rateLimitError) return rateLimitError;
      const { data, error } = await adminClient.from("profiles")
        .update({ vault_pin_hash: await hashPanicPin(payload.pin) })
        .eq("id", userData.user.id)
        .select("id")
        .maybeSingle();
      if (error) {
        console.error("Could not save the Vault PIN:", error);
        return jsonResponse(500, { message: "The Vault PIN could not be saved." });
      }
      if (!data) return jsonResponse(404, { message: "Your account profile was not found." });
      return jsonResponse(200, { ok: true });
    }
    case "unlock_vault": {
      if (!isVaultPin(payload.pin)) {
        return jsonResponse(400, { message: "Enter your four-digit Vault PIN." });
      }
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Secret Vault is missing the service-role configuration.");
        return jsonResponse(503, { message: "Secret Vault is temporarily unavailable." });
      }
      const rateLimitError = await takeRateLimit(
        adminClient,
        `user:${userData.user.id}:vault-unlock`,
        5,
        900,
        "Vault PIN attempts",
      );
      if (rateLimitError) return rateLimitError;
      const { data: profile, error: profileError } = await adminClient.from("profiles")
        .select("vault_pin_hash")
        .eq("id", userData.user.id)
        .maybeSingle();
      if (profileError) {
        console.error("Could not verify the Vault PIN:", profileError);
        return jsonResponse(503, { message: "Secret Vault is temporarily unavailable." });
      }
      if (!profile) return jsonResponse(404, { message: "Your account profile was not found." });
      if (typeof profile.vault_pin_hash !== "string") {
        return jsonResponse(409, { message: "Set a Vault PIN before opening Secret Vault." });
      }
      if (!await verifyPanicPin(payload.pin, profile.vault_pin_hash)) {
        return jsonResponse(401, { message: "The Vault PIN is incorrect." });
      }

      const { data: vaultMessages, error: messagesError } = await adminClient.from("vault_messages")
        .select("id,sender_id,created_at,media_url,media_type")
        .eq("receiver_id", userData.user.id)
        .order("created_at", { ascending: false })
        .limit(50);
      if (messagesError) {
        console.error("Could not load Secret Vault media:", messagesError);
        return jsonResponse(500, { message: "Secret Vault media could not be loaded." });
      }

      const media = [];
      for (const message of vaultMessages ?? []) {
        const { data: signed, error } = await adminClient.storage.from("vault-media")
          .createSignedUrl(message.media_url, 60);
        if (error || !signed?.signedUrl) {
          console.error("Could not create a short-lived Secret Vault URL:", error);
          return jsonResponse(500, { message: "Secret Vault media could not be opened." });
        }
        media.push({
          id: message.id,
          sender_id: message.sender_id,
          created_at: message.created_at,
          media_type: message.media_type,
          signed_url: signed.signedUrl,
        });
      }
      return jsonResponse(200, { media });
    }
    case "send_vault_media": {
      const media = payload.media;
      const mediaExtension = isFile(media) ? directMessageMediaExtensions[media.type] : undefined;
      if (
        !isUuid(payload.conversation_id)
        || !isFile(media)
        || !mediaExtension
        || media.size < 1
        || media.size > 20 * 1024 * 1024
      ) {
        return jsonResponse(400, { message: "Choose an image or video under 20 MB to send to Secret Vault." });
      }
      const access = await authorizeConversation(payload.conversation_id, "send");
      if ("response" in access) return access.response;

      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Secret Vault is missing the service-role configuration.");
        return jsonResponse(503, { message: "Secret Vault is temporarily unavailable." });
      }
      const objectPath = `${userData.user.id}/vault/${access.receiverId}/${crypto.randomUUID()}.${mediaExtension}`;
      const { error: uploadError } = await adminClient.storage.from("vault-media")
        .upload(objectPath, media, { contentType: media.type, upsert: false });
      if (uploadError) {
        console.error("Could not upload Secret Vault media:", uploadError);
        return jsonResponse(500, { message: "The media could not be uploaded to Secret Vault." });
      }
      const { error: insertError } = await adminClient.from("vault_messages").insert({
        sender_id: userData.user.id,
        receiver_id: access.receiverId,
        media_url: objectPath,
        media_type: media.type,
      });
      if (insertError) {
        console.error("Could not save the Secret Vault message:", insertError);
        const { error: cleanupError } = await adminClient.storage.from("vault-media").remove([objectPath]);
        if (cleanupError) console.error("Could not remove the failed Secret Vault upload:", cleanupError);
        return jsonResponse(500, { message: "The media could not be saved to Secret Vault." });
      }
      return jsonResponse(200, { ok: true });
    }
    case "sign_dm_media":
    case "open_vanish_media": {
      if (!isUuid(payload.message_id)) {
        return jsonResponse(400, { message: "Choose a valid message." });
      }
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Private message media is missing the service-role configuration.");
        return jsonResponse(503, { message: "Private media is temporarily unavailable." });
      }
      const { data: message, error: messageError } = await adminClient.from("direct_messages")
        .select("id,conversation_id,sender_id,media_path,media_type,is_vanish_mode,vanish_viewed_at,created_at")
        .eq("id", payload.message_id)
        .maybeSingle();
      if (messageError) {
        console.error("Could not verify private message media:", messageError);
        return jsonResponse(503, { message: "Private media is temporarily unavailable." });
      }
      if (!message?.media_path || !message.media_type) {
        return jsonResponse(404, { message: "This message has no attached media." });
      }
      const access = await authorizeConversation(message.conversation_id, "read");
      if ("response" in access) return access.response;
      const isRecipient = message.sender_id !== userData.user.id;
      const openingVanish = body.action === "open_vanish_media";
      const pathPrefix = `${message.sender_id}/dm/${message.conversation_id}/`;
      if (!message.media_path.startsWith(pathPrefix)) {
        return jsonResponse(404, { message: "This message has no attached media." });
      }
      const mediaType = message.media_type.split(";")[0]?.trim().toLowerCase();
      const storageBucket = mediaType.startsWith("audio/") ? "voice-notes" : "vault-media";
      if (
        (message.is_vanish_mode && isRecipient !== openingVanish)
        || (!message.is_vanish_mode && openingVanish)
      ) {
        return jsonResponse(403, { message: "This private media cannot be opened this way." });
      }

      if (openingVanish) {
        if (
          mediaType.startsWith("audio/")
          && Date.parse(message.created_at) + vanishVoiceNoteRetentionMs <= Date.now()
        ) {
          return jsonResponse(410, { message: "This vanish voice note has expired." });
        }
        if (message.vanish_viewed_at) {
          return jsonResponse(410, { message: "This vanish-mode media has already expired." });
        }
        const { data: signed, error: signError } = await adminClient.storage.from(storageBucket)
          .createSignedUrl(message.media_path, 15);
        if (signError || !signed?.signedUrl) {
          console.error("Could not create a vanish-mode media URL:", signError);
          return jsonResponse(500, { message: "This vanish-mode media could not be opened." });
        }
        const { data: updated, error: updateError } = await adminClient.from("direct_messages")
          .update({ vanish_viewed_at: new Date().toISOString() })
          .eq("id", message.id)
          .is("vanish_viewed_at", null)
          .select("id")
          .maybeSingle();
        if (updateError) {
          console.error("Could not mark vanish-mode media as opened:", updateError);
          return jsonResponse(500, { message: "This vanish-mode media could not be opened." });
        }
        if (!updated) return jsonResponse(410, { message: "This vanish-mode media has already expired." });
        return jsonResponse(200, { signed_url: signed.signedUrl, expires_in: 10 });
      }

      if (message.is_vanish_mode && mediaType.startsWith("audio/") && message.vanish_viewed_at) {
        return jsonResponse(410, { message: "This vanish voice note has already expired." });
      }
      const { data: signed, error: signError } = await adminClient.storage.from(storageBucket)
        .createSignedUrl(message.media_path, 60);
      if (signError || !signed?.signedUrl) {
        console.error("Could not create a private message media URL:", signError);
        return jsonResponse(500, { message: "Private media could not be opened." });
      }
      return jsonResponse(200, { signed_url: signed.signedUrl, expires_in: 60 });
    }
    case "expire_vanish_voice_note": {
      if (!isUuid(payload.message_id)) {
        return jsonResponse(400, { message: "Choose a valid voice note." });
      }
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Vanish voice-note cleanup is missing the service-role configuration.");
        return jsonResponse(503, { message: "Voice-note cleanup is temporarily unavailable." });
      }
      const { data: message, error: messageError } = await adminClient.from("direct_messages")
        .select("id,conversation_id,sender_id,media_path,media_type,is_vanish_mode,vanish_viewed_at")
        .eq("id", payload.message_id)
        .maybeSingle();
      if (messageError) {
        console.error("Could not verify the expired voice note:", messageError);
        return jsonResponse(503, { message: "Voice-note cleanup is temporarily unavailable." });
      }
      if (!message?.media_path || !message.media_type?.startsWith("audio/") || !message.is_vanish_mode) {
        return jsonResponse(404, { message: "This is not a vanish voice note." });
      }
      const access = await authorizeConversation(message.conversation_id, "read");
      if ("response" in access) return access.response;
      if (message.sender_id === userData.user.id || !message.vanish_viewed_at) {
        return jsonResponse(403, { message: "Only an opened vanish voice note can be expired." });
      }
      const pathPrefix = `${message.sender_id}/dm/${message.conversation_id}/`;
      if (!message.media_path.startsWith(pathPrefix)) {
        return jsonResponse(404, { message: "This voice note has no valid storage path." });
      }
      const { error: queueError } = await adminClient.from("storage_cleanup_queue").upsert({
        bucket_id: "voice-notes",
        object_path: message.media_path,
        delete_after: new Date().toISOString(),
      }, { onConflict: "bucket_id,object_path" });
      if (queueError) {
        console.error("Could not queue the expired vanish voice note:", queueError);
        return jsonResponse(500, { message: "The expired voice note could not be queued for cleanup." });
      }
      return jsonResponse(200, { ok: true });
    }
    case "report_vanish_screenshot": {
      if (!isUuid(payload.message_id)) {
        return jsonResponse(400, { message: "Choose a valid vanish-mode message." });
      }
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Screenshot alerts are missing the service-role configuration.");
        return jsonResponse(503, { message: "Screenshot alerts are temporarily unavailable." });
      }
      const rateLimitError = await takeRateLimit(
        adminClient,
        `user:${userData.user.id}:vanish-screenshot-alerts`,
        30,
        3600,
        "screenshot alerts",
      );
      if (rateLimitError) return rateLimitError;
      const { data: message, error: messageError } = await adminClient.from("direct_messages")
        .select("id,conversation_id,sender_id,is_vanish_mode,vanish_viewed_at")
        .eq("id", payload.message_id)
        .maybeSingle();
      if (messageError) {
        console.error("Could not verify the vanish-mode screenshot alert:", messageError);
        return jsonResponse(503, { message: "Screenshot alerts are temporarily unavailable." });
      }
      if (!message || !message.is_vanish_mode || !message.vanish_viewed_at || message.sender_id === userData.user.id) {
        return jsonResponse(403, { message: "This message is not eligible for a screenshot alert." });
      }
      const access = await authorizeConversation(message.conversation_id, "read");
      if ("response" in access) return access.response;
      const { error: notificationError } = await adminClient.from("notifications").upsert({
        recipient_id: message.sender_id,
        actor_id: userData.user.id,
        type: "screenshot_alert",
        direct_message_id: message.id,
      }, { onConflict: "recipient_id,direct_message_id,type", ignoreDuplicates: true });
      if (notificationError) {
        console.error("Could not create the vanish-mode screenshot notification:", notificationError);
        return jsonResponse(500, { message: "The screenshot alert could not be sent." });
      }
      return jsonResponse(200, { ok: true });
    }
    case "panic_lock":
    case "panic_unlock": {
      const unlocking = body.action === "panic_unlock";
      if (!isPanicPin(payload.pin)) {
        return jsonResponse(400, { message: "Enter a PIN with 6 to 12 digits." });
      }

      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Account protection is missing the service-role configuration.");
        return jsonResponse(503, { message: "Account protection is temporarily unavailable." });
      }
      const rateLimitError = await takeRateLimit(
        adminClient,
        `user:${userData.user.id}:${body.action}`,
        5,
        900,
        unlocking ? "Panic PIN attempts" : "Panic lock attempts",
      );
      if (rateLimitError) return rateLimitError;

      const { data: profile, error: profileError } = await adminClient.from("profiles")
        .select("panic_pin")
        .eq("id", userData.user.id)
        .maybeSingle();
      if (profileError) {
        console.error("Could not verify the Panic PIN:", profileError);
        return jsonResponse(503, { message: "Account protection is temporarily unavailable." });
      }
      if (!profile) return jsonResponse(404, { message: "Your account profile was not found." });
      if (typeof profile.panic_pin !== "string") {
        return jsonResponse(409, { message: "Set a Panic PIN in Privacy settings first." });
      }
      if (!await verifyPanicPin(payload.pin, profile.panic_pin)) {
        return jsonResponse(401, { message: "The Panic PIN is incorrect." });
      }

      const locked = !unlocking;
      const { data, error } = await adminClient.from("profiles")
        .update({ is_panicked: locked })
        .eq("id", userData.user.id)
        .select("id")
        .maybeSingle();
      if (error) {
        console.error(`Could not ${unlocking ? "unlock" : "lock"} the account:`, error);
        return jsonResponse(500, { message: `The account could not be ${unlocking ? "unlocked" : "locked"}.` });
      }
      if (!data) return jsonResponse(404, { message: "Your account profile was not found." });
      return jsonResponse(200, { ok: true, is_panicked: locked });
    }
    case "send_recommendation": {
      if (
        !isUuid(payload.to_user_id)
        || !isText(payload.text, 2000)
        || !isText(payload.relationship, 120)
        || payload.to_user_id === userData.user.id
      ) {
        return jsonResponse(400, { message: "Enter a relationship and recommendation, then choose a different member." });
      }
      const accessError = await requireVerifiedCommunityMember("Recommendations", "recommendations");
      if (accessError) return accessError;
      const { data: canViewRecipient, error: visibilityError } = await userClient.rpc(
        "can_view_social_profile",
        { target_user_id: payload.to_user_id },
      );
      if (visibilityError) {
        console.error("Could not check the recommendation recipient's profile visibility:", visibilityError);
        return jsonResponse(503, { message: "Recommendations are temporarily unavailable." });
      }
      if (canViewRecipient !== true) {
        return jsonResponse(404, { message: "This member is not available for a recommendation." });
      }
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Recommendations are missing the service-role configuration.");
        return jsonResponse(503, { message: "Recommendations are temporarily unavailable." });
      }
      const { data: recipient, error: recipientError } = await adminClient.from("profiles")
        .select("id,role,deleted_at")
        .eq("id", payload.to_user_id)
        .maybeSingle();
      if (recipientError) {
        console.error("Could not load the recommendation recipient:", recipientError);
        return jsonResponse(500, { message: "The recommendation recipient could not be checked." });
      }
      if (!recipient || recipient.role !== "genz" || recipient.deleted_at !== null) {
        return jsonResponse(404, { message: "This member is not available for a recommendation." });
      }
      const suppressed = await areSocialUsersBlockedOrMuted(adminClient, userData.user.id, payload.to_user_id);
      if (suppressed === null) {
        return jsonResponse(503, { message: "Recommendations are temporarily unavailable." });
      }
      if (suppressed) {
        return jsonResponse(404, { message: "This member is not available for a recommendation." });
      }
      const rateLimitError = await takeRateLimit(
        adminClient,
        `user:${userData.user.id}:recommendations_sent`,
        10,
        86400,
        "recommendations",
      );
      if (rateLimitError) return rateLimitError;
      const { data: recommendation, error: insertError } = await adminClient.from("recommendations")
        .insert({
          from_user_id: userData.user.id,
          to_user_id: payload.to_user_id,
          text: payload.text.trim(),
          relationship: payload.relationship.trim(),
        })
        .select("id")
        .single();
      if (insertError?.code === "23505") {
        return jsonResponse(409, { message: "You’ve already sent this member a recommendation." });
      }
      if (insertError || !recommendation) {
        console.error("Could not send the recommendation:", insertError);
        return jsonResponse(500, { message: "The recommendation could not be sent." });
      }
      return jsonResponse(200, { ok: true, recommendation_id: recommendation.id });
    }
    case "update_recommendation_status": {
      if (!isUuid(payload.recommendation_id) || (payload.status !== "approved" && payload.status !== "rejected")) {
        return jsonResponse(400, { message: "Choose a valid recommendation action." });
      }
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Recommendation settings are missing the service-role configuration.");
        return jsonResponse(503, { message: "Recommendation settings are temporarily unavailable." });
      }
      const { data: pendingRecommendation, error: pendingError } = await adminClient.from("recommendations")
        .select("from_user_id")
        .eq("id", payload.recommendation_id)
        .eq("to_user_id", userData.user.id)
        .eq("status", "pending")
        .maybeSingle();
      if (pendingError) {
        console.error("Could not load the pending recommendation:", pendingError);
        return jsonResponse(500, { message: "The recommendation could not be checked." });
      }
      if (!pendingRecommendation) {
        return jsonResponse(404, { message: "This pending recommendation could not be found." });
      }
      const suppressed = await areSocialUsersBlockedOrMuted(
        adminClient,
        userData.user.id,
        pendingRecommendation.from_user_id,
      );
      if (suppressed === null) {
        return jsonResponse(503, { message: "Recommendation settings are temporarily unavailable." });
      }
      if (suppressed) {
        return jsonResponse(404, { message: "This pending recommendation could not be found." });
      }
      const { data: recommendation, error: updateError } = await adminClient.from("recommendations")
        .update({ status: payload.status })
        .eq("id", payload.recommendation_id)
        .eq("to_user_id", userData.user.id)
        .eq("status", "pending")
        .select("id")
        .maybeSingle();
      if (updateError) {
        console.error("Could not update recommendation status:", updateError);
        return jsonResponse(500, { message: "The recommendation could not be updated." });
      }
      if (!recommendation) {
        return jsonResponse(404, { message: "This pending recommendation could not be found." });
      }
      return jsonResponse(200, { ok: true });
    }
    case "endorse_skill": {
      if (!isUuid(payload.skill_id)) {
        return jsonResponse(400, { message: "Choose a valid skill to endorse." });
      }
      const accessError = await requireVerifiedCommunityMember("Skill endorsements", "skill endorsements");
      if (accessError) return accessError;
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Skill endorsements are missing the service-role configuration.");
        return jsonResponse(503, { message: "Skill endorsements are temporarily unavailable." });
      }
      const rateLimitError = await takeRateLimit(
        adminClient,
        `user:${userData.user.id}:skill_endorsements`,
        50,
        86400,
        "skill endorsements",
      );
      if (rateLimitError) return rateLimitError;
      const { data: skill, error: skillError } = await userClient.from("skills")
        .select("id,profile_id")
        .eq("id", payload.skill_id)
        .maybeSingle();
      if (skillError) {
        console.error("Could not check skill visibility before endorsement:", skillError);
        return jsonResponse(500, { message: "This skill could not be checked." });
      }
      if (!skill || skill.profile_id === userData.user.id) {
        return jsonResponse(404, { message: "This skill is not available for endorsement." });
      }
      const suppressed = await areSocialUsersBlockedOrMuted(adminClient, userData.user.id, skill.profile_id);
      if (suppressed === null) {
        return jsonResponse(503, { message: "Skill endorsements are temporarily unavailable." });
      }
      if (suppressed) {
        return jsonResponse(404, { message: "This skill is not available for endorsement." });
      }
      const { data: existingEndorsement, error: existingError } = await adminClient.from("skill_endorsements")
        .select("skill_id")
        .eq("skill_id", payload.skill_id)
        .eq("endorser_id", userData.user.id)
        .maybeSingle();
      if (existingError) {
        console.error("Could not check existing skill endorsement:", existingError);
        return jsonResponse(500, { message: "The skill endorsement could not be updated." });
      }
      let endorsed: boolean;
      if (existingEndorsement) {
        const { error: deleteError } = await adminClient.from("skill_endorsements")
          .delete()
          .eq("skill_id", payload.skill_id)
          .eq("endorser_id", userData.user.id);
        if (deleteError) {
          console.error("Could not remove the skill endorsement:", deleteError);
          return jsonResponse(500, { message: "The skill endorsement could not be updated." });
        }
        endorsed = false;
      } else {
        const { error: insertError } = await adminClient.from("skill_endorsements").insert({
          skill_id: payload.skill_id,
          endorser_id: userData.user.id,
        });
        if (insertError && insertError.code !== "23505") {
          console.error("Could not add the skill endorsement:", insertError);
          return jsonResponse(500, { message: "The skill endorsement could not be saved." });
        }
        endorsed = true;
      }
      const { data: updatedSkill, error: countError } = await adminClient.from("skills")
        .select("endorsement_count")
        .eq("id", payload.skill_id)
        .maybeSingle();
      if (countError || !updatedSkill || typeof updatedSkill.endorsement_count !== "number") {
        console.error("Could not read the skill endorsement count:", countError);
        return jsonResponse(500, { message: "The skill endorsement count could not be loaded." });
      }
      return jsonResponse(200, {
        ok: true,
        endorsed,
        endorsement_count: updatedSkill.endorsement_count,
      });
    }
    case "add_experience":
    case "update_experience":
    case "delete_experience":
    case "add_education":
    case "update_education":
    case "delete_education":
    case "add_skill":
    case "update_skill":
    case "delete_skill":
      return await handleProfessionalProfileMutation(body.action);
    case "create_article": {
      const articleId = payload.article_id === null || payload.article_id === ""
        ? undefined
        : payload.article_id;
      const cover = payload.cover === null ? null : payload.cover;
      const removeCover = payload.remove_cover === true || payload.remove_cover === "true";
      const coverExtension = isFile(cover) ? articleCoverFileTypes[cover.type] : undefined;
      if (
        (articleId !== undefined && !isUuid(articleId))
        || !isText(payload.title, 180)
        || payload.title.trim().length < 2
        || !isArticleSlug(payload.slug)
        || typeof payload.body_md !== "string"
        || payload.body_md.length > 50000
        || (payload.status !== "draft" && payload.status !== "published")
        || (payload.status === "published" && payload.body_md.trim().length === 0)
        || (cover !== null && !isFile(cover))
        || (isFile(cover) && (!coverExtension || cover.size < 1 || cover.size > 5 * 1024 * 1024))
        || (removeCover && cover !== null)
      ) {
        return jsonResponse(400, { message: "Enter a title, valid URL, and valid Markdown article content." });
      }
      const accessError = await requireVerifiedCommunityMember("Article writing", "long-form articles");
      if (accessError) return accessError;
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Article writing is missing the service-role configuration.");
        return jsonResponse(503, { message: "Article writing is temporarily unavailable." });
      }
      const rateLimitError = await takeRateLimit(
        adminClient,
        `user:${userData.user.id}:${articleId ? "articles_updated" : "articles_created"}`,
        articleId ? 20 : 5,
        86400,
        articleId ? "article updates" : "article creation",
      );
      if (rateLimitError) return rateLimitError;

      let existingArticle: {
        cover_url: string | null;
        published_at: string | null;
      } | null = null;
      if (articleId) {
        const { data: existing, error: existingError } = await adminClient.from("articles")
          .select("cover_url,published_at")
          .eq("id", articleId)
          .eq("author_id", userData.user.id)
          .maybeSingle();
        if (existingError) {
          console.error("Could not load the article draft:", existingError);
          return jsonResponse(500, { message: "The article could not be loaded." });
        }
        if (!existing) return jsonResponse(404, { message: "This article could not be found." });
        existingArticle = existing;
      }

      const resolvedArticleId = articleId ?? crypto.randomUUID();
      let coverPath = existingArticle?.cover_url ?? null;
      let uploadedCoverPath: string | null = null;
      if (isFile(cover) && coverExtension) {
        uploadedCoverPath = `${userData.user.id}/${resolvedArticleId}/${crypto.randomUUID()}.${coverExtension}`;
        const { error: coverUploadError } = await adminClient.storage.from("article-covers")
          .upload(uploadedCoverPath, cover, { contentType: cover.type, upsert: false });
        if (coverUploadError) {
          console.error("Could not upload the article cover:", coverUploadError);
          return jsonResponse(500, { message: "The article cover could not be uploaded." });
        }
        coverPath = uploadedCoverPath;
      } else if (removeCover) {
        coverPath = null;
      }

      const publishedAt = payload.status === "published"
        ? existingArticle?.published_at ?? new Date().toISOString()
        : null;
      const articleValues = {
        title: payload.title.trim(),
        slug: payload.slug,
        cover_url: coverPath,
        body_md: payload.body_md,
        status: payload.status,
        published_at: publishedAt,
      };
      if (articleId) {
        const { data: updatedArticle, error: updateError } = await adminClient.from("articles")
          .update(articleValues)
          .eq("id", articleId)
          .eq("author_id", userData.user.id)
          .select("id,slug,status,cover_url")
          .maybeSingle();
        if (updateError || !updatedArticle) {
          if (uploadedCoverPath) {
            const { error: cleanupError } = await adminClient.storage.from("article-covers").remove([uploadedCoverPath]);
            if (cleanupError) console.error("Could not clean up an unlinked article cover:", cleanupError);
          }
          if (updateError?.code === "23505") {
            return jsonResponse(409, { message: "That article URL is already in use." });
          }
          if (updateError) console.error("Could not update the article:", updateError);
          return jsonResponse(updateError ? 500 : 404, {
            message: updateError ? "The article could not be saved." : "This article could not be found.",
          });
        }
        if (existingArticle?.cover_url && existingArticle.cover_url !== coverPath) {
          const { error: cleanupError } = await adminClient.storage.from("article-covers")
            .remove([existingArticle.cover_url]);
          if (cleanupError) console.error("Could not remove the replaced article cover:", cleanupError);
        }
        return jsonResponse(200, {
          ok: true,
          article_id: updatedArticle.id,
          slug: updatedArticle.slug,
          status: updatedArticle.status,
          cover_url: updatedArticle.cover_url,
        });
      }

      const { data: article, error: insertError } = await adminClient.from("articles").insert({
        id: resolvedArticleId,
        author_id: userData.user.id,
        ...articleValues,
      }).select("id,slug,status,cover_url").single();
      if (insertError || !article) {
        if (uploadedCoverPath) {
          const { error: cleanupError } = await adminClient.storage.from("article-covers").remove([uploadedCoverPath]);
          if (cleanupError) console.error("Could not clean up an unlinked article cover:", cleanupError);
        }
        if (insertError?.code === "23505") {
          return jsonResponse(409, { message: "That article URL is already in use." });
        }
        console.error("Could not create the article:", insertError);
        return jsonResponse(500, { message: "The article could not be saved." });
      }
      return jsonResponse(200, {
        ok: true,
        article_id: article.id,
        slug: article.slug,
        status: article.status,
        cover_url: article.cover_url,
      });
    }
    case "like_article": {
      if (!isUuid(payload.article_id)) {
        return jsonResponse(400, { message: "Choose a valid article." });
      }
      const accessError = await requireVerifiedCommunityMember("Article likes", "long-form articles");
      if (accessError) return accessError;
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Article likes are missing the service-role configuration.");
        return jsonResponse(503, { message: "Article likes are temporarily unavailable." });
      }
      const rateLimitError = await takeRateLimit(
        adminClient,
        `user:${userData.user.id}:article_likes`,
        100,
        3600,
        "article likes",
      );
      if (rateLimitError) return rateLimitError;
      const { data: article, error: articleError } = await userClient.from("articles")
        .select("id")
        .eq("id", payload.article_id)
        .eq("status", "published")
        .maybeSingle();
      if (articleError) {
        console.error("Could not check the article before liking:", articleError);
        return jsonResponse(500, { message: "This article could not be checked." });
      }
      if (!article) return jsonResponse(404, { message: "This article could not be found." });

      const { data: existingLike, error: existingLikeError } = await adminClient.from("article_likes")
        .select("article_id")
        .eq("article_id", payload.article_id)
        .eq("user_id", userData.user.id)
        .maybeSingle();
      if (existingLikeError) {
        console.error("Could not check the article like:", existingLikeError);
        return jsonResponse(500, { message: "The article like could not be updated." });
      }
      if (existingLike) {
        const { error: deleteError } = await adminClient.from("article_likes")
          .delete()
          .eq("article_id", payload.article_id)
          .eq("user_id", userData.user.id);
        if (deleteError) {
          console.error("Could not remove the article like:", deleteError);
          return jsonResponse(500, { message: "The article like could not be updated." });
        }
        return jsonResponse(200, { ok: true, liked: false });
      }
      const { error: insertError } = await adminClient.from("article_likes").insert({
        article_id: payload.article_id,
        user_id: userData.user.id,
      });
      if (insertError && insertError.code !== "23505") {
        console.error("Could not like the article:", insertError);
        return jsonResponse(500, { message: "The article like could not be saved." });
      }
      return jsonResponse(200, { ok: true, liked: true });
    }
    case "comment_article": {
      if (!isUuid(payload.article_id) || !isText(payload.body, 3000)) {
        return jsonResponse(400, { message: "Write a comment of 3,000 characters or fewer." });
      }
      const accessError = await requireVerifiedCommunityMember("Article comments", "long-form articles");
      if (accessError) return accessError;
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Article comments are missing the service-role configuration.");
        return jsonResponse(503, { message: "Article comments are temporarily unavailable." });
      }
      const rateLimitError = await takeRateLimit(
        adminClient,
        `user:${userData.user.id}:article_comments`,
        30,
        3600,
        "article comments",
      );
      if (rateLimitError) return rateLimitError;
      const { data: article, error: articleError } = await userClient.from("articles")
        .select("id")
        .eq("id", payload.article_id)
        .eq("status", "published")
        .maybeSingle();
      if (articleError) {
        console.error("Could not check the article before commenting:", articleError);
        return jsonResponse(500, { message: "This article could not be checked." });
      }
      if (!article) return jsonResponse(404, { message: "This article could not be found." });
      const { data: comment, error: commentError } = await adminClient.from("article_comments").insert({
        article_id: payload.article_id,
        author_id: userData.user.id,
        body: payload.body.trim(),
      }).select("id").single();
      if (commentError || !comment) {
        console.error("Could not add the article comment:", commentError);
        return jsonResponse(500, { message: "The comment could not be saved." });
      }
      return jsonResponse(200, { ok: true, comment_id: comment.id });
    }
    case "create_job": {
      if (
        !isText(payload.title, 120)
        || payload.title.trim().length < 2
        || typeof payload.description !== "string"
        || payload.description.trim().length < 1
        || payload.description.length > 10000
        || typeof payload.location !== "string"
        || payload.location.length > 180
        || typeof payload.is_remote !== "boolean"
        || !isJobEmploymentType(payload.employment_type)
        || (payload.salary_range !== undefined
          && (typeof payload.salary_range !== "string" || payload.salary_range.length > 120))
        || (payload.page_id !== undefined && payload.page_id !== null && !isUuid(payload.page_id))
      ) {
        return jsonResponse(400, { message: "Enter valid job details." });
      }
      const accessError = await requireVerifiedCommunityMember("Job creation", "job listings");
      if (accessError) return accessError;
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Job creation is missing the service-role configuration.");
        return jsonResponse(503, { message: "Job creation is temporarily unavailable." });
      }
      const rateLimitError = await takeRateLimit(
        adminClient,
        `user:${userData.user.id}:jobs_created`,
        10,
        86400,
        "job creation",
      );
      if (rateLimitError) return rateLimitError;

      const pageId = typeof payload.page_id === "string" ? payload.page_id : null;
      if (pageId) {
        const { data: pageAdmin, error: pageAdminError } = await adminClient.from("page_admins")
          .select("role")
          .eq("page_id", pageId)
          .eq("user_id", userData.user.id)
          .maybeSingle();
        if (pageAdminError) {
          console.error("Could not check the job Page poster:", pageAdminError);
          return jsonResponse(500, { message: "The job poster could not be checked." });
        }
        if (!pageAdmin || (pageAdmin.role !== "owner" && pageAdmin.role !== "editor")) {
          return jsonResponse(403, { message: "You cannot post a job as this Page." });
        }
      }

      const { data: job, error } = await adminClient.from("jobs").insert({
        page_id: pageId,
        posted_by: userData.user.id,
        title: payload.title.trim(),
        description: payload.description.trim(),
        location: payload.location.trim(),
        is_remote: payload.is_remote,
        employment_type: payload.employment_type,
        salary_range: typeof payload.salary_range === "string" ? payload.salary_range.trim() : "",
        status: "open",
      }).select("id").single();
      if (error || !job) {
        console.error("Could not create the job listing:", error);
        return jsonResponse(500, { message: "The job listing could not be created." });
      }
      return jsonResponse(200, { ok: true, job_id: job.id });
    }
    case "upload_resume": {
      const resume = payload.resume;
      const resumeExtension = isFile(resume) ? resumeFileTypes[resume.type] : undefined;
      if (!isFile(resume) || !resumeExtension || resume.size < 1 || resume.size > 5 * 1024 * 1024) {
        return jsonResponse(400, { message: "Choose a PDF, DOC, or DOCX resume no larger than 5 MB." });
      }
      const accessError = await requireVerifiedCommunityMember("Resume upload", "resume management");
      if (accessError) return accessError;
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Resume uploads are missing the service-role configuration.");
        return jsonResponse(503, { message: "Resume uploads are temporarily unavailable." });
      }
      const rateLimitError = await takeRateLimit(
        adminClient,
        `user:${userData.user.id}:resumes_uploaded`,
        5,
        86400,
        "resume uploads",
      );
      if (rateLimitError) return rateLimitError;

      const { data: currentPrimary, error: primaryError } = await adminClient.from("resumes")
        .select("id")
        .eq("user_id", userData.user.id)
        .eq("is_primary", true)
        .maybeSingle();
      if (primaryError) {
        console.error("Could not check the current primary resume:", primaryError);
        return jsonResponse(500, { message: "Your resume could not be saved." });
      }

      const resumePath = `${userData.user.id}/${crypto.randomUUID()}.${resumeExtension}`;
      const { error: uploadError } = await adminClient.storage.from("resumes")
        .upload(resumePath, resume, { contentType: resume.type, upsert: false });
      if (uploadError) {
        console.error("Could not upload the managed resume:", uploadError);
        return jsonResponse(500, { message: "Your resume could not be uploaded." });
      }

      const { data: resumeRecord, error: insertError } = await adminClient.from("resumes").insert({
        user_id: userData.user.id,
        url: resumePath,
        filename: safeResumeFilename(resume.name),
      }).select("id").single();
      if (insertError || !resumeRecord) {
        const { error: cleanupError } = await adminClient.storage.from("resumes").remove([resumePath]);
        if (cleanupError) console.error("Could not clean up an unlinked managed resume:", cleanupError);
        console.error("Could not save managed resume metadata:", insertError);
        return jsonResponse(500, { message: "Your resume could not be saved." });
      }

      const isPrimary = !currentPrimary;
      if (isPrimary) {
        const { error: setPrimaryError } = await adminClient.rpc("set_primary_resume", {
          target_user_id: userData.user.id,
          target_resume_id: resumeRecord.id,
        });
        if (setPrimaryError) {
          const { error: rowCleanupError } = await adminClient.from("resumes").delete().eq("id", resumeRecord.id);
          if (rowCleanupError) console.error("Could not clean up an unselected resume record:", rowCleanupError);
          const { error: fileCleanupError } = await adminClient.storage.from("resumes").remove([resumePath]);
          if (fileCleanupError) console.error("Could not clean up an unselected resume file:", fileCleanupError);
          console.error("Could not select the initial primary resume:", setPrimaryError);
          return jsonResponse(500, { message: "Your resume could not be saved as primary." });
        }
      }
      return jsonResponse(200, {
        ok: true,
        resume_id: resumeRecord.id,
        filename: safeResumeFilename(resume.name),
        is_primary: isPrimary,
      });
    }
    case "set_primary_resume": {
      if (!isUuid(payload.resume_id)) {
        return jsonResponse(400, { message: "Choose a valid resume." });
      }
      const accessError = await requireVerifiedCommunityMember("Primary resume update", "resume management");
      if (accessError) return accessError;
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Primary resume updates are missing the service-role configuration.");
        return jsonResponse(503, { message: "Your primary resume could not be updated." });
      }
      const { data: resumeRecord, error: resumeError } = await adminClient.from("resumes")
        .select("id,url")
        .eq("id", payload.resume_id)
        .eq("user_id", userData.user.id)
        .maybeSingle();
      if (resumeError) {
        console.error("Could not load the requested primary resume:", resumeError);
        return jsonResponse(500, { message: "Your primary resume could not be updated." });
      }
      if (!resumeRecord || !isManagedResumeObjectPath(resumeRecord.url, userData.user.id)) {
        return jsonResponse(404, { message: "That resume could not be found." });
      }
      const { error: setPrimaryError } = await adminClient.rpc("set_primary_resume", {
        target_user_id: userData.user.id,
        target_resume_id: resumeRecord.id,
      });
      if (setPrimaryError) {
        console.error("Could not set the primary resume:", setPrimaryError);
        return jsonResponse(500, { message: "Your primary resume could not be updated." });
      }
      return jsonResponse(200, { ok: true });
    }
    case "delete_resume": {
      if (!isUuid(payload.resume_id)) {
        return jsonResponse(400, { message: "Choose a valid resume." });
      }
      const accessError = await requireVerifiedCommunityMember("Resume deletion", "resume management");
      if (accessError) return accessError;
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Resume deletion is missing the service-role configuration.");
        return jsonResponse(503, { message: "Your resume could not be deleted." });
      }
      const { data: resumeRecord, error: resumeError } = await adminClient.from("resumes")
        .select("id,url")
        .eq("id", payload.resume_id)
        .eq("user_id", userData.user.id)
        .maybeSingle();
      if (resumeError) {
        console.error("Could not load the requested resume for deletion:", resumeError);
        return jsonResponse(500, { message: "Your resume could not be deleted." });
      }
      if (!resumeRecord || !isManagedResumeObjectPath(resumeRecord.url, userData.user.id)) {
        return jsonResponse(404, { message: "That resume could not be found." });
      }
      const { data: linkedApplications, error: applicationCheckError } = await adminClient.from("job_applications")
        .select("id")
        .eq("applicant_id", userData.user.id)
        .eq("resume_url", resumeRecord.url)
        .limit(1);
      if (applicationCheckError) {
        console.error("Could not check applications linked to the resume:", applicationCheckError);
        return jsonResponse(500, { message: "Your resume could not be deleted." });
      }
      if (linkedApplications?.length) {
        return jsonResponse(409, {
          message: "This resume is attached to a job application and cannot be deleted.",
        });
      }
      const { error: deleteError } = await adminClient.from("resumes")
        .delete()
        .eq("id", resumeRecord.id)
        .eq("user_id", userData.user.id);
      if (deleteError) {
        console.error("Could not delete the resume record:", deleteError);
        return jsonResponse(500, { message: "Your resume could not be deleted." });
      }
      const { error: storageError } = await adminClient.storage.from("resumes").remove([resumeRecord.url]);
      if (storageError) {
        console.error("The resume record was deleted but its file could not be removed:", storageError);
        return jsonResponse(500, { message: "The resume record was deleted, but its stored file could not be removed." });
      }
      return jsonResponse(200, { ok: true });
    }
    case "apply_job": {
      const resume = payload.resume;
      const resumeExtension = isFile(resume) ? resumeFileTypes[resume.type] : undefined;
      const hasResumeId = payload.resume_id !== undefined;
      if (
        !isUuid(payload.job_id)
        || typeof payload.cover_note !== "string"
        || payload.cover_note.length > 3000
        || (hasResumeId && (!isUuid(payload.resume_id) || isFile(resume)))
        || (!hasResumeId && (!isFile(resume) || !resumeExtension || resume.size < 1 || resume.size > 5 * 1024 * 1024))
      ) {
        return jsonResponse(400, { message: "Choose a saved resume or upload a PDF, DOC, or DOCX smaller than 5 MB." });
      }
      const accessError = await requireVerifiedCommunityMember("Job application", "job applications");
      if (accessError) return accessError;
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Job applications are missing the service-role configuration.");
        return jsonResponse(503, { message: "Job applications are temporarily unavailable." });
      }
      const rateLimitError = await takeRateLimit(
        adminClient,
        `user:${userData.user.id}:job_applications`,
        20,
        86400,
        "job applications",
      );
      if (rateLimitError) return rateLimitError;

      const { data: job, error: jobError } = await adminClient.from("jobs")
        .select("id,status")
        .eq("id", payload.job_id)
        .maybeSingle();
      if (jobError) {
        console.error("Could not check the job listing:", jobError);
        return jsonResponse(500, { message: "This job could not be checked." });
      }
      if (!job) return jsonResponse(404, { message: "This job listing could not be found." });
      if (job.status !== "open") return jsonResponse(409, { message: "This job is no longer accepting applications." });

      if (!hasResumeId) {
        const resumeRateLimitError = await takeRateLimit(
          adminClient,
          `user:${userData.user.id}:resumes_uploaded`,
          5,
          86400,
          "resume uploads",
        );
        if (resumeRateLimitError) return resumeRateLimitError;
      }

      let resumePath: string;
      let uploadedResumePath: string | null = null;
      if (hasResumeId && isUuid(payload.resume_id)) {
        const { data: resumeRecord, error: resumeError } = await adminClient.from("resumes")
          .select("url")
          .eq("id", payload.resume_id)
          .eq("user_id", userData.user.id)
          .maybeSingle();
        if (resumeError) {
          console.error("Could not load the selected application resume:", resumeError);
          return jsonResponse(500, { message: "The selected resume could not be checked." });
        }
        if (!resumeRecord || !isManagedResumeObjectPath(resumeRecord.url, userData.user.id)) {
          return jsonResponse(404, { message: "The selected resume could not be found." });
        }
        resumePath = resumeRecord.url;
      } else if (isFile(resume) && resumeExtension) {
        resumePath = `${userData.user.id}/${payload.job_id}/${crypto.randomUUID()}.${resumeExtension}`;
        const { error: uploadError } = await adminClient.storage.from("resumes")
          .upload(resumePath, resume, { contentType: resume.type, upsert: false });
        if (uploadError) {
          console.error("Could not upload the job applicant resume:", uploadError);
          return jsonResponse(500, { message: "Your resume could not be uploaded." });
        }
        uploadedResumePath = resumePath;
      } else {
        return jsonResponse(400, { message: "Choose a saved resume or upload a valid resume file." });
      }

      const { data: application, error: applicationError } = await adminClient.from("job_applications")
        .insert({
          job_id: payload.job_id,
          applicant_id: userData.user.id,
          resume_url: resumePath,
          cover_note: payload.cover_note.trim(),
        })
        .select("id")
        .single();
      if (applicationError || !application) {
        if (uploadedResumePath) {
          const { error: cleanupError } = await adminClient.storage.from("resumes").remove([uploadedResumePath]);
          if (cleanupError) console.error("Could not clean up an unlinked resume upload:", cleanupError);
        }
        if (applicationError?.code === "23505") {
          return jsonResponse(409, { message: "You have already applied to this job." });
        }
        console.error("Could not save the job application:", applicationError);
        return jsonResponse(500, { message: "Your job application could not be submitted." });
      }
      return jsonResponse(200, { ok: true, application_id: application.id });
    }
    case "update_application_status": {
      if (!isUuid(payload.application_id) || !isJobApplicationStatus(payload.status)) {
        return jsonResponse(400, { message: "Choose a valid application status." });
      }
      const accessError = await requireVerifiedCommunityMember("Application review", "job applications");
      if (accessError) return accessError;
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Application review is missing the service-role configuration.");
        return jsonResponse(503, { message: "Application review is temporarily unavailable." });
      }
      const { data: application, error: applicationError } = await adminClient.from("job_applications")
        .select("id,job_id")
        .eq("id", payload.application_id)
        .maybeSingle();
      if (applicationError) {
        console.error("Could not load the job application:", applicationError);
        return jsonResponse(500, { message: "The application could not be checked." });
      }
      if (!application) return jsonResponse(404, { message: "This application could not be found." });
      const { data: job, error: jobError } = await adminClient.from("jobs")
        .select("posted_by,page_id")
        .eq("id", application.job_id)
        .maybeSingle();
      if (jobError) {
        console.error("Could not load the job poster:", jobError);
        return jsonResponse(500, { message: "The job poster could not be checked." });
      }
      if (!job) return jsonResponse(404, { message: "This job listing could not be found." });
      const canManage = await isJobManager(adminClient, job);
      if (canManage === null) return jsonResponse(500, { message: "Application access could not be checked." });
      if (!canManage) return jsonResponse(403, { message: "You cannot review applications for this job." });

      const { error: updateError } = await adminClient.from("job_applications")
        .update({ status: payload.status })
        .eq("id", application.id);
      if (updateError) {
        console.error("Could not update the job application status:", updateError);
        return jsonResponse(500, { message: "The application status could not be updated." });
      }
      return jsonResponse(200, { ok: true });
    }
    case "list_job_applications": {
      if (!isUuid(payload.job_id)) {
        return jsonResponse(400, { message: "Choose a valid job listing." });
      }
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Job applications are missing the service-role configuration.");
        return jsonResponse(503, { message: "Job applications are temporarily unavailable." });
      }
      const { data: job, error: jobError } = await adminClient.from("jobs")
        .select("posted_by,page_id")
        .eq("id", payload.job_id)
        .maybeSingle();
      if (jobError) {
        console.error("Could not load the job poster:", jobError);
        return jsonResponse(500, { message: "The job poster could not be checked." });
      }
      if (!job) return jsonResponse(404, { message: "This job listing could not be found." });
      const canManage = await isJobManager(adminClient, job);
      if (canManage === null) return jsonResponse(500, { message: "Application access could not be checked." });
      if (!canManage) return jsonResponse(403, { message: "You cannot view applications for this job." });

      const { data: applications, error: applicationsError } = await adminClient.from("job_applications")
        .select("id,job_id,applicant_id,resume_url,cover_note,status,created_at")
        .eq("job_id", payload.job_id)
        .order("created_at", { ascending: false })
        .limit(100);
      if (applicationsError || !applications) {
        console.error("Could not load job applications:", applicationsError);
        return jsonResponse(500, { message: "The applications could not be loaded." });
      }
      const applicantIds = [...new Set(applications.map((application) => application.applicant_id))];
      const { data: profiles, error: profilesError } = applicantIds.length
        ? await adminClient.from("profiles").select("id,full_name,username").in("id", applicantIds)
        : { data: [], error: null };
      if (profilesError || !profiles) {
        console.error("Could not load applicant profiles:", profilesError);
        return jsonResponse(500, { message: "Applicant details could not be loaded." });
      }
      const profileById = new Map(profiles.map((profile) => [profile.id, profile]));
      const items: {
        id: string;
        applicant_id: string;
        applicant_name: string;
        username: string | null;
        cover_note: string;
        status: "submitted" | "reviewed" | "rejected" | "hired";
        created_at: string;
      }[] = [];
      for (const application of applications) {
        if (
          !isResumeObjectPath(application.resume_url, application.applicant_id, application.job_id)
          && !isManagedResumeObjectPath(application.resume_url, application.applicant_id)
        ) {
          console.error("A job application references a resume outside its owner folder.");
          return jsonResponse(500, { message: "An application resume could not be accessed." });
        }
        items.push({
          id: application.id,
          applicant_id: application.applicant_id,
          applicant_name: profileById.get(application.applicant_id)?.full_name ?? "Applicant",
          username: profileById.get(application.applicant_id)?.username ?? null,
          cover_note: application.cover_note,
          status: application.status,
          created_at: application.created_at,
        });
      }
      return jsonResponse(200, { applications: items });
    }
    case "get_job_resume_url": {
      if (!isUuid(payload.application_id)) {
        return jsonResponse(400, { message: "Choose a valid job application." });
      }
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Resume downloads are missing the service-role configuration.");
        return jsonResponse(503, { message: "Resume downloads are temporarily unavailable." });
      }
      const { data: application, error: applicationError } = await adminClient.from("job_applications")
        .select("job_id,applicant_id,resume_url")
        .eq("id", payload.application_id)
        .maybeSingle();
      if (applicationError) {
        console.error("Could not load the job application:", applicationError);
        return jsonResponse(500, { message: "The resume access could not be checked." });
      }
      if (!application) return jsonResponse(404, { message: "This application could not be found." });
      const { data: job, error: jobError } = await adminClient.from("jobs")
        .select("posted_by,page_id")
        .eq("id", application.job_id)
        .maybeSingle();
      if (jobError) {
        console.error("Could not load the job poster:", jobError);
        return jsonResponse(500, { message: "The resume access could not be checked." });
      }
      if (!job) return jsonResponse(404, { message: "This job listing could not be found." });
      const canManage = await isJobManager(adminClient, job);
      if (canManage === null) return jsonResponse(500, { message: "Resume access could not be checked." });
      if (!canManage && application.applicant_id !== userData.user.id) {
        return jsonResponse(403, { message: "You cannot download this resume." });
      }
      if (
        !isResumeObjectPath(application.resume_url, application.applicant_id, application.job_id)
        && !isManagedResumeObjectPath(application.resume_url, application.applicant_id)
      ) {
        console.error("A job application references a resume outside its owner folder.");
        return jsonResponse(500, { message: "This resume could not be accessed." });
      }
      const resumeExtension = application.resume_url.match(/\.(pdf|doc|docx)$/i)?.[1];
      if (!resumeExtension) {
        console.error("A job application references an unsupported resume file.");
        return jsonResponse(500, { message: "This resume could not be accessed." });
      }
      const { data: signed, error: signedError } = await adminClient.storage.from("resumes")
        .createSignedUrl(application.resume_url, 300, {
          download: `resume.${resumeExtension}`,
        });
      if (signedError || !signed) {
        console.error("Could not create a signed resume URL:", signedError);
        return jsonResponse(500, { message: "This resume could not be accessed." });
      }
      return jsonResponse(200, { url: signed.signedUrl });
    }
    case "create_event": {
      const coverUrl = pageImageUrl(payload.cover_url);
      if (
        !isText(payload.title, 120)
        || payload.title.trim().length < 2
        || typeof payload.description !== "string"
        || payload.description.length > 5000
        || coverUrl === undefined
        || typeof payload.location !== "string"
        || payload.location.length > 240
        || typeof payload.is_online !== "boolean"
        || !isEventTimeRange(payload.start_at, payload.end_at)
        || Date.parse(payload.start_at as string) <= Date.now()
        || (payload.page_id !== undefined && payload.page_id !== null && !isUuid(payload.page_id))
        || (payload.is_online && !isHttpsUrl(payload.location))
      ) {
        return jsonResponse(400, { message: "Enter valid event details and choose a future start and end time." });
      }
      const accessError = await requireVerifiedCommunityMember("Event creation", "event features");
      if (accessError) return accessError;
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Event creation is missing the service-role configuration.");
        return jsonResponse(503, { message: "Event creation is temporarily unavailable." });
      }
      const rateLimitError = await takeRateLimit(
        adminClient,
        `user:${userData.user.id}:events_created`,
        5,
        86400,
        "event creation",
      );
      if (rateLimitError) return rateLimitError;

      if (typeof payload.page_id === "string") {
        const { data: pageAdmin, error: pageAdminError } = await adminClient.from("page_admins")
          .select("role")
          .eq("page_id", payload.page_id)
          .eq("user_id", userData.user.id)
          .maybeSingle();
        if (pageAdminError) {
          console.error("Could not check the event Page host:", pageAdminError);
          return jsonResponse(500, { message: "The event host could not be checked." });
        }
        if (!pageAdmin || (pageAdmin.role !== "owner" && pageAdmin.role !== "editor")) {
          return jsonResponse(403, { message: "You cannot host an event as this Page." });
        }
      }

      const { data: event, error: eventError } = await adminClient.from("events").insert({
        host_id: userData.user.id,
        page_id: typeof payload.page_id === "string" ? payload.page_id : null,
        title: payload.title.trim(),
        description: payload.description.trim(),
        cover_url: coverUrl,
        location: payload.location.trim(),
        is_online: payload.is_online,
        start_at: new Date(payload.start_at as string).toISOString(),
        end_at: new Date(payload.end_at as string).toISOString(),
      }).select("id").single();
      if (eventError || !event) {
        console.error("Could not create the event:", eventError);
        return jsonResponse(500, { message: "The event could not be created." });
      }
      return jsonResponse(200, { ok: true, event_id: event.id });
    }
    case "update_event": {
      const coverUrl = pageImageUrl(payload.cover_url);
      if (
        !isUuid(payload.event_id)
        || !isText(payload.title, 120)
        || payload.title.trim().length < 2
        || typeof payload.description !== "string"
        || payload.description.length > 5000
        || coverUrl === undefined
        || typeof payload.location !== "string"
        || payload.location.length > 240
        || typeof payload.is_online !== "boolean"
        || !isEventTimeRange(payload.start_at, payload.end_at)
        || (payload.is_online && !isHttpsUrl(payload.location))
      ) {
        return jsonResponse(400, { message: "Enter valid event details and ensure the end is after the start." });
      }
      const accessError = await requireVerifiedCommunityMember("Event updates", "event features");
      if (accessError) return accessError;
      const { data: canManage, error: accessCheckError } = await userClient.rpc("can_manage_social_event", {
        target_event_id: payload.event_id,
      });
      if (accessCheckError) {
        console.error("Could not check event update access:", accessCheckError);
        return jsonResponse(503, { message: "Event updates are temporarily unavailable." });
      }
      if (canManage !== true) return jsonResponse(403, { message: "You cannot edit this event." });
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Event updates are missing the service-role configuration.");
        return jsonResponse(503, { message: "Event updates are temporarily unavailable." });
      }
      const { error: updateError } = await adminClient.from("events").update({
        title: payload.title.trim(),
        description: payload.description.trim(),
        cover_url: coverUrl,
        location: payload.location.trim(),
        is_online: payload.is_online,
        start_at: new Date(payload.start_at as string).toISOString(),
        end_at: new Date(payload.end_at as string).toISOString(),
      }).eq("id", payload.event_id);
      if (updateError) {
        console.error("Could not update the event:", updateError);
        return jsonResponse(500, { message: "The event could not be updated." });
      }
      return jsonResponse(200, { ok: true });
    }
    case "delete_event": {
      if (!isUuid(payload.event_id)) {
        return jsonResponse(400, { message: "Choose a valid event." });
      }
      const accessError = await requireVerifiedCommunityMember("Event deletion", "event features");
      if (accessError) return accessError;
      const { data: canManage, error: accessCheckError } = await userClient.rpc("can_manage_social_event", {
        target_event_id: payload.event_id,
      });
      if (accessCheckError) {
        console.error("Could not check event deletion access:", accessCheckError);
        return jsonResponse(503, { message: "Event deletion is temporarily unavailable." });
      }
      if (canManage !== true) return jsonResponse(403, { message: "You cannot delete this event." });
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Event deletion is missing the service-role configuration.");
        return jsonResponse(503, { message: "Event deletion is temporarily unavailable." });
      }
      const { error: deleteError } = await adminClient.from("events").delete().eq("id", payload.event_id);
      if (deleteError) {
        console.error("Could not delete the event:", deleteError);
        return jsonResponse(500, { message: "The event could not be deleted." });
      }
      return jsonResponse(200, { ok: true });
    }
    case "rsvp_event": {
      if (!isUuid(payload.event_id) || !isEventRsvpStatus(payload.status)) {
        return jsonResponse(400, { message: "Choose a valid event and RSVP status." });
      }
      const accessError = await requireVerifiedCommunityMember("Event RSVP", "event features");
      if (accessError) return accessError;
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Event RSVPs are missing the service-role configuration.");
        return jsonResponse(503, { message: "Your RSVP is temporarily unavailable." });
      }
      const rateLimitError = await takeRateLimit(
        adminClient,
        `user:${userData.user.id}:event_rsvps`,
        50,
        3600,
        "event RSVPs",
      );
      if (rateLimitError) return rateLimitError;
      const { data: event, error: eventError } = await adminClient.from("events")
        .select("id").eq("id", payload.event_id).maybeSingle();
      if (eventError) {
        console.error("Could not check the event before RSVP:", eventError);
        return jsonResponse(500, { message: "Your RSVP is temporarily unavailable." });
      }
      if (!event) return jsonResponse(404, { message: "This event is no longer available." });
      const { error: rsvpError } = await adminClient.from("event_rsvps").upsert({
        event_id: payload.event_id,
        user_id: userData.user.id,
        status: payload.status,
        updated_at: new Date().toISOString(),
      }, { onConflict: "event_id,user_id" });
      if (rsvpError) {
        console.error("Could not save the event RSVP:", rsvpError);
        return jsonResponse(500, { message: "Your RSVP could not be saved." });
      }
      return jsonResponse(200, { ok: true });
    }
    case "create_event_post": {
      if (
        !isUuid(payload.event_id)
        || !isText(payload.title, 140)
        || typeof payload.category !== "string"
        || payload.category.trim().length < 1
        || payload.category.length > 40
        || typeof payload.excerpt !== "string"
        || payload.excerpt.length > 420
      ) {
        return jsonResponse(400, { message: "Enter valid event discussion details." });
      }
      const accessError = await requireVerifiedCommunityMember("Event discussion", "event features");
      if (accessError) return accessError;
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Event discussions are missing the service-role configuration.");
        return jsonResponse(503, { message: "Event discussions are temporarily unavailable." });
      }
      const { data: event, error: eventError } = await adminClient.from("events")
        .select("id").eq("id", payload.event_id).maybeSingle();
      if (eventError) {
        console.error("Could not check the event discussion:", eventError);
        return jsonResponse(500, { message: "Event discussions are temporarily unavailable." });
      }
      if (!event) return jsonResponse(404, { message: "This event is no longer available." });
      const rateLimitError = await takeRateLimit(
        adminClient,
        `user:${userData.user.id}:posts`,
        10,
        3600,
        "posts",
      );
      if (rateLimitError) return rateLimitError;
      const { data: post, error: postError } = await adminClient.from("posts").insert({
        author_id: userData.user.id,
        event_id: payload.event_id,
        title: payload.title.trim(),
        category: payload.category.trim(),
        excerpt: payload.excerpt.trim(),
        status: "published",
      }).select("id").single();
      if (postError || !post) {
        console.error("Could not create the event discussion post:", postError);
        return jsonResponse(500, { message: "Your event discussion post could not be published." });
      }
      return jsonResponse(200, { ok: true, post_id: post.id });
    }
    case "create_page": {
      const avatarUrl = pageImageUrl(payload.avatar_url);
      const coverUrl = pageImageUrl(payload.cover_url);
      if (
        !isText(payload.name, 80)
        || payload.name.trim().length < 2
        || !isPageSlug(payload.slug)
        || !isText(payload.category, 40)
        || typeof payload.description !== "string"
        || payload.description.length > 1500
        || avatarUrl === undefined
        || coverUrl === undefined
      ) {
        return jsonResponse(400, { message: "Enter valid Page details and use secure image URLs." });
      }
      const accessError = await requireVerifiedCommunityMember("Page creation", "Page features");
      if (accessError) return accessError;
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Page creation is missing the service-role configuration.");
        return jsonResponse(503, { message: "Page creation is temporarily unavailable." });
      }
      const rateLimitError = await takeRateLimit(
        adminClient,
        `user:${userData.user.id}:pages_created`,
        3,
        86400,
        "Page creation",
      );
      if (rateLimitError) return rateLimitError;

      const { data: page, error: pageError } = await adminClient.from("pages").insert({
        name: payload.name.trim(),
        slug: payload.slug,
        category: payload.category.trim(),
        description: payload.description.trim(),
        avatar_url: avatarUrl,
        cover_url: coverUrl,
        owner_id: userData.user.id,
      }).select("id,slug").single();
      if (pageError || !page) {
        console.error("Could not create the Page:", pageError);
        return jsonResponse(pageError?.code === "23505" ? 409 : 500, {
          message: pageError?.code === "23505"
            ? "That Page URL is already in use."
            : "The Page could not be created.",
        });
      }

      const { error: ownerError } = await adminClient.from("page_admins").insert({
        page_id: page.id,
        user_id: userData.user.id,
        role: "owner",
      });
      if (ownerError) {
        console.error("Could not add the Page creator as its owner:", ownerError);
        const { error: cleanupError } = await adminClient.from("pages").delete().eq("id", page.id);
        if (cleanupError) console.error("Could not clean up the incomplete Page:", cleanupError);
        return jsonResponse(500, { message: "The Page could not be initialized." });
      }
      return jsonResponse(200, { ok: true, page_id: page.id, slug: page.slug });
    }
    case "follow_page": {
      if (!isUuid(payload.page_id)) {
        return jsonResponse(400, { message: "Choose a valid Page." });
      }
      const accessError = await requireVerifiedCommunityMember("Following a Page", "Page features");
      if (accessError) return accessError;
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Page following is missing the service-role configuration.");
        return jsonResponse(503, { message: "Following this Page is temporarily unavailable." });
      }
      const rateLimitError = await takeRateLimit(
        adminClient,
        `user:${userData.user.id}:page_follows`,
        50,
        3600,
        "Page following",
      );
      if (rateLimitError) return rateLimitError;

      const { data: page, error: pageError } = await adminClient.from("pages")
        .select("id").eq("id", payload.page_id).maybeSingle();
      if (pageError) {
        console.error("Could not check the Page before following:", pageError);
        return jsonResponse(500, { message: "Following this Page is temporarily unavailable." });
      }
      if (!page) return jsonResponse(404, { message: "This Page is no longer available." });
      const { error: followError } = await adminClient.from("page_followers").insert({
        page_id: payload.page_id,
        user_id: userData.user.id,
      });
      if (followError) {
        if (followError.code === "23505") {
          return jsonResponse(409, { message: "You already follow this Page." });
        }
        console.error("Could not follow the Page:", followError);
        return jsonResponse(500, { message: "Following this Page is temporarily unavailable." });
      }
      return jsonResponse(200, { ok: true });
    }
    case "unfollow_page": {
      if (!isUuid(payload.page_id)) {
        return jsonResponse(400, { message: "Choose a valid Page." });
      }
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Page unfollowing is missing the service-role configuration.");
        return jsonResponse(503, { message: "Unfollowing this Page is temporarily unavailable." });
      }
      const { error: unfollowError } = await adminClient.from("page_followers").delete()
        .eq("page_id", payload.page_id).eq("user_id", userData.user.id);
      if (unfollowError) {
        console.error("Could not unfollow the Page:", unfollowError);
        return jsonResponse(500, { message: "Unfollowing this Page is temporarily unavailable." });
      }
      return jsonResponse(200, { ok: true });
    }
    case "update_page": {
      const avatarUrl = pageImageUrl(payload.avatar_url);
      const coverUrl = pageImageUrl(payload.cover_url);
      const optionalTextIsValid = (value: unknown, maxLength: number) =>
        value === undefined || value === null
        || (typeof value === "string" && value.length <= maxLength);
      const companySizeRangeIsValid = (value: unknown) =>
        value === undefined || value === null
        || (typeof value === "string" && pageCompanySizeRanges.some((range) => range === value));
      const websiteUrl = payload.website_url === undefined || payload.website_url === null
        || payload.website_url === ""
        ? null
        : typeof payload.website_url === "string"
          && payload.website_url.length <= 2048
          && isHttpsUrl(payload.website_url.trim())
          ? payload.website_url.trim()
          : undefined;
      const foundedYear = payload.founded_year === undefined || payload.founded_year === null
        ? null
        : typeof payload.founded_year === "number"
          && Number.isInteger(payload.founded_year)
          && payload.founded_year >= 1800
          && payload.founded_year <= 2200
          ? payload.founded_year
          : undefined;
      if (
        !isUuid(payload.page_id)
        || !isText(payload.name, 80)
        || payload.name.trim().length < 2
        || !isText(payload.category, 40)
        || typeof payload.description !== "string"
        || payload.description.length > 1500
        || avatarUrl === undefined
        || coverUrl === undefined
        || !optionalTextIsValid(payload.industry, 100)
        || !optionalTextIsValid(payload.headquarters, 120)
        || !optionalTextIsValid(payload.tagline, 160)
        || !companySizeRangeIsValid(payload.company_size_range)
        || (payload.website_url !== undefined && websiteUrl === undefined)
        || (payload.founded_year !== undefined && foundedYear === undefined)
      ) {
        return jsonResponse(400, { message: "Enter valid Page and company details and use secure URLs." });
      }
      const accessError = await requireVerifiedCommunityMember("Updating a Page", "Page features");
      if (accessError) return accessError;
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Page updates are missing the service-role configuration.");
        return jsonResponse(503, { message: "Page updates are temporarily unavailable." });
      }
      const { data: admin, error: adminError } = await adminClient.from("page_admins")
        .select("role").eq("page_id", payload.page_id).eq("user_id", userData.user.id).maybeSingle();
      if (adminError) {
        console.error("Could not check Page update access:", adminError);
        return jsonResponse(500, { message: "Page updates are temporarily unavailable." });
      }
      if (!admin || (admin.role !== "owner" && admin.role !== "editor")) {
        return jsonResponse(403, { message: "You cannot update this Page." });
      }
      const rateLimitError = await takeRateLimit(
        adminClient,
        `user:${userData.user.id}:pages_updated`,
        20,
        86400,
        "Page updates",
      );
      if (rateLimitError) return rateLimitError;

      const updates: Record<string, unknown> = {
        name: payload.name.trim(),
        category: payload.category.trim(),
        description: payload.description.trim(),
        avatar_url: avatarUrl,
        cover_url: coverUrl,
      };
      if (payload.industry !== undefined) {
        updates.industry = typeof payload.industry === "string" ? payload.industry.trim() || null : null;
      }
      if (payload.company_size_range !== undefined) updates.company_size_range = payload.company_size_range || null;
      if (payload.website_url !== undefined) updates.website_url = websiteUrl;
      if (payload.headquarters !== undefined) {
        updates.headquarters = typeof payload.headquarters === "string" ? payload.headquarters.trim() || null : null;
      }
      if (payload.founded_year !== undefined) updates.founded_year = foundedYear;
      if (payload.tagline !== undefined) {
        updates.tagline = typeof payload.tagline === "string" ? payload.tagline.trim() || null : null;
      }
      const { error: updateError } = await adminClient.from("pages").update(updates).eq("id", payload.page_id);
      if (updateError) {
        console.error("Could not update the Page:", updateError);
        return jsonResponse(500, { message: "The Page could not be updated." });
      }
      return jsonResponse(200, { ok: true });
    }
    case "add_page_admin": {
      if (!isUuid(payload.page_id) || !isText(payload.username, 30) || !isPageAdminRole(payload.role)) {
        return jsonResponse(400, { message: "Choose a valid username and Page role." });
      }
      const accessError = await requireVerifiedCommunityMember("Managing Page admins", "Page features");
      if (accessError) return accessError;
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Page admin management is missing the service-role configuration.");
        return jsonResponse(503, { message: "Page admin management is temporarily unavailable." });
      }
      const [{ data: page, error: pageError }, { data: manager, error: managerError }, { data: target, error: targetError }] =
        await Promise.all([
          adminClient.from("pages").select("owner_id").eq("id", payload.page_id).maybeSingle(),
          adminClient.from("page_admins").select("role")
            .eq("page_id", payload.page_id).eq("user_id", userData.user.id).maybeSingle(),
          adminClient.from("profiles").select("id").eq("username", payload.username.trim().toLowerCase()).maybeSingle(),
        ]);
      if (pageError || managerError || targetError) {
        console.error("Could not check Page admin access:", pageError ?? managerError ?? targetError);
        return jsonResponse(500, { message: "Page admin management is temporarily unavailable." });
      }
      if (!page) return jsonResponse(404, { message: "This Page is no longer available." });
      if (manager?.role !== "owner") {
        return jsonResponse(403, { message: "Only the Page owner can manage admins." });
      }
      if (!target) return jsonResponse(404, { message: "No account has that username." });
      if (target.id === page.owner_id) {
        return jsonResponse(409, { message: "The Page owner cannot be assigned another role." });
      }
      const { error: addError } = await adminClient.from("page_admins").upsert({
        page_id: payload.page_id,
        user_id: target.id,
        role: payload.role,
      }, { onConflict: "page_id,user_id" });
      if (addError) {
        console.error("Could not add the Page admin:", addError);
        return jsonResponse(500, { message: "The Page admin could not be added." });
      }
      return jsonResponse(200, { ok: true });
    }
    case "remove_page_admin": {
      if (!isUuid(payload.page_id) || !isUuid(payload.user_id)) {
        return jsonResponse(400, { message: "Choose a valid Page admin." });
      }
      const accessError = await requireVerifiedCommunityMember("Managing Page admins", "Page features");
      if (accessError) return accessError;
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Page admin management is missing the service-role configuration.");
        return jsonResponse(503, { message: "Page admin management is temporarily unavailable." });
      }
      const [{ data: page, error: pageError }, { data: manager, error: managerError }] = await Promise.all([
        adminClient.from("pages").select("owner_id").eq("id", payload.page_id).maybeSingle(),
        adminClient.from("page_admins").select("role")
          .eq("page_id", payload.page_id).eq("user_id", userData.user.id).maybeSingle(),
      ]);
      if (pageError || managerError) {
        console.error("Could not check Page admin access:", pageError ?? managerError);
        return jsonResponse(500, { message: "Page admin management is temporarily unavailable." });
      }
      if (!page) return jsonResponse(404, { message: "This Page is no longer available." });
      if (manager?.role !== "owner") {
        return jsonResponse(403, { message: "Only the Page owner can manage admins." });
      }
      if (payload.user_id === page.owner_id) {
        return jsonResponse(409, { message: "The Page owner cannot be removed." });
      }
      const { error: removeError } = await adminClient.from("page_admins").delete()
        .eq("page_id", payload.page_id).eq("user_id", payload.user_id);
      if (removeError) {
        console.error("Could not remove the Page admin:", removeError);
        return jsonResponse(500, { message: "The Page admin could not be removed." });
      }
      return jsonResponse(200, { ok: true });
    }
    case "create_page_post": {
      if (
        !isUuid(payload.page_id)
        || !isOptionalText(payload.title, 140)
        || typeof payload.category !== "string"
        || payload.category.length > 40
        || payload.category.trim().length < 1
        || typeof payload.excerpt !== "string"
        || payload.excerpt.length > 420
      ) {
        return jsonResponse(400, { message: "Enter valid Page post details." });
      }
      const accessError = await requireVerifiedCommunityMember("Posting as a Page", "Page features");
      if (accessError) return accessError;
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Page posting is missing the service-role configuration.");
        return jsonResponse(503, { message: "Page posting is temporarily unavailable." });
      }
      const { data: pageAdmin, error: pageAdminError } = await adminClient.from("page_admins")
        .select("role").eq("page_id", payload.page_id).eq("user_id", userData.user.id).maybeSingle();
      if (pageAdminError) {
        console.error("Could not check Page posting access:", pageAdminError);
        return jsonResponse(500, { message: "Page posting is temporarily unavailable." });
      }
      if (!pageAdmin || (pageAdmin.role !== "owner" && pageAdmin.role !== "editor")) {
        return jsonResponse(403, { message: "You cannot post as this Page." });
      }
      const rateLimitError = await takeRateLimit(
        adminClient,
        `user:${userData.user.id}:posts`,
        10,
        3600,
        "posts",
      );
      if (rateLimitError) return rateLimitError;
      const { data: post, error: postError } = await adminClient.from("posts").insert({
        author_id: userData.user.id,
        page_id: payload.page_id,
        title: optionalText(payload.title),
        category: payload.category.trim(),
        excerpt: payload.excerpt.trim(),
        status: "published",
      }).select("id").single();
      if (postError || !post) {
        console.error("Could not create the Page post:", postError);
        return jsonResponse(500, { message: "The Page post could not be created." });
      }
      return jsonResponse(200, { ok: true, post_id: post.id });
    }
    case "create_group": {
      if (
        !isText(payload.name, 80)
        || payload.name.trim().length < 2
        || !isGroupSlug(payload.slug)
        || !isGroupPrivacy(payload.privacy)
        || typeof payload.description !== "string"
        || payload.description.length > 1000
      ) {
        return jsonResponse(400, { message: "Enter a valid group name, URL, description, and privacy." });
      }
      const accessError = await requireVerifiedCommunityMember("Group creation");
      if (accessError) return accessError;
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Group creation is missing the service-role configuration.");
        return jsonResponse(503, { message: "Group creation is temporarily unavailable." });
      }
      const rateLimitError = await takeRateLimit(
        adminClient,
        `user:${userData.user.id}:groups_created`,
        5,
        86400,
        "group creation",
      );
      if (rateLimitError) return rateLimitError;

      const { data: group, error: groupError } = await adminClient
        .from("groups")
        .insert({
          name: payload.name.trim(),
          slug: payload.slug,
          description: payload.description.trim(),
          privacy: payload.privacy,
          created_by: userData.user.id,
        })
        .select("id,slug")
        .single();
      if (groupError || !group) {
        console.error("Could not create the group:", groupError);
        return jsonResponse(groupError?.code === "23505" ? 409 : 500, {
          message: groupError?.code === "23505"
            ? "That group URL is already in use."
            : "The group could not be created.",
        });
      }

      const { error: ownerError } = await adminClient.from("group_members").insert({
        group_id: group.id,
        user_id: userData.user.id,
        role: "admin",
      });
      if (ownerError) {
        console.error("Could not add the group creator as its administrator:", ownerError);
        const { error: cleanupError } = await adminClient.from("groups").delete().eq("id", group.id);
        if (cleanupError) console.error("Could not clean up the incomplete group:", cleanupError);
        return jsonResponse(500, { message: "The group could not be initialized." });
      }
      return jsonResponse(200, { ok: true, group_id: group.id, slug: group.slug });
    }
    case "join_group": {
      if (!isUuid(payload.group_id) && !isGroupSlug(payload.slug)) {
        return jsonResponse(400, { message: "Choose a valid group." });
      }
      const accessError = await requireVerifiedCommunityMember("Joining a group");
      if (accessError) return accessError;
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Group joining is missing the service-role configuration.");
        return jsonResponse(503, { message: "Joining a group is temporarily unavailable." });
      }
      const rateLimitError = await takeRateLimit(
        adminClient,
        `user:${userData.user.id}:group_joins`,
        20,
        3600,
        "group joining",
      );
      if (rateLimitError) return rateLimitError;

      const { data: group, error: groupError } = await adminClient
        .from("groups").select("id,privacy")
        .eq(isUuid(payload.group_id) ? "id" : "slug", isUuid(payload.group_id) ? payload.group_id : payload.slug)
        .maybeSingle();
      if (groupError) {
        console.error("Could not check group access:", groupError);
        return jsonResponse(500, { message: "Group access could not be checked." });
      }
      if (!group) return jsonResponse(404, { message: "This group is no longer available." });
      const { data: ban, error: banError } = await adminClient.from("group_bans").select("user_id")
        .eq("group_id", group.id).eq("user_id", userData.user.id).maybeSingle();
      if (banError) {
        console.error("Could not check group access:", banError);
        return jsonResponse(500, { message: "Group access could not be checked." });
      }
      if (ban) return jsonResponse(403, { message: "You cannot join this group." });
      const { data: membership, error: membershipError } = await adminClient
        .from("group_members").select("user_id")
        .eq("group_id", group.id).eq("user_id", userData.user.id).maybeSingle();
      if (membershipError) {
        console.error("Could not check existing group membership:", membershipError);
        return jsonResponse(500, { message: "Group membership could not be checked." });
      }
      if (membership) return jsonResponse(409, { message: "You are already a member of this group." });

      const { error: joinError } = group.privacy === "public"
        ? await adminClient.from("group_members").insert({
          group_id: group.id,
          user_id: userData.user.id,
          role: "member",
        })
        : await adminClient.from("group_join_requests").upsert({
          group_id: group.id,
          user_id: userData.user.id,
          status: "pending",
          created_at: new Date().toISOString(),
        }, { onConflict: "group_id,user_id" });
      if (joinError) {
        console.error("Could not join or request access to the group:", joinError);
        return jsonResponse(joinError.code === "23505" ? 409 : 500, {
          message: "Your group request could not be saved.",
        });
      }
      return jsonResponse(200, {
        ok: true,
        group_id: group.id,
        status: group.privacy === "public" ? "joined" : "pending",
      });
    }
    case "leave_group": {
      if (!isUuid(payload.group_id)) {
        return jsonResponse(400, { message: "Choose a valid group." });
      }
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Leaving a group is missing the service-role configuration.");
        return jsonResponse(503, { message: "Leaving a group is temporarily unavailable." });
      }
      const { data: group, error: groupError } = await adminClient
        .from("groups").select("created_by").eq("id", payload.group_id).maybeSingle();
      if (groupError) {
        console.error("Could not check the group owner:", groupError);
        return jsonResponse(500, { message: "Group membership could not be changed." });
      }
      if (!group) return jsonResponse(404, { message: "This group is no longer available." });
      if (group.created_by === userData.user.id) {
        return jsonResponse(409, { message: "The group creator cannot leave without transferring ownership." });
      }
      const [{ error: memberError }, { error: requestError }] = await Promise.all([
        adminClient.from("group_members").delete()
          .eq("group_id", payload.group_id).eq("user_id", userData.user.id),
        adminClient.from("group_join_requests").delete()
          .eq("group_id", payload.group_id).eq("user_id", userData.user.id),
      ]);
      if (memberError || requestError) {
        console.error("Could not leave the group:", memberError ?? requestError);
        return jsonResponse(500, { message: "Group membership could not be changed." });
      }
      return jsonResponse(200, { ok: true });
    }
    case "create_group_post": {
      if (
        !isUuid(payload.group_id)
        || !isText(payload.title, 140)
        || typeof payload.category !== "string"
        || payload.category.length > 40
        || typeof payload.excerpt !== "string"
        || payload.excerpt.length > 420
      ) {
        return jsonResponse(400, { message: "Enter valid group post details." });
      }
      const accessError = await requireVerifiedCommunityMember("Posting in a group");
      if (accessError) return accessError;
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Group posting is missing the service-role configuration.");
        return jsonResponse(503, { message: "Group posting is temporarily unavailable." });
      }
      const [{ data: membership, error: membershipError }, { data: ban, error: banError }] = await Promise.all([
        adminClient.from("group_members").select("user_id")
          .eq("group_id", payload.group_id).eq("user_id", userData.user.id).maybeSingle(),
        adminClient.from("group_bans").select("user_id")
          .eq("group_id", payload.group_id).eq("user_id", userData.user.id).maybeSingle(),
      ]);
      if (membershipError || banError) {
        console.error("Could not check permission to post in the group:", membershipError ?? banError);
        return jsonResponse(500, { message: "Group posting is temporarily unavailable." });
      }
      if (ban || !membership) {
        return jsonResponse(403, { message: "Join this group before posting." });
      }
      const { data: post, error: postError } = await userClient.from("posts").insert({
        author_id: userData.user.id,
        title: payload.title.trim(),
        category: payload.category.trim(),
        excerpt: payload.excerpt.trim(),
        status: "draft",
      }).select("id").single();
      if (postError || !post) {
        if (postError?.message.includes("RATE_LIMIT_EXCEEDED")) {
          return jsonResponse(429, {
            message: "You’ve reached the limit of 10 posts per hour. Please try again later.",
          }, retryAfter);
        }
        console.error("Could not create the group post:", postError);
        return jsonResponse(500, { message: "The group post could not be created." });
      }
      const { error: linkError } = await adminClient.from("group_posts").insert({
        group_id: payload.group_id,
        post_id: post.id,
      });
      if (linkError) {
        console.error("Could not attach the group post to its group:", linkError);
        const { error: cleanupError } = await adminClient.from("posts").delete().eq("id", post.id);
        if (cleanupError) console.error("Could not clean up the incomplete group post:", cleanupError);
        return jsonResponse(500, { message: "The group post could not be published." });
      }
      const { error: publishError } = await adminClient.from("posts")
        .update({ status: "published" })
        .eq("id", post.id)
        .eq("author_id", userData.user.id);
      if (publishError) {
        console.error("Could not publish the group post:", publishError);
        const { error: cleanupError } = await adminClient.from("posts").delete().eq("id", post.id);
        if (cleanupError) console.error("Could not clean up the incomplete group post:", cleanupError);
        return jsonResponse(500, { message: "The group post could not be published." });
      }
      return jsonResponse(200, { ok: true, post_id: post.id });
    }
    case "review_group_join_request": {
      const decision = payload.decision;
      if (!isUuid(payload.group_id) || !isUuid(payload.user_id)
        || (decision !== "approved" && decision !== "rejected")) {
        return jsonResponse(400, { message: "Choose a valid join request and decision." });
      }
      const { data: canManage, error: accessError } = await userClient.rpc("can_manage_social_group", {
        target_group_id: payload.group_id,
      });
      if (accessError) {
        console.error("Could not check group moderation access:", accessError);
        return jsonResponse(503, { message: "Group moderation is temporarily unavailable." });
      }
      if (canManage !== true) return jsonResponse(403, { message: "You cannot moderate this group." });
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Group moderation is missing the service-role configuration.");
        return jsonResponse(503, { message: "Group moderation is temporarily unavailable." });
      }
      const { data: requestRow, error: requestReadError } = await adminClient
        .from("group_join_requests").select("status")
        .eq("group_id", payload.group_id).eq("user_id", payload.user_id).maybeSingle();
      if (requestReadError) {
        console.error("Could not load the group join request:", requestReadError);
        return jsonResponse(500, { message: "The join request could not be loaded." });
      }
      if (!requestRow || requestRow.status !== "pending") {
        return jsonResponse(404, { message: "This join request is no longer pending." });
      }
      let addedMember = false;
      if (decision === "approved") {
        const { data: ban, error: banError } = await adminClient.from("group_bans").select("user_id")
          .eq("group_id", payload.group_id).eq("user_id", payload.user_id).maybeSingle();
        if (banError) {
          console.error("Could not check the applicant's group status:", banError);
          return jsonResponse(500, { message: "The join request could not be approved." });
        }
        if (ban) return jsonResponse(409, { message: "This user is banned from the group." });
        const { data: existingMember, error: memberReadError } = await adminClient.from("group_members")
          .select("user_id")
          .eq("group_id", payload.group_id)
          .eq("user_id", payload.user_id)
          .maybeSingle();
        if (memberReadError) {
          console.error("Could not check the applicant's existing membership:", memberReadError);
          return jsonResponse(500, { message: "The join request could not be approved." });
        }
        if (!existingMember) {
          const { error: memberError } = await adminClient.from("group_members").insert({
            group_id: payload.group_id,
            user_id: payload.user_id,
            role: "member",
          });
          if (memberError) {
            console.error("Could not add the approved group member:", memberError);
            return jsonResponse(500, { message: "The join request could not be approved." });
          }
          addedMember = true;
        }
      }
      const { error: updateError } = await adminClient.from("group_join_requests")
        .update({ status: decision })
        .eq("group_id", payload.group_id)
        .eq("user_id", payload.user_id)
        .eq("status", "pending");
      if (updateError) {
        console.error("Could not update the group join request:", updateError);
        if (addedMember) {
          const { error: cleanupError } = await adminClient.from("group_members").delete()
            .eq("group_id", payload.group_id).eq("user_id", payload.user_id).eq("role", "member");
          if (cleanupError) console.error("Could not roll back the approved group member:", cleanupError);
        }
        return jsonResponse(500, { message: "The join request could not be updated." });
      }
      return jsonResponse(200, { ok: true });
    }
    case "remove_group_member":
    case "ban_group_member": {
      if (!isUuid(payload.group_id) || !isUuid(payload.user_id) || payload.user_id === userData.user.id) {
        return jsonResponse(400, { message: "Choose a valid group member." });
      }
      const { data: canManage, error: accessError } = await userClient.rpc("can_manage_social_group", {
        target_group_id: payload.group_id,
      });
      if (accessError) {
        console.error("Could not check group moderation access:", accessError);
        return jsonResponse(503, { message: "Group moderation is temporarily unavailable." });
      }
      if (canManage !== true) return jsonResponse(403, { message: "You cannot moderate this group." });
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Group moderation is missing the service-role configuration.");
        return jsonResponse(503, { message: "Group moderation is temporarily unavailable." });
      }
      const [{ data: group, error: groupError }, { data: target, error: targetError }] = await Promise.all([
        adminClient.from("groups").select("created_by").eq("id", payload.group_id).maybeSingle(),
        adminClient.from("group_members").select("role")
          .eq("group_id", payload.group_id).eq("user_id", payload.user_id).maybeSingle(),
      ]);
      if (groupError || targetError) {
        console.error("Could not load the group member to moderate:", groupError ?? targetError);
        return jsonResponse(500, { message: "The group member could not be moderated." });
      }
      if (!group || !target) return jsonResponse(404, { message: "This group member is no longer available." });
      if (group.created_by === payload.user_id) {
        return jsonResponse(409, { message: "The group creator cannot be removed." });
      }
      if (
        (target.role === "admin" || target.role === "moderator")
        && group.created_by !== userData.user.id
      ) {
        return jsonResponse(403, { message: "Only the group creator can remove another group administrator." });
      }
      if (body.action === "ban_group_member") {
        const { error: banError } = await adminClient.from("group_bans").upsert({
          group_id: payload.group_id,
          user_id: payload.user_id,
          created_by: userData.user.id,
        }, { onConflict: "group_id,user_id" });
        if (banError) {
          console.error("Could not ban the group member:", banError);
          return jsonResponse(500, { message: "The group member could not be banned." });
        }
      }
      const [{ error: memberError }, { error: requestError }] = await Promise.all([
        adminClient.from("group_members").delete()
          .eq("group_id", payload.group_id).eq("user_id", payload.user_id),
        adminClient.from("group_join_requests").delete()
          .eq("group_id", payload.group_id).eq("user_id", payload.user_id),
      ]);
      if (memberError || requestError) {
        console.error("Could not remove the group member:", memberError ?? requestError);
        return jsonResponse(500, { message: "The group member could not be removed." });
      }
      return jsonResponse(200, { ok: true });
    }
    case "add_close_friend":
    case "remove_close_friend": {
      const friendId = payload.friend_id;
      if (!isUuid(friendId) || friendId === userData.user.id) {
        return jsonResponse(400, { message: "Choose a valid community member." });
      }
      const accessError = await requireVerifiedCommunityMember("Close Friends", "Close Friends settings");
      if (accessError) return accessError;
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Close Friends changes are missing the service-role configuration.");
        return jsonResponse(503, { message: "Close Friends settings are temporarily unavailable." });
      }

      if (body.action === "add_close_friend") {
        const [
          { data: friend, error: friendError },
          { data: isBlocked, error: blockError },
        ] = await Promise.all([
          adminClient.from("profiles").select("id").eq("id", friendId).eq("role", "genz").maybeSingle(),
          userClient.rpc("is_social_user_blocked", { target_user_id: friendId }),
        ]);
        if (friendError || blockError) {
          console.error("Could not verify the Close Friend:", friendError ?? blockError);
          return jsonResponse(503, { message: "Close Friends settings are temporarily unavailable." });
        }
        if (!friend) return jsonResponse(404, { message: "That community member could not be found." });
        if (isBlocked === true) {
          return jsonResponse(409, { message: "You cannot add a blocked or blocking member to Close Friends." });
        }
        const { error } = await adminClient.from("close_friends").upsert(
          { owner_id: userData.user.id, friend_id: friendId },
          { onConflict: "owner_id,friend_id", ignoreDuplicates: true },
        );
        if (error) {
          console.error("Could not add a Close Friend:", error);
          return jsonResponse(500, { message: "That person could not be added to Close Friends." });
        }
      } else {
        const { error } = await adminClient.from("close_friends")
          .delete()
          .eq("owner_id", userData.user.id)
          .eq("friend_id", friendId);
        if (error) {
          console.error("Could not remove a Close Friend:", error);
          return jsonResponse(500, { message: "That person could not be removed from Close Friends." });
        }
      }
      return jsonResponse(200, { ok: true });
    }
    case "create_poll": {
      const audience = payload.audience === undefined ? "public" : payload.audience;
      if (
        !isText(payload.title, 140)
        || typeof payload.category !== "string"
        || payload.category.trim().length < 1
        || payload.category.length > 40
        || typeof payload.excerpt !== "string"
        || payload.excerpt.length > 420
        || !pollOptions(payload.options)
        || !isPollDuration(payload.duration_seconds)
        || !isPostAudience(audience)
      ) {
        return jsonResponse(400, { message: "Enter a poll question, two to four unique options, and a valid duration." });
      }

      const accessError = await requireVerifiedCommunityMember("Poll creation", "polls");
      if (accessError) return accessError;
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Poll creation is missing the service-role configuration.");
        return jsonResponse(503, { message: "Poll creation is temporarily unavailable." });
      }

      const { data: postId, error: createError } = await adminClient.rpc("create_social_poll_post", {
        p_author_id: userData.user.id,
        p_question: payload.title.trim(),
        p_category: payload.category.trim(),
        p_excerpt: payload.excerpt.trim(),
        p_options: payload.options.map((option) => option.trim()),
        p_duration_seconds: payload.duration_seconds,
        p_audience: audience,
      });
      if (createError) {
        if (createError.code === "P0001" && createError.message.includes("RATE_LIMIT_EXCEEDED")) {
          return jsonResponse(429, { message: "You’ve reached the limit for posts. Please try again later." }, retryAfter);
        }
        console.error("Could not create the poll post:", createError);
        return jsonResponse(500, { message: "The poll could not be created." });
      }
      if (!isUuid(postId)) {
        console.error("Poll creation returned an invalid post identifier.");
        return jsonResponse(500, { message: "The poll could not be created." });
      }
      return jsonResponse(201, { ok: true, post_id: postId });
    }
    case "vote_poll": {
      if (!isUuid(payload.poll_id) || !isUuid(payload.option_id)) {
        return jsonResponse(400, { message: "Choose a valid poll option." });
      }

      const accessError = await requireVerifiedCommunityMember("Poll voting", "polls");
      if (accessError) return accessError;
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Poll voting is missing the service-role configuration.");
        return jsonResponse(503, { message: "Your vote could not be saved." });
      }

      const { data: poll, error: pollError } = await adminClient
        .from("polls")
        .select("id,post_id,ends_at")
        .eq("id", payload.poll_id)
        .maybeSingle();
      if (pollError) {
        console.error("Could not load the poll before voting:", pollError);
        return jsonResponse(500, { message: "Your vote could not be saved." });
      }
      if (!poll) return jsonResponse(404, { message: "This poll is no longer available." });

      const { data: canViewPost, error: visibilityError } = await userClient.rpc("can_view_social_post", {
        target_post_id: poll.post_id,
      });
      if (visibilityError) {
        console.error("Could not check poll visibility:", visibilityError);
        return jsonResponse(503, { message: "Your vote could not be saved." });
      }
      if (canViewPost !== true) {
        return jsonResponse(404, { message: "This poll is no longer available." });
      }

      const { data: existingVote, error: existingVoteError } = await adminClient
        .from("poll_votes")
        .select("option_id")
        .eq("poll_id", poll.id)
        .eq("user_id", userData.user.id)
        .maybeSingle();
      if (existingVoteError) {
        console.error("Could not check for an existing poll vote:", existingVoteError);
        return jsonResponse(500, { message: "Your vote could not be saved." });
      }
      if (existingVote) {
        return jsonResponse(409, { message: "You’ve already voted in this poll." });
      }
      if (Date.parse(poll.ends_at) <= Date.now()) {
        return jsonResponse(409, { message: "This poll has ended." });
      }

      const { data: option, error: optionError } = await adminClient
        .from("poll_options")
        .select("id")
        .eq("poll_id", poll.id)
        .eq("id", payload.option_id)
        .maybeSingle();
      if (optionError) {
        console.error("Could not validate the poll option:", optionError);
        return jsonResponse(500, { message: "Your vote could not be saved." });
      }
      if (!option) return jsonResponse(400, { message: "Choose an option from this poll." });

      const { error: voteError } = await adminClient.rpc("cast_social_poll_vote", {
        p_poll_id: poll.id,
        p_option_id: option.id,
        p_user_id: userData.user.id,
      });
      if (voteError) {
        if (voteError.code === "P0001" && voteError.message.includes("POLL_ALREADY_VOTED")) {
          return jsonResponse(409, { message: "You’ve already voted in this poll." });
        }
        if (voteError.code === "P0001" && voteError.message.includes("POLL_EXPIRED")) {
          return jsonResponse(409, { message: "This poll has ended." });
        }
        if (voteError.code === "P0001" && voteError.message.includes("POLL_RATE_LIMIT_EXCEEDED")) {
          return jsonResponse(429, { message: "You’ve reached the limit for poll votes. Please try again later." }, retryAfter);
        }
        if (voteError.code === "42501") {
          return jsonResponse(403, { message: "Verified community access is required to vote." });
        }
        console.error("Could not save the poll vote:", voteError);
        return jsonResponse(500, { message: "Your vote could not be saved." });
      }
      return jsonResponse(200, { ok: true });
    }
    case "create_thread": {
      if (!Array.isArray(payload.posts) || payload.posts.length < 2 || payload.posts.length > 10) {
        return jsonResponse(400, { message: "A thread must contain between 2 and 10 posts." });
      }
      const threadPosts: { title: string; category: string; excerpt: string }[] = [];
      for (const value of payload.posts) {
        if (
          !isRecord(value)
          || !isText(value.title, 140)
          || typeof value.category !== "string"
          || value.category.trim().length === 0
          || value.category.length > 40
          || typeof value.excerpt !== "string"
          || value.excerpt.length > 420
        ) {
          return jsonResponse(400, { message: "Enter valid titles, categories, and text for every thread post." });
        }
        threadPosts.push({
          title: value.title.trim(),
          category: value.category.trim(),
          excerpt: value.excerpt.trim(),
        });
      }

      const postStatus = payload.status === undefined ? "published" : payload.status;
      const audience = payload.audience === undefined ? "public" : payload.audience;
      const scheduledAt = isPostStatus(postStatus)
        ? scheduledAtFor(postStatus, payload.scheduled_at)
        : undefined;
      if (
        !isPostStatus(postStatus)
        || !isPostAudience(audience)
        || scheduledAt === undefined
      ) {
        return jsonResponse(400, { message: "Choose a valid thread audience and publishing time." });
      }

      const accessError = await requireVerifiedCommunityMember("Thread creation", "threaded posts");
      if (accessError) return accessError;
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Thread creation is missing the service-role configuration.");
        return jsonResponse(503, { message: "Thread creation is temporarily unavailable." });
      }

      const threadId = crypto.randomUUID();
      const insertedPostIds: string[] = [];
      const rollbackThread = async () => {
        if (!insertedPostIds.length) return null;
        const { error: rollbackError } = await adminClient.from("posts")
          .delete()
          .in("id", insertedPostIds)
          .eq("author_id", userData.user.id);
        if (rollbackError) {
          console.error("Could not roll back a partially created thread:", rollbackError);
          return jsonResponse(500, {
            message: "The thread could not be completed, and some posts may need to be removed from your profile.",
          });
        }
        return null;
      };

      for (const [threadPosition, post] of threadPosts.entries()) {
        const rateLimitError = await takeRateLimit(
          adminClient,
          `user:${userData.user.id}:posts`,
          10,
          3600,
          "thread posts",
        );
        if (rateLimitError) {
          const rollbackError = await rollbackThread();
          return rollbackError ?? rateLimitError;
        }

        const postId = threadPosition === 0 ? threadId : crypto.randomUUID();
        const { error: insertError } = await adminClient.from("posts").insert({
          id: postId,
          author_id: userData.user.id,
          category: post.category,
          title: post.title,
          excerpt: post.excerpt,
          status: postStatus,
          audience,
          thread_id: threadId,
          thread_position: threadPosition,
          ...(scheduledAt ? { scheduled_at: scheduledAt } : {}),
        });
        if (insertError) {
          const rollbackError = await rollbackThread();
          if (rollbackError) return rollbackError;
          if (insertError.message.includes("RATE_LIMIT_EXCEEDED")) {
            return jsonResponse(429, {
              message: "You’ve reached the limit of 10 posts per hour. Please try again later.",
            }, retryAfter);
          }
          if (insertError.code === "23505") {
            return jsonResponse(409, { message: "This thread could not be created. Please try again." });
          }
          console.error("Could not insert a thread post:", insertError);
          return jsonResponse(500, { message: "The thread could not be created." });
        }
        insertedPostIds.push(postId);
      }

      return jsonResponse(200, { ok: true, thread_id: threadId });
    }
    case "create_post": {
      const postStatus = payload.status === undefined ? "published" : payload.status;
      const audience = payload.audience === undefined ? "public" : payload.audience;
      const scheduledAt = isPostStatus(postStatus)
        ? scheduledAtFor(postStatus, payload.scheduled_at)
        : undefined;
      const postId = typeof payload.id === "string" && isUuid(payload.id) ? payload.id : null;
      const postImages = postImagesFromPayload(
        payload.images,
        payload.image_path,
        userData.user.id,
      );
      if (
        !isPostStatus(postStatus)
        || !isPostAudience(audience)
        || scheduledAt === undefined
        || !isOptionalText(payload.title, 140)
        || typeof payload.category !== "string"
        || payload.category.length > 40
        || typeof payload.excerpt !== "string"
        || payload.excerpt.length > 420
        || (payload.id !== undefined && postId === null)
        || postImages === null
        || (postImages.length > 0 && postId === null)
      ) {
        return jsonResponse(400, { message: "Invalid post details." });
      }
      const { data: verified, error: verificationError } = await userClient.rpc("is_verified");
      if (verificationError) {
        console.error("Could not verify the post creator's email:", verificationError);
        return jsonResponse(503, { message: "Post creation is temporarily unavailable." });
      }
      if (verified !== true) {
        return jsonResponse(403, { message: "Please verify your email before saving, scheduling, or sharing a post." });
      }
      const adminClient = postImages.length ? createAdminClient() : null;
      if (postImages.length && !adminClient) {
        console.error("Post image creation is missing the service-role configuration.");
        return jsonResponse(503, { message: "Post creation is temporarily unavailable." });
      }
      result = await userClient.from("posts").insert({
        ...(postId ? { id: postId } : {}),
        author_id: userData.user.id,
        category: payload.category,
        title: optionalText(payload.title),
        excerpt: payload.excerpt.trim(),
        ...(postImages.length ? { image_path: postImages[0].image_path } : {}),
        status: postStatus,
        audience,
        ...(scheduledAt ? { scheduled_at: scheduledAt } : {}),
      });
      if (result.error || !postImages.length || !adminClient) break;
      if (!postId) {
        console.error("Post image metadata could not be linked to a post.");
        return jsonResponse(500, { message: "The post images could not be saved." });
      }
      const { error: imageInsertError } = await adminClient.from("post_images").upsert(
        postImages.map((image) => ({
          post_id: postId,
          image_path: image.image_path,
          order_index: image.order_index,
          alt_text: image.alt_text,
        })),
        { onConflict: "post_id,order_index" },
      );
      if (imageInsertError) {
        console.error("Could not save post image metadata:", imageInsertError);
        const { error: rollbackError } = await adminClient.from("posts")
          .delete()
          .eq("id", postId)
          .eq("author_id", userData.user.id);
        if (rollbackError) {
          console.error("Could not roll back a post after image metadata failed:", rollbackError);
        }
        return jsonResponse(500, { message: "The post images could not be saved." });
      }
      break;
    }
    case "create_video_post": {
      const postStatus = payload.status === undefined ? "published" : payload.status;
      const audience = payload.audience === undefined ? "public" : payload.audience;
      const scheduledAt = isPostStatus(postStatus)
        ? scheduledAtFor(postStatus, payload.scheduled_at)
        : undefined;
      const postId = typeof payload.id === "string" ? payload.id : "";
      const durationSeconds = payload.duration_seconds;
      const width = payload.width;
      const height = payload.height;
      const videoPath = payload.video_path;
      const thumbnailPath = payload.thumbnail_path;
      const videoExtension = typeof videoPath === "string" && videoPath.endsWith(".webm")
        ? "webm"
        : "mp4";
      const expectedVideoPath = `${userData.user.id}/${postId}.${videoExtension}`;
      const expectedThumbnailPath = `${userData.user.id}/${postId}.jpg`;
      if (
        !isPostStatus(postStatus)
        || !isPostAudience(audience)
        || scheduledAt === undefined
        || !isUuid(postId)
        || !isOptionalText(payload.title, 140)
        || typeof payload.category !== "string"
        || payload.category.length > 40
        || typeof payload.excerpt !== "string"
        || payload.excerpt.length > 420
        || typeof videoPath !== "string"
        || videoPath !== expectedVideoPath
        || typeof thumbnailPath !== "string"
        || thumbnailPath !== expectedThumbnailPath
        || typeof durationSeconds !== "number"
        || !Number.isFinite(durationSeconds)
        || durationSeconds <= 0
        || durationSeconds > 90
        || typeof width !== "number"
        || !Number.isInteger(width)
        || width < 1
        || width > 8192
        || typeof height !== "number"
        || !Number.isInteger(height)
        || height < 1
        || height > 8192
      ) {
        return jsonResponse(400, { message: "Invalid video post details." });
      }

      const { data: verified, error: verificationError } = await userClient.rpc("is_verified");
      if (verificationError) {
        console.error("Could not verify the video post creator's email:", verificationError);
        return jsonResponse(503, { message: "Video posting is temporarily unavailable." });
      }
      if (verified !== true) {
        return jsonResponse(403, { message: "Please verify your email to share a video." });
      }

      const [
        { data: isMember, error: membershipError },
        { data: isAdmin, error: adminError },
      ] = await Promise.all([
        userClient.rpc("is_genz_social_member"),
        userClient.rpc("is_admin"),
      ]);
      if (membershipError || adminError) {
        console.error("Could not verify the video post creator's community membership:", membershipError ?? adminError);
        return jsonResponse(503, { message: "Video posting is temporarily unavailable." });
      }
      if (isMember !== true && isAdmin !== true) {
        return jsonResponse(403, { message: "A community account is required to share a video." });
      }

      const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
      if (!serviceRoleKey) {
        console.error("Video posts are missing the service-role configuration.");
        return jsonResponse(503, { message: "Video posting is temporarily unavailable." });
      }
      const adminClient = createClient(supabaseUrl, serviceRoleKey, {
        auth: { autoRefreshToken: false, persistSession: false },
      });

      const videoExtensionMime = videoExtension === "webm" ? "video/webm" : "video/mp4";
      const [{ data: videoObjects, error: videoListError }, { data: thumbnailObjects, error: thumbnailListError }] =
        await Promise.all([
          adminClient.storage.from("post-videos").list(userData.user.id, {
            search: `${postId}.${videoExtension}`,
          }),
          adminClient.storage.from("post-video-thumbnails").list(userData.user.id, {
            search: `${postId}.jpg`,
          }),
        ]);
      if (videoListError || thumbnailListError) {
        console.error("Could not verify uploaded video media:", videoListError ?? thumbnailListError);
        return jsonResponse(503, { message: "The uploaded video could not be verified." });
      }
      const videoObject = videoObjects?.find((object) => object.name === `${postId}.${videoExtension}`);
      const thumbnailObject = thumbnailObjects?.find((object) => object.name === `${postId}.jpg`);
      const videoSize = Number(videoObject?.metadata?.size);
      const thumbnailSize = Number(thumbnailObject?.metadata?.size);
      if (
        !videoObject
        || !Number.isFinite(videoSize)
        || videoSize < 1
        || videoSize > 50 * 1024 * 1024
        || videoObject.metadata?.mimetype !== videoExtensionMime
        || !thumbnailObject
        || !Number.isFinite(thumbnailSize)
        || thumbnailSize < 1
        || thumbnailSize > 1024 * 1024
        || thumbnailObject.metadata?.mimetype !== "image/jpeg"
      ) {
        return jsonResponse(400, { message: "Upload a valid MP4 or WebM video and its thumbnail." });
      }

      let allowed: boolean;
      try {
        allowed = await checkRateLimit(
          adminClient,
          `user:${userData.user.id}:video_posts`,
          5,
          3600,
        );
      } catch (error) {
        console.error("Could not check the video post rate limit:", error);
        return jsonResponse(503, { message: "Video posting is temporarily unavailable." });
      }
      if (!allowed) {
        return jsonResponse(429, {
          message: "You’ve reached the limit of 5 video posts per hour. Please try again later.",
        }, retryAfterSeconds(3600));
      }

      const { error: postError } = await userClient.from("posts").insert({
        id: postId,
        author_id: userData.user.id,
        category: payload.category,
        title: optionalText(payload.title),
        excerpt: payload.excerpt.trim(),
        status: postStatus,
        audience,
        ...(scheduledAt ? { scheduled_at: scheduledAt } : {}),
      });
      if (postError) {
        result = { error: postError };
        break;
      }

      const { error: videoInsertError } = await adminClient.from("post_videos").insert({
        post_id: postId,
        url: videoPath,
        thumbnail_url: thumbnailPath,
        duration_seconds: durationSeconds,
        width,
        height,
      });
      if (videoInsertError) {
        console.error("Could not attach the uploaded video to its post:", videoInsertError);
        const [{ error: postCleanupError }, { error: videoCleanupError }, { error: thumbnailCleanupError }] =
          await Promise.all([
            adminClient.from("posts").delete().eq("id", postId),
            adminClient.storage.from("post-videos").remove([videoPath]),
            adminClient.storage.from("post-video-thumbnails").remove([thumbnailPath]),
          ]);
        if (postCleanupError || videoCleanupError || thumbnailCleanupError) {
          console.error("Could not fully clean up an incomplete video post:", {
            postCleanupError,
            videoCleanupError,
            thumbnailCleanupError,
          });
        }
        return jsonResponse(500, { message: "The video could not be attached to its post." });
      }

      return jsonResponse(200, { ok: true, post_id: postId });
    }
    case "update_post": {
      const postId = payload.post_id;
      const postStatus = payload.status;
      const scheduledAt = isPostStatus(postStatus)
        ? scheduledAtFor(postStatus, payload.scheduled_at)
        : undefined;
      if (
        !isUuid(postId)
        || !isPostStatus(postStatus)
        || scheduledAt === undefined
        || !isOptionalText(payload.title, 140)
        || typeof payload.category !== "string"
        || payload.category.length > 40
        || typeof payload.excerpt !== "string"
        || payload.excerpt.length > 420
      ) {
        return jsonResponse(400, { message: "Invalid post details." });
      }
      const { data: verified, error: verificationError } = await userClient.rpc("is_verified");
      if (verificationError) {
        console.error("Could not verify the post editor's email:", verificationError);
        return jsonResponse(503, { message: "Post editing is temporarily unavailable." });
      }
      if (verified !== true) {
        return jsonResponse(403, { message: "Please verify your email before editing or scheduling a post." });
      }

      const { data, error } = await userClient
        .from("posts")
        .update({
          title: optionalText(payload.title),
          category: payload.category.trim(),
          excerpt: payload.excerpt.trim(),
          status: postStatus,
          scheduled_at: scheduledAt,
        })
        .eq("id", postId)
        .eq("author_id", userData.user.id)
        .select("id");
      if (error) {
        result = { error };
        break;
      }
      if (!data?.length) {
        return jsonResponse(404, { message: "This post is no longer available to edit." });
      }
      return jsonResponse(200, { ok: true, post_id: postId });
    }
    case "delete_post": {
      if (!isUuid(payload.post_id)) {
        return jsonResponse(400, { message: "Invalid post details." });
      }
      const { data: post, error: postReadError } = await userClient
        .from("posts")
        .select("id,status,image_path")
        .eq("id", payload.post_id)
        .eq("author_id", userData.user.id)
        .maybeSingle();
      if (postReadError) {
        console.error("Could not load the post to delete:", postReadError);
        return jsonResponse(500, { message: "The post could not be loaded for deletion." });
      }
      if (!post || (post.status !== "draft" && post.status !== "scheduled")) {
        return jsonResponse(404, { message: "This draft or scheduled post is no longer available." });
      }

      const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
      if (!serviceRoleKey) {
        console.error("Post deletion is missing the service-role configuration.");
        return jsonResponse(503, { message: "Post deletion is temporarily unavailable." });
      }
      const adminClient = createClient(supabaseUrl, serviceRoleKey, {
        auth: { autoRefreshToken: false, persistSession: false },
      });
      const { data: videos, error: videoReadError } = await adminClient
        .from("post_videos")
        .select("url,thumbnail_url")
        .eq("post_id", post.id);
      if (videoReadError) {
        console.error("Could not load video media for the post being deleted:", videoReadError);
        return jsonResponse(500, { message: "The post's media could not be loaded for deletion." });
      }
      const { data: postImages, error: imageReadError } = await adminClient
        .from("post_images")
        .select("image_path")
        .eq("post_id", post.id);
      if (imageReadError) {
        console.error("Could not load photo media for the post being deleted:", imageReadError);
        return jsonResponse(500, { message: "The post's photos could not be loaded for deletion." });
      }
      const postImagePaths = new Set<string>();
      for (const image of postImages ?? []) {
        if (typeof image.image_path !== "string" || !isOwnedPostImagePath(image.image_path, userData.user.id)) {
          console.error("The post contains an invalid photo path; deletion stopped.");
          return jsonResponse(500, { message: "The post contains an invalid photo path." });
        }
        postImagePaths.add(image.image_path);
      }
      if (
        post.image_path !== null
        && (typeof post.image_path !== "string"
          || !isOwnedPostImagePath(post.image_path, userData.user.id))
      ) {
        console.error("The post contains an invalid photo path; deletion stopped.");
        return jsonResponse(500, { message: "The post contains an invalid photo path." });
      }
      if (typeof post.image_path === "string") postImagePaths.add(post.image_path);
      const videoPaths: string[] = [];
      const thumbnailPaths: string[] = [];
      for (const video of videos ?? []) {
        if (
          typeof video.url !== "string"
          || !new RegExp(`^${userData.user.id}/${post.id}\\.(mp4|webm)$`, "i").test(video.url)
          || typeof video.thumbnail_url !== "string"
          || video.thumbnail_url !== `${userData.user.id}/${post.id}.jpg`
        ) {
          console.error("The post contains invalid video media paths; deletion stopped.");
          return jsonResponse(500, { message: "The post contains invalid media paths." });
        }
        videoPaths.push(video.url);
        thumbnailPaths.push(video.thumbnail_url);
      }

      const { error: deleteError } = await userClient
        .from("posts")
        .delete()
        .eq("id", post.id)
        .eq("author_id", userData.user.id);
      if (deleteError) {
        result = { error: deleteError };
        break;
      }

      const cleanupResults = await Promise.all([
        postImagePaths.size
          ? adminClient.storage.from("post-images").remove([...postImagePaths])
          : Promise.resolve({ error: null }),
        videoPaths.length
          ? adminClient.storage.from("post-videos").remove(videoPaths)
          : Promise.resolve({ error: null }),
        thumbnailPaths.length
          ? adminClient.storage.from("post-video-thumbnails").remove(thumbnailPaths)
          : Promise.resolve({ error: null }),
      ]);
      const cleanupError = cleanupResults.find((cleanup) => cleanup.error)?.error;
      if (cleanupError) {
        console.error("The post was deleted, but its media cleanup failed:", cleanupError);
        return jsonResponse(500, { message: "The post was deleted, but some attached media could not be removed." });
      }
      return jsonResponse(200, { ok: true });
    }
    case "create_comment": {
      if (typeof payload.post_id !== "string" || !isText(payload.body, 240)) {
        return jsonResponse(400, { message: "Invalid comment details." });
      }
      result = await userClient.from("post_comments").insert({
        post_id: payload.post_id,
        user_id: userData.user.id,
        body: payload.body.trim(),
      });
      break;
    }
    case "create_story": {
      const media = payload.media;
      if (
        !isFile(media)
        || media.size === 0
        || media.size > 5 * 1024 * 1024
        || !storyMediaExtensions[media.type]
        || typeof payload.caption !== "string"
        || payload.caption.length > 420
      ) {
        return jsonResponse(400, { message: "Choose a JPEG, PNG or WebP story image under 5 MB." });
      }

      const { data: verified, error: verificationError } = await userClient.rpc("is_verified");
      if (verificationError) {
        console.error("Could not verify the story creator's email:", verificationError);
        return jsonResponse(503, { message: "Story creation is temporarily unavailable." });
      }
      if (verified !== true) {
        return jsonResponse(403, { message: "Please verify your email to share a story." });
      }

      const [
        { data: isMember, error: membershipError },
        { data: isAdmin, error: adminError },
      ] = await Promise.all([
        userClient.rpc("is_genz_social_member"),
        userClient.rpc("is_admin"),
      ]);
      if (membershipError || adminError) {
        console.error("Could not verify the story creator's community membership:", membershipError ?? adminError);
        return jsonResponse(503, { message: "Story creation is temporarily unavailable." });
      }
      if (isMember !== true && isAdmin !== true) {
        return jsonResponse(403, { message: "A community account is required to share a story." });
      }

      const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
      if (!serviceRoleKey) {
        console.error("Social stories are missing the service-role configuration.");
        return jsonResponse(503, { message: "Story creation is temporarily unavailable." });
      }
      const adminClient = createClient(supabaseUrl, serviceRoleKey, {
        auth: { autoRefreshToken: false, persistSession: false },
      });
      let allowed: boolean;
      try {
        allowed = await checkRateLimit(
          adminClient,
          `user:${userData.user.id}:stories`,
          10,
          86400,
        );
      } catch (error) {
        console.error("Could not check the story rate limit:", error);
        return jsonResponse(503, { message: "Story creation is temporarily unavailable." });
      }
      if (!allowed) {
        return jsonResponse(429, {
          message: "You’ve reached the daily limit for stories. Please try again tomorrow.",
        }, retryAfterSeconds(86400));
      }

      const storyId = crypto.randomUUID();
      const mediaPath = `${userData.user.id}/${storyId}.${storyMediaExtensions[media.type]}`;
      const { error: uploadError } = await adminClient.storage
        .from("stories")
        .upload(mediaPath, media, { contentType: media.type, upsert: false });
      if (uploadError) {
        console.error("Could not upload story media:", uploadError);
        return jsonResponse(502, { message: "The story image could not be uploaded." });
      }

      const { error: storyError } = await adminClient.from("stories").insert({
        id: storyId,
        user_id: userData.user.id,
        media_url: mediaPath,
        media_type: "image",
        caption: payload.caption.trim(),
      });
      if (storyError) {
        const { error: cleanupError } = await adminClient.storage.from("stories").remove([mediaPath]);
        if (cleanupError) {
          console.error("Could not clean up an unattached story image:", cleanupError);
        }
        result = { error: storyError };
        break;
      }

      return jsonResponse(200, { ok: true, story_id: storyId });
    }
    case "view_story": {
      if (!isUuid(payload.story_id)) {
        return jsonResponse(400, { message: "Invalid story details." });
      }

      const [
        { data: isMember, error: membershipError },
        { data: isAdmin, error: adminError },
      ] = await Promise.all([
        userClient.rpc("is_genz_social_member"),
        userClient.rpc("is_admin"),
      ]);
      if (membershipError || adminError) {
        console.error("Could not verify the story viewer's community membership:", membershipError ?? adminError);
        return jsonResponse(503, { message: "Story viewing is temporarily unavailable." });
      }
      if (isMember !== true && isAdmin !== true) {
        return jsonResponse(403, { message: "A community account is required to view stories." });
      }

      const { data: canViewStory, error: visibilityError } = await userClient.rpc(
        "can_view_social_story",
        { target_story_id: payload.story_id },
      );
      if (visibilityError) {
        console.error("Could not verify story visibility:", visibilityError);
        return jsonResponse(503, { message: "Story viewing is temporarily unavailable." });
      }
      if (canViewStory !== true) {
        return jsonResponse(403, { message: "This story is not available." });
      }

      const { data: story, error: storyReadError } = await userClient
        .from("stories")
        .select("user_id")
        .eq("id", payload.story_id)
        .maybeSingle();
      if (storyReadError) {
        console.error("Could not load the viewed story:", storyReadError);
        return jsonResponse(503, { message: "Story viewing is temporarily unavailable." });
      }
      if (!story) {
        return jsonResponse(404, { message: "This story is no longer available." });
      }
      if (story.user_id === userData.user.id) {
        return jsonResponse(200, { ok: true, recorded: false });
      }
      if (ghostModeEnabled) {
        return jsonResponse(200, { ok: true, recorded: false });
      }

      const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
      if (!serviceRoleKey) {
        console.error("Story views are missing the service-role configuration.");
        return jsonResponse(503, { message: "Story viewing is temporarily unavailable." });
      }
      const adminClient = createClient(supabaseUrl, serviceRoleKey, {
        auth: { autoRefreshToken: false, persistSession: false },
      });
      const { error: viewError } = await adminClient.from("story_views").upsert({
        story_id: payload.story_id,
        viewer_id: userData.user.id,
      }, { onConflict: "story_id,viewer_id", ignoreDuplicates: true });
      if (viewError) {
        console.error("Could not record the story view:", viewError);
        return jsonResponse(500, { message: "Your story view could not be recorded." });
      }
      return jsonResponse(200, { ok: true, recorded: true });
    }
    case "create_highlight": {
      if (
        !isText(payload.title, 50)
        || !Array.isArray(payload.story_ids)
        || payload.story_ids.length < 1
        || payload.story_ids.length > 100
        || !payload.story_ids.every(isUuid)
        || new Set(payload.story_ids).size !== payload.story_ids.length
        || (payload.cover_url !== undefined && payload.cover_url !== null && typeof payload.cover_url !== "string")
      ) {
        return jsonResponse(400, { message: "Choose a title and at least one valid story for this Highlight." });
      }

      const accessResponse = await requireVerifiedCommunityMember("Creating a Story Highlight", "Story Highlights");
      if (accessResponse) return accessResponse;
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Story Highlights are missing the service-role configuration.");
        return jsonResponse(503, { message: "Story Highlights are temporarily unavailable." });
      }

      const { data: stories, error: storyError } = await adminClient
        .from("stories")
        .select("id,media_url")
        .eq("user_id", userData.user.id)
        .in("id", payload.story_ids)
        .gt("expires_at", new Date().toISOString());
      if (storyError) {
        console.error("Could not load stories for a new Highlight:", storyError);
        return jsonResponse(500, { message: "The selected stories could not be loaded." });
      }
      if (!stories || stories.length !== payload.story_ids.length) {
        return jsonResponse(400, { message: "Only your active stories can be added to a new Highlight." });
      }
      const coverUrl = payload.cover_url === undefined
        ? stories[0].media_url
        : payload.cover_url;
      if (coverUrl !== null && !stories.some((story) => story.media_url === coverUrl)) {
        return jsonResponse(400, { message: "Choose a cover from the selected stories." });
      }
      const limitResponse = await takeRateLimit(
        adminClient,
        `user:${userData.user.id}:highlights`,
        5,
        86400,
        "Story Highlights",
      );
      if (limitResponse) return limitResponse;

      const { data: highlight, error: highlightError } = await adminClient
        .from("highlights")
        .insert({
          user_id: userData.user.id,
          title: payload.title.trim(),
          cover_url: coverUrl,
        })
        .select("id")
        .single();
      if (highlightError || !highlight) {
        console.error("Could not create a Story Highlight:", highlightError);
        return jsonResponse(500, { message: "The Story Highlight could not be created." });
      }

      const { error: itemError } = await adminClient.from("highlight_items").insert(
        payload.story_ids.map((storyId, orderIndex) => ({
          highlight_id: highlight.id,
          story_id: storyId,
          order_index: orderIndex,
        })),
      );
      if (itemError) {
        console.error("Could not add stories to a new Highlight:", itemError);
        const { error: cleanupError } = await adminClient.from("highlights").delete().eq("id", highlight.id);
        if (cleanupError) {
          console.error("Could not clean up an incomplete Story Highlight:", cleanupError);
        }
        return jsonResponse(500, { message: "The Story Highlight could not be completed." });
      }
      return jsonResponse(200, { ok: true, highlight_id: highlight.id });
    }
    case "update_highlight": {
      if (
        !isUuid(payload.highlight_id)
        || (payload.title !== undefined && !isText(payload.title, 50))
        || (payload.cover_url !== undefined && payload.cover_url !== null && typeof payload.cover_url !== "string")
        || (payload.title === undefined && payload.cover_url === undefined)
      ) {
        return jsonResponse(400, { message: "Invalid Story Highlight details." });
      }

      const accessResponse = await requireVerifiedCommunityMember("Updating a Story Highlight", "Story Highlights");
      if (accessResponse) return accessResponse;
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Story Highlights are missing the service-role configuration.");
        return jsonResponse(503, { message: "Story Highlights are temporarily unavailable." });
      }
      const { data: highlight, error: highlightReadError } = await adminClient
        .from("highlights")
        .select("id")
        .eq("id", payload.highlight_id)
        .eq("user_id", userData.user.id)
        .maybeSingle();
      if (highlightReadError) {
        console.error("Could not load the Story Highlight:", highlightReadError);
        return jsonResponse(500, { message: "The Story Highlight could not be loaded." });
      }
      if (!highlight) return jsonResponse(404, { message: "This Story Highlight is unavailable." });

      const changes: Record<string, unknown> = {};
      if (payload.title !== undefined) changes.title = payload.title.trim();
      if (payload.cover_url !== undefined) {
        if (payload.cover_url === null) {
          changes.cover_url = null;
        } else {
          const { data: items, error: itemReadError } = await adminClient
            .from("highlight_items")
            .select("story_id")
            .eq("highlight_id", highlight.id);
          if (itemReadError) {
            console.error("Could not load Highlight stories:", itemReadError);
            return jsonResponse(500, { message: "The Highlight stories could not be loaded." });
          }
          const storyIds = (items ?? []).map((item) => item.story_id);
          const { data: stories, error: storyReadError } = storyIds.length
            ? await adminClient.from("stories").select("media_url").eq("user_id", userData.user.id).in("id", storyIds)
            : { data: [], error: null };
          if (storyReadError) {
            console.error("Could not load Highlight cover stories:", storyReadError);
            return jsonResponse(500, { message: "The Highlight cover could not be loaded." });
          }
          if (!stories?.some((story) => story.media_url === payload.cover_url)) {
            return jsonResponse(400, { message: "Choose a cover from this Highlight’s stories." });
          }
          changes.cover_url = payload.cover_url;
        }
      }
      const { error: updateError } = await adminClient
        .from("highlights")
        .update(changes)
        .eq("id", highlight.id)
        .eq("user_id", userData.user.id);
      if (updateError) {
        console.error("Could not update the Story Highlight:", updateError);
        return jsonResponse(500, { message: "The Story Highlight could not be updated." });
      }
      return jsonResponse(200, { ok: true });
    }
    case "delete_highlight": {
      if (!isUuid(payload.highlight_id)) {
        return jsonResponse(400, { message: "Invalid Story Highlight details." });
      }
      const accessResponse = await requireVerifiedCommunityMember("Deleting a Story Highlight", "Story Highlights");
      if (accessResponse) return accessResponse;
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Story Highlights are missing the service-role configuration.");
        return jsonResponse(503, { message: "Story Highlights are temporarily unavailable." });
      }
      const { error: deleteError, count } = await adminClient
        .from("highlights")
        .delete({ count: "exact" })
        .eq("id", payload.highlight_id)
        .eq("user_id", userData.user.id);
      if (deleteError) {
        console.error("Could not delete the Story Highlight:", deleteError);
        return jsonResponse(500, { message: "The Story Highlight could not be deleted." });
      }
      if (count === 0) return jsonResponse(404, { message: "This Story Highlight is unavailable." });
      return jsonResponse(200, { ok: true });
    }
    case "add_story_to_highlight": {
      if (!isUuid(payload.highlight_id) || !isUuid(payload.story_id)) {
        return jsonResponse(400, { message: "Invalid Story Highlight details." });
      }
      const accessResponse = await requireVerifiedCommunityMember("Updating a Story Highlight", "Story Highlights");
      if (accessResponse) return accessResponse;
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Story Highlights are missing the service-role configuration.");
        return jsonResponse(503, { message: "Story Highlights are temporarily unavailable." });
      }
      const { data: highlight, error: highlightError } = await adminClient
        .from("highlights")
        .select("id,cover_url")
        .eq("id", payload.highlight_id)
        .eq("user_id", userData.user.id)
        .maybeSingle();
      if (highlightError) {
        console.error("Could not load the Story Highlight:", highlightError);
        return jsonResponse(500, { message: "The Story Highlight could not be loaded." });
      }
      if (!highlight) return jsonResponse(404, { message: "This Story Highlight is unavailable." });
      const { data: story, error: storyError } = await adminClient
        .from("stories")
        .select("id,media_url")
        .eq("id", payload.story_id)
        .eq("user_id", userData.user.id)
        .gt("expires_at", new Date().toISOString())
        .maybeSingle();
      if (storyError) {
        console.error("Could not load the story to add to a Highlight:", storyError);
        return jsonResponse(500, { message: "The selected story could not be loaded." });
      }
      if (!story) return jsonResponse(404, { message: "Only your active stories can be added to a Highlight." });
      const { data: items, error: itemsError } = await adminClient
        .from("highlight_items")
        .select("story_id,order_index")
        .eq("highlight_id", highlight.id)
        .order("order_index", { ascending: false })
        .limit(100);
      if (itemsError) {
        console.error("Could not load Highlight stories:", itemsError);
        return jsonResponse(500, { message: "The Highlight stories could not be loaded." });
      }
      if (items?.some((item) => item.story_id === story.id)) {
        if (!highlight.cover_url) {
          const { error: coverError } = await adminClient
            .from("highlights")
            .update({ cover_url: story.media_url })
            .eq("id", highlight.id);
          if (coverError) {
            console.error("The story is already in the Highlight, but its cover could not be updated:", coverError);
            return jsonResponse(500, { message: "The story is saved, but the Highlight cover could not be updated." });
          }
        }
        return jsonResponse(200, { ok: true });
      }
      if ((items?.length ?? 0) >= 100) {
        return jsonResponse(400, { message: "A Highlight can contain up to 100 stories." });
      }
      const { error: addError } = await adminClient.from("highlight_items").insert({
        highlight_id: highlight.id,
        story_id: story.id,
        order_index: (items?.[0]?.order_index ?? -1) + 1,
      });
      if (addError) {
        console.error("Could not add the story to the Highlight:", addError);
        return jsonResponse(500, { message: "The story could not be added to this Highlight." });
      }
      if (!highlight.cover_url) {
        const { error: coverError } = await adminClient
          .from("highlights")
          .update({ cover_url: story.media_url })
          .eq("id", highlight.id);
        if (coverError) {
          console.error("The story was added, but the Highlight cover could not be updated:", coverError);
          return jsonResponse(500, { message: "The story was added, but the Highlight cover could not be updated." });
        }
      }
      return jsonResponse(200, { ok: true });
    }
    case "remove_story_from_highlight": {
      if (!isUuid(payload.highlight_id) || !isUuid(payload.story_id)) {
        return jsonResponse(400, { message: "Invalid Story Highlight details." });
      }
      const accessResponse = await requireVerifiedCommunityMember("Updating a Story Highlight", "Story Highlights");
      if (accessResponse) return accessResponse;
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Story Highlights are missing the service-role configuration.");
        return jsonResponse(503, { message: "Story Highlights are temporarily unavailable." });
      }
      const { data: highlight, error: highlightError } = await adminClient
        .from("highlights")
        .select("id,cover_url")
        .eq("id", payload.highlight_id)
        .eq("user_id", userData.user.id)
        .maybeSingle();
      if (highlightError) {
        console.error("Could not load the Story Highlight:", highlightError);
        return jsonResponse(500, { message: "The Story Highlight could not be loaded." });
      }
      if (!highlight) return jsonResponse(404, { message: "This Story Highlight is unavailable." });
      const { data: story, error: storyError } = await adminClient
        .from("stories")
        .select("media_url")
        .eq("id", payload.story_id)
        .eq("user_id", userData.user.id)
        .maybeSingle();
      if (storyError) {
        console.error("Could not load the story to remove from a Highlight:", storyError);
        return jsonResponse(500, { message: "The selected story could not be loaded." });
      }
      if (!story) return jsonResponse(404, { message: "This story is unavailable." });
      const { error: removeError, count } = await adminClient
        .from("highlight_items")
        .delete({ count: "exact" })
        .eq("highlight_id", highlight.id)
        .eq("story_id", payload.story_id);
      if (removeError) {
        console.error("Could not remove the story from a Highlight:", removeError);
        return jsonResponse(500, { message: "The story could not be removed from this Highlight." });
      }
      if (count === 0) return jsonResponse(404, { message: "This story is not in the Highlight." });
      if (highlight.cover_url === story.media_url) {
        const { data: remainingItems, error: remainingError } = await adminClient
          .from("highlight_items")
          .select("story_id")
          .eq("highlight_id", highlight.id)
          .order("order_index")
          .limit(1);
        if (remainingError) {
          console.error("The story was removed, but the next Highlight cover could not be loaded:", remainingError);
          return jsonResponse(500, { message: "The story was removed, but the Highlight cover could not be updated." });
        }
        const remainingStoryId = remainingItems?.[0]?.story_id;
        const { data: nextStory, error: nextStoryError } = remainingStoryId
          ? await adminClient.from("stories").select("media_url").eq("id", remainingStoryId).maybeSingle()
          : { data: null, error: null };
        if (nextStoryError) {
          console.error("The story was removed, but the next Highlight cover could not be loaded:", nextStoryError);
          return jsonResponse(500, { message: "The story was removed, but the Highlight cover could not be updated." });
        }
        const { error: coverError } = await adminClient
          .from("highlights")
          .update({ cover_url: nextStory?.media_url ?? null })
          .eq("id", highlight.id);
        if (coverError) {
          console.error("The story was removed, but the Highlight cover could not be updated:", coverError);
          return jsonResponse(500, { message: "The story was removed, but the Highlight cover could not be updated." });
        }
      }
      return jsonResponse(200, { ok: true });
    }
    case "create_repost": {
      if (
        !isUuid(payload.post_id)
        || (payload.quote_text !== null && payload.quote_text !== undefined
          && (typeof payload.quote_text !== "string" || payload.quote_text.length > 420))
      ) {
        return jsonResponse(400, { message: "Invalid repost details." });
      }

      const { data: verified, error: verificationError } = await userClient.rpc("is_verified");
      if (verificationError) {
        console.error("Could not verify the reposting user's email:", verificationError);
        return jsonResponse(503, { message: "Reposting is temporarily unavailable." });
      }
      if (verified !== true) {
        return jsonResponse(403, { message: "Please verify your email to repost." });
      }

      const { data: isMember, error: membershipError } = await userClient.rpc("is_genz_social_member");
      if (membershipError) {
        console.error("Could not verify the reposting user's community membership:", membershipError);
        return jsonResponse(503, { message: "Reposting is temporarily unavailable." });
      }
      if (isMember !== true) {
        return jsonResponse(403, { message: "A community account is required to repost." });
      }

      const { data: canViewPost, error: postVisibilityError } = await userClient.rpc(
        "can_view_social_post",
        { target_post_id: payload.post_id },
      );
      if (postVisibilityError) {
        console.error("Could not verify repost source-post visibility:", postVisibilityError);
        return jsonResponse(503, { message: "Reposting is temporarily unavailable." });
      }
      if (canViewPost !== true) {
        return jsonResponse(403, { message: "This post is not available to repost." });
      }

      const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
      if (!serviceRoleKey) {
        console.error("Social reposts are missing the service-role configuration.");
        return jsonResponse(503, { message: "Reposting is temporarily unavailable." });
      }
      const adminClient = createClient(supabaseUrl, serviceRoleKey, {
        auth: { autoRefreshToken: false, persistSession: false },
      });
      let allowed: boolean;
      try {
        allowed = await checkRateLimit(
          adminClient,
          `user:${userData.user.id}:reposts`,
          20,
          3600,
        );
      } catch (error) {
        console.error("Could not check the repost rate limit:", error);
        return jsonResponse(503, { message: "Reposting is temporarily unavailable." });
      }
      if (!allowed) {
        return jsonResponse(429, {
          message: "You’ve reached the hourly limit for reposts. Please try again later.",
        }, retryAfter);
      }

      result = await adminClient.from("reposts").insert({
        user_id: userData.user.id,
        post_id: payload.post_id,
        quote_text: typeof payload.quote_text === "string" ? payload.quote_text.trim() || null : null,
      });
      break;
    }
    case "toggle_bookmark": {
      if (!isUuid(payload.post_id)) {
        return jsonResponse(400, { message: "Choose a valid post to bookmark." });
      }
      const accessError = await requireVerifiedCommunityMember("Bookmarking posts", "bookmarks");
      if (accessError) return accessError;

      const { data: canViewPost, error: visibilityError } = await userClient.rpc(
        "can_view_social_post",
        { target_post_id: payload.post_id },
      );
      if (visibilityError) {
        console.error("Could not verify bookmark post visibility:", visibilityError);
        return jsonResponse(503, { message: "Bookmarks are temporarily unavailable." });
      }
      if (canViewPost !== true) {
        return jsonResponse(404, { message: "This post is unavailable to bookmark." });
      }

      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Bookmarks are missing the service-role configuration.");
        return jsonResponse(503, { message: "Bookmarks are temporarily unavailable." });
      }
      const limitResponse = await takeRateLimit(
        adminClient,
        `user:${userData.user.id}:bookmark_toggles`,
        100,
        3600,
        "bookmark toggles",
      );
      if (limitResponse) return limitResponse;

      const { data: existingBookmark, error: bookmarkReadError } = await adminClient
        .from("saved_posts")
        .select("post_id")
        .eq("user_id", userData.user.id)
        .eq("post_id", payload.post_id)
        .maybeSingle();
      if (bookmarkReadError) {
        console.error("Could not check the existing bookmark:", bookmarkReadError);
        return jsonResponse(500, { message: "The bookmark could not be updated." });
      }
      if (existingBookmark) {
        const { error: deleteError } = await adminClient
          .from("saved_posts")
          .delete()
          .eq("user_id", userData.user.id)
          .eq("post_id", payload.post_id);
        if (deleteError) {
          console.error("Could not remove the bookmark:", deleteError);
          return jsonResponse(500, { message: "The bookmark could not be removed." });
        }
        return jsonResponse(200, { ok: true, saved: false });
      }

      const { error: insertError } = await adminClient.from("saved_posts").insert({
        user_id: userData.user.id,
        post_id: payload.post_id,
      });
      if (insertError) {
        if (insertError.code === "23505") {
          return jsonResponse(409, { message: "The bookmark changed in another session. Try again." });
        }
        console.error("Could not add the bookmark:", insertError);
        return jsonResponse(500, { message: "The bookmark could not be added." });
      }
      return jsonResponse(200, { ok: true, saved: true });
    }
    case "react": {
      const reactionType = payload.type;
      if (
        !isUuid(payload.post_id)
        || !(reactionType === null || isReactionType(reactionType))
      ) {
        return jsonResponse(400, { message: "Invalid reaction details." });
      }

      const { data: verified, error: verificationError } = await userClient.rpc("is_verified");
      if (verificationError) {
        console.error("Could not verify the reacting user's email:", verificationError);
        return jsonResponse(503, { message: "Reactions are temporarily unavailable." });
      }
      if (verified !== true) {
        return jsonResponse(403, { message: "Verify email to react." });
      }

      const [
        { data: isMember, error: membershipError },
        { data: isAdmin, error: adminError },
      ] = await Promise.all([
        userClient.rpc("is_genz_social_member"),
        userClient.rpc("is_admin"),
      ]);
      if (membershipError || adminError) {
        console.error("Could not verify the reacting user's community membership:", membershipError ?? adminError);
        return jsonResponse(503, { message: "Reactions are temporarily unavailable." });
      }
      if (isMember !== true && isAdmin !== true) {
        return jsonResponse(403, { message: "A community account is required to react." });
      }

      const { data: canReact, error: reactionPermissionError } = await userClient.rpc(
        "can_react_to_social_post",
        { target_post_id: payload.post_id },
      );
      if (reactionPermissionError) {
        console.error("Could not verify reaction permission:", reactionPermissionError);
        return jsonResponse(503, { message: "Reactions are temporarily unavailable." });
      }
      if (canReact !== true) {
        return jsonResponse(403, { message: "This post is not available to react to." });
      }

      const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
      if (!serviceRoleKey) {
        console.error("Social reactions are missing the service-role configuration.");
        return jsonResponse(503, { message: "Reactions are temporarily unavailable." });
      }
      const adminClient = createClient(supabaseUrl, serviceRoleKey, {
        auth: { autoRefreshToken: false, persistSession: false },
      });
      let allowed: boolean;
      try {
        allowed = await checkRateLimit(
          adminClient,
          `user:${userData.user.id}:reactions`,
          200,
          3600,
        );
      } catch (error) {
        console.error("Could not check the reaction rate limit:", error);
        return jsonResponse(503, { message: "Reactions are temporarily unavailable." });
      }
      if (!allowed) {
        return jsonResponse(429, {
          message: "You’ve reached the hourly limit for reactions. Please try again later.",
        }, retryAfter);
      }

      result = reactionType === null
        ? await adminClient.from("reactions")
          .delete()
          .eq("user_id", userData.user.id)
          .eq("post_id", payload.post_id)
        : await adminClient.from("reactions").upsert({
          user_id: userData.user.id,
          post_id: payload.post_id,
          type: reactionType,
        }, { onConflict: "user_id,post_id" });
      break;
    }
    case "send_message": {
      const bodyText = typeof payload.body === "string" ? payload.body.trim() : "";
      const hasMedia = payload.media !== undefined && payload.media !== null && payload.media !== "";
      const media = hasMedia && isFile(payload.media) ? payload.media : null;
      const mediaType = media?.type.split(";")[0]?.trim().toLowerCase();
      const voiceNoteExtension = mediaType ? voiceNoteMediaExtensions[mediaType] : undefined;
      const mediaExtension = media
        ? directMessageMediaExtensions[media.type] ?? voiceNoteExtension
        : undefined;
      const isVoiceNote = voiceNoteExtension !== undefined;
      const isVanishMode = payload.is_vanish_mode === true;
      if (
        !isUuid(payload.conversation_id)
        || (typeof payload.body !== "string" && payload.body !== undefined)
        || bodyText.length > 2000
        || (!bodyText && !media)
        || (hasMedia && (
          !media
          || !mediaExtension
          || media.size < 1
          || media.size > (isVoiceNote ? 10 : 20) * 1024 * 1024
        ))
        || (payload.is_vanish_mode !== undefined && typeof payload.is_vanish_mode !== "boolean")
      ) {
        return jsonResponse(400, { message: "Invalid message details." });
      }
      const access = await authorizeConversation(payload.conversation_id, "send");
      if ("response" in access) return access.response;
      const adminClient = createAdminClient();
      if (!adminClient) {
        console.error("Direct messages are missing the service-role configuration.");
        return jsonResponse(503, { message: "Messages are temporarily unavailable." });
      }

      let mediaPath: string | null = null;
      if (media && mediaExtension) {
        mediaPath = `${userData.user.id}/dm/${payload.conversation_id}/${crypto.randomUUID()}.${mediaExtension}`;
        const bucket = isVoiceNote ? "voice-notes" : "vault-media";
        const contentType = isVoiceNote ? mediaType : media.type;
        const { error: uploadError } = await adminClient.storage.from(bucket)
          .upload(mediaPath, media, { contentType, upsert: false });
        if (uploadError) {
          console.error("Could not upload direct message media:", uploadError);
          return jsonResponse(500, { message: "The message media could not be uploaded." });
        }
      }

      result = await adminClient.from("direct_messages").insert({
        conversation_id: payload.conversation_id,
        sender_id: userData.user.id,
        body: bodyText || (isVoiceNote ? "Voice note" : media?.type.startsWith("video/") ? "Video" : "Photo"),
        is_vanish_mode: isVanishMode,
        media_path: mediaPath,
        media_type: isVoiceNote ? mediaType : media?.type ?? null,
      });
      if (result.error && mediaPath) {
        const bucket = isVoiceNote ? "voice-notes" : "vault-media";
        const { error: cleanupError } = await adminClient.storage.from(bucket).remove([mediaPath]);
        if (cleanupError) console.error("Could not remove the failed direct message upload:", cleanupError);
      }
      break;
    }
    case "report_post": {
      if (
        typeof payload.post_id !== "string"
        || typeof payload.reason !== "string"
        || typeof payload.details !== "string"
        || payload.details.length > 400
      ) {
        return jsonResponse(400, { message: "Invalid report details." });
      }
      result = await userClient.from("post_reports").insert({
        post_id: payload.post_id,
        reporter_id: userData.user.id,
        reason: payload.reason,
        details: payload.details.trim(),
      });
      break;
    }
    case "report_comment": {
      if (
        typeof payload.comment_id !== "string"
        || typeof payload.reason !== "string"
        || typeof payload.details !== "string"
        || payload.details.length > 400
      ) {
        return jsonResponse(400, { message: "Invalid report details." });
      }
      result = await userClient.rpc("report_comment", {
        p_comment_id: payload.comment_id,
        p_reason: payload.reason,
        p_details: payload.details.trim(),
      });
      break;
    }
    case "report_message": {
      if (
        typeof payload.message_id !== "string"
        || typeof payload.reason !== "string"
        || typeof payload.details !== "string"
        || payload.details.length > 400
      ) {
        return jsonResponse(400, { message: "Invalid report details." });
      }
      result = await userClient.rpc("report_direct_message", {
        p_message_id: payload.message_id,
        p_reason: payload.reason,
        p_details: payload.details.trim(),
      });
      break;
    }
    default:
      return jsonResponse(400, { message: "Unsupported social action." });
  }

  if (result.error) {
    if (result.error.message.includes("RATE_LIMIT_EXCEEDED")) {
      return jsonResponse(429, {
        message: "You’ve reached the hourly limit for this action. Please try again later.",
      }, retryAfter);
    }
    if (result.error.code === "23505") {
      return jsonResponse(409, { code: result.error.code, message: result.error.message });
    }
    const status = result.error.code === "42501" ? 403 : 400;
    return jsonResponse(status, {
      code: result.error.code ?? "SOCIAL_ACTION_FAILED",
      message: result.error.message,
    });
  }

  return jsonResponse(200, { ok: true });
};

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  const monitoringContext: EdgeErrorContext = {
    functionName: "social-write",
    action: "unknown",
    userId: null,
  };
  try {
    const response = await handleSocialWrite(request, monitoringContext);
    if (response.status >= 500) {
      await reportEdgeError(
        new Error(`Social write returned HTTP ${response.status}.`),
        monitoringContext,
        response.status,
      );
    }
    return response;
  } catch (error) {
    await reportEdgeError(error, monitoringContext, 500);
    return jsonResponse(500, { message: "This action is temporarily unavailable." });
  }
});
