import type { Page, Route } from "@playwright/test";

export const TEST_PASSWORD = "Playwright-Test-Password-123!";
export const TEST_USER_EMAIL = "e2e-user@example.test";
export const TEST_ADMIN_EMAIL = "e2e-admin@example.test";

const testUserId = "00000000-0000-4000-8000-000000000001";
const adminUserId = "00000000-0000-4000-8000-000000000002";
const postAuthorId = "00000000-0000-4000-8000-000000000003";
const postId = "00000000-0000-4000-8000-000000000101";
const publishedAt = "2026-01-01T12:00:00.000Z";

type TestRole = "user" | "admin";

interface MockOptions {
  role?: TestRole;
  includeInteractionPost?: boolean;
  includePostWithRepeatedTitle?: boolean;
  includeAIUsage?: boolean;
  failFeedLoad?: boolean;
  failProfileHandles?: boolean;
  failProfileBadges?: boolean;
  includeFollowRequest?: boolean;
  delayConnectionDegreesMs?: number;
  delayManagedPagesMs?: number;
  delayPrivacyCheckMs?: number;
  delaySendMessageMs?: number;
  failFirstSendMessage?: "network" | "server";
  sendMessageError?: string;
  delayFeedMs?: number;
  delayProfileMs?: number;
  includeMessageConversations?: boolean;
  includeExplorePost?: boolean;
  includeProfessionalEntries?: boolean;
  failFeedSummary?: boolean;
  rateLimitFeedSummary?: boolean;
  delayFeedSummaryMs?: number;
  delayCreatePostMs?: number;
  ghostMode?: boolean;
  isPanicked?: boolean;
  hasPanicPin?: boolean;
  includeVanishMessage?: boolean;
  includeVanishVoiceNote?: boolean;
  onboardingCompleted?: boolean;
  failOnboardingStatus?: boolean;
  failPinSetup?: boolean;
  failCompleteOnboarding?: boolean;
}

interface MockState {
  postAttempts: number;
  reaction: "like" | "love" | "celebrate" | "support" | "insightful" | null;
  comments: { id: string; author_name: string; avatar_url: string | null; body: string; created_at: string }[];
  uploadedImage: { path: string; contentType: string; bytes: number } | null;
  postImageAltTexts: string[];
  feedSummaryRequests: number;
  ghostMode: boolean;
  isPanicked: boolean;
  hasPanicPin: boolean;
  vaultPin: string | null;
  screenshotAlertCount: number;
  vaultUploadCount: number;
  sendMessageCount: number;
  sentMessages: {
    id: string;
    conversation_id: string;
    sender_id: string;
    body: string;
    created_at: string;
    read_at: null;
    moderator_removed: false;
    media_path: null;
    media_type: null;
    is_vanish_mode: boolean;
    vanish_viewed_at: null;
  }[];
  voiceNoteUploadCount: number;
  lastVoiceNoteVanish: boolean | null;
  vanishVoiceNoteExpiryCount: number;
  onboardingCompleted: boolean;
  avatarUrl: string | null;
  username: string;
  uploadedAvatar: { path: string; contentType: string; bytes: number } | null;
}

const accessTokenFor = (userId: string) => {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({
    sub: userId,
    aud: "authenticated",
    role: "authenticated",
    exp: Math.floor(Date.now() / 1000) + 3600,
  })).toString("base64url");
  return `${header}.${payload}.playwright-signature`;
};

const userFor = (role: TestRole) => {
  const isAdmin = role === "admin";
  return {
    id: isAdmin ? adminUserId : testUserId,
    aud: "authenticated",
    role: "authenticated",
    email: isAdmin ? TEST_ADMIN_EMAIL : TEST_USER_EMAIL,
    email_confirmed_at: publishedAt,
    phone: "",
    app_metadata: { provider: "email", providers: ["email"] },
    user_metadata: { full_name: isAdmin ? "E2E Admin" : "E2E User" },
    identities: [],
    created_at: publishedAt,
    updated_at: publishedAt,
  };
};

const fixturePost = (title = "E2E fixture post", excerpt = "A post used by the Playwright interaction test.") => ({
  feed_entry_type: "post",
  feed_item_id: postId,
  feed_created_at: publishedAt,
  reposted_by: null,
  reposted_name: null,
  quote_text: null,
  id: postId,
  author_id: postAuthorId,
  author_name: "E2E Fixture Author",
  author_avatar_url: null,
  category: "General",
  title,
  excerpt,
  image_path: null,
  image_moderation_status: "ok",
  status: "published",
  created_at: publishedAt,
});

const interactionsFor = (state: MockState) => [{
  post_id: postId,
  reaction_counts: {
    like: state.reaction === "like" ? 1 : 0,
    love: state.reaction === "love" ? 1 : 0,
    celebrate: state.reaction === "celebrate" ? 1 : 0,
    support: state.reaction === "support" ? 1 : 0,
    insightful: state.reaction === "insightful" ? 1 : 0,
  },
  reaction_count: state.reaction ? 1 : 0,
  my_reaction: state.reaction,
  comment_count: state.comments.length,
  comments: state.comments,
}];

const jsonResponse = (
  route: Route,
  body: unknown,
  status = 200,
  additionalHeaders: Record<string, string> = {},
) => route.fulfill({
  status,
  headers: {
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "*",
    "access-control-allow-methods": "GET, POST, PATCH, PUT, DELETE, OPTIONS, HEAD",
    "access-control-expose-headers": "content-range, x-total-count, retry-after",
    "content-type": "application/json",
    ...additionalHeaders,
  },
  body: JSON.stringify(body),
});

export async function mockSupabase(page: Page, options: MockOptions = {}) {
  const role = options.role ?? "user";
  const user = userFor(role);
  const state: MockState = {
    postAttempts: 0,
    reaction: null,
    comments: [],
    uploadedImage: null,
    postImageAltTexts: [],
    feedSummaryRequests: 0,
    ghostMode: options.ghostMode ?? false,
    isPanicked: options.isPanicked ?? false,
    hasPanicPin: options.hasPanicPin ?? false,
    vaultPin: null,
    screenshotAlertCount: 0,
    vaultUploadCount: 0,
    sendMessageCount: 0,
    sentMessages: [],
    voiceNoteUploadCount: 0,
    lastVoiceNoteVanish: null,
    vanishVoiceNoteExpiryCount: 0,
    onboardingCompleted: options.onboardingCompleted ?? true,
    avatarUrl: null,
    username: role === "admin" ? "e2e-admin" : "e2e-user",
    uploadedAvatar: null,
  };

  const mockBackendRoute = async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.startsWith("/storage/v1/object/avatars/")) {
      const body = request.postDataBuffer();
      const requestContentType = request.headers()["content-type"] ?? "";
      const boundary = requestContentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
      const rawBody = body?.toString("latin1") ?? "";
      const boundaryValue = boundary?.[1] ?? boundary?.[2];
      const filePart = boundaryValue
        ? rawBody.split(`--${boundaryValue}`).find((part) => part.includes('filename="'))
        : undefined;
      const headerEnd = filePart?.indexOf("\r\n\r\n") ?? -1;
      const fileType = filePart?.slice(0, headerEnd).match(/content-type:\s*(image\/[a-z0-9.+-]+)/i)?.[1];
      const payload = headerEnd >= 0
        ? filePart?.slice(headerEnd + 4).replace(/\r\n$/, "")
        : undefined;
      state.uploadedAvatar = {
        path: decodeURIComponent(url.pathname.slice("/storage/v1/object/avatars/".length)),
        contentType: fileType ?? requestContentType,
        bytes: payload ? Buffer.byteLength(payload, "latin1") : body?.byteLength ?? 0,
      };
      await jsonResponse(route, {
        Key: `avatars/${state.uploadedAvatar.path}`,
      });
      return;
    }

    if (url.pathname.startsWith("/storage/v1/object/post-images/")) {
      const body = request.postDataBuffer();
      const requestContentType = request.headers()["content-type"] ?? "";
      const boundary = requestContentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
      const rawBody = body?.toString("latin1") ?? "";
      const boundaryValue = boundary?.[1] ?? boundary?.[2];
      const filePart = boundaryValue
        ? rawBody.split(`--${boundaryValue}`).find((part) => part.includes('filename="'))
        : undefined;
      const headerEnd = filePart?.indexOf("\r\n\r\n") ?? -1;
      const fileType = filePart?.slice(0, headerEnd).match(/content-type:\s*(image\/[a-z0-9.+-]+)/i)?.[1];
      const payload = headerEnd >= 0
        ? filePart?.slice(headerEnd + 4).replace(/\r\n$/, "")
        : undefined;
      state.uploadedImage = {
        path: decodeURIComponent(url.pathname.slice("/storage/v1/object/post-images/".length)),
        contentType: fileType ?? requestContentType,
        bytes: payload ? Buffer.byteLength(payload, "latin1") : body?.byteLength ?? 0,
      };
      await jsonResponse(route, {
        Key: `post-images/${state.uploadedImage.path}`,
      });
      return;
    }

    if (request.method() === "OPTIONS") {
      await route.fulfill({
        status: 204,
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-headers": "*",
          "access-control-allow-methods": "GET, POST, PATCH, PUT, DELETE, OPTIONS, HEAD",
          "access-control-max-age": "86400",
        },
      });
      return;
    }

    if (url.pathname === "/functions/v1/login-with-username") {
      const payload = request.postDataJSON() as { identifier?: string; password?: string };
      const expectedEmail = role === "admin" ? TEST_ADMIN_EMAIL : TEST_USER_EMAIL;
      if (payload.identifier?.toLowerCase() !== expectedEmail || payload.password !== TEST_PASSWORD) {
        await jsonResponse(route, { message: "Invalid credentials." }, 401);
        return;
      }
      const accessToken = accessTokenFor(user.id);
      await jsonResponse(route, {
        session: {
          access_token: accessToken,
          refresh_token: `playwright-refresh-${role}`,
          expires_in: 3600,
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          token_type: "bearer",
          user,
        },
      });
      return;
    }

    if (url.pathname === "/functions/v1/summarize-feed") {
      state.feedSummaryRequests += 1;
      if (options.delayFeedSummaryMs) {
        await new Promise((resolve) => setTimeout(resolve, options.delayFeedSummaryMs));
      }
      if (options.rateLimitFeedSummary) {
        await jsonResponse(
          route,
          { message: "You’ve reached the limit of 5 feed summaries per day." },
          429,
          { "retry-after": "3600" },
        );
        return;
      }
      if (options.failFeedSummary) {
        await jsonResponse(route, { message: "Feed summaries are temporarily unavailable." }, 503);
        return;
      }
      await jsonResponse(route, {
        summary: "- New community updates are appearing across the feed.\n- Members are sharing useful ideas and announcements.\n- Join the latest conversations to stay involved.",
        provider: "groq",
        posts_count: 3,
      });
      return;
    }

    if (url.pathname === "/functions/v1/social-write") {
      let body: {
        action?: string;
        payload?: Record<string, unknown>;
      };
      try {
        body = request.postDataJSON() as typeof body;
      } catch {
        const formData = request.postData() ?? "";
        const action = formData.match(/name="action"\r\n\r\n([^\r\n]+)/)?.[1];
        const conversationId = formData.match(/name="conversation_id"\r\n\r\n([^\r\n]+)/)?.[1];
        const messageText = formData.match(/name="body"\r\n\r\n([^\r\n]*)/)?.[1] ?? "";
        const vanishMode = formData.match(/name="is_vanish_mode"\r\n\r\n([^\r\n]+)/)?.[1] === "true";
        const mediaFilename = formData.match(/name="media"; filename="([^"]+)"/)?.[1];
        body = {
          action,
          payload: {
            conversation_id: conversationId,
            body: messageText,
            is_vanish_mode: vanishMode,
            media_filename: mediaFilename,
          },
        };
      }
      if (state.isPanicked && body.action !== "panic_unlock") {
        await jsonResponse(route, { message: "Your account is locked. Enter your Panic PIN to continue." }, 423);
        return;
      }
      if (body.action === "update_privacy_settings") {
        if (typeof body.payload?.ghost_mode === "boolean") {
          state.ghostMode = body.payload.ghost_mode;
        }
        if (typeof body.payload?.panic_pin === "string") state.hasPanicPin = true;
        await jsonResponse(route, { ok: true, has_panic_pin: state.hasPanicPin });
        return;
      }
      if (body.action === "update_avatar") {
        const avatarUrl = body.payload?.avatar_url;
        if (typeof avatarUrl !== "string") {
          await jsonResponse(route, { message: "An avatar URL is required." }, 400);
          return;
        }
        state.avatarUrl = avatarUrl;
        await jsonResponse(route, { ok: true, avatar_url: avatarUrl });
        return;
      }
      if (body.action === "panic_lock" || body.action === "panic_unlock") {
        if (!state.hasPanicPin) {
          await jsonResponse(route, { message: "Set a Panic PIN in Privacy settings first." }, 409);
          return;
        }
        if (body.payload?.pin !== "123456") {
          await jsonResponse(route, { message: "The Panic PIN is incorrect." }, 401);
          return;
        }
        state.isPanicked = body.action === "panic_lock";
        await jsonResponse(route, { ok: true, is_panicked: state.isPanicked });
        return;
      }
      if (body.action === "onboarding_status") {
        if (options.failOnboardingStatus) {
          await jsonResponse(route, { message: "Onboarding lookup unavailable." }, 503);
          return;
        }
        await jsonResponse(route, {
          has_completed_onboarding: state.onboardingCompleted,
          has_panic_pin: state.hasPanicPin,
          has_vault_pin: state.vaultPin !== null,
        });
        return;
      }
      if (body.action === "complete_onboarding") {
        if (options.failCompleteOnboarding) {
          await jsonResponse(route, { message: "Onboarding service unavailable." }, 503);
          return;
        }
        if (
          options.failPinSetup
          && (typeof body.payload?.panic_pin === "string" || typeof body.payload?.vault_pin === "string")
        ) {
          await jsonResponse(route, { message: "Failed to save PIN. Please try again." }, 500);
          return;
        }
        state.onboardingCompleted = true;
        if (typeof body.payload?.panic_pin === "string") state.hasPanicPin = true;
        if (typeof body.payload?.vault_pin === "string") state.vaultPin = body.payload.vault_pin;
        await jsonResponse(route, {
          ok: true,
          has_completed_onboarding: true,
          has_panic_pin: state.hasPanicPin,
          has_vault_pin: state.vaultPin !== null,
        });
        return;
      }
      if (body.action === "vault_status") {
        await jsonResponse(route, { has_pin: state.vaultPin !== null });
        return;
      }
      if (body.action === "set_vault_pin") {
        const pin = body.payload?.pin;
        if (typeof pin !== "string" || !/^\d{4}$/.test(pin)) {
          await jsonResponse(route, { message: "Choose a four-digit Vault PIN." }, 400);
          return;
        }
        state.vaultPin = pin;
        await jsonResponse(route, { ok: true });
        return;
      }
      if (body.action === "unlock_vault") {
        if (body.payload?.pin !== state.vaultPin) {
          await jsonResponse(route, { message: "The Vault PIN is incorrect." }, 401);
          return;
        }
        await jsonResponse(route, { media: [] });
        return;
      }
      if (body.action === "send_vault_media") {
        state.vaultUploadCount += 1;
        await jsonResponse(route, { ok: true });
        return;
      }
      if (body.action === "send_message") {
        state.sendMessageCount += 1;
        if (options.delaySendMessageMs) {
          await new Promise((resolve) => setTimeout(resolve, options.delaySendMessageMs));
        }
        if (options.failFirstSendMessage && state.sendMessageCount === 1) {
          if (options.failFirstSendMessage === "network") {
            await route.abort("failed");
          } else {
            await jsonResponse(
              route,
              { message: options.sendMessageError ?? "The message was rejected by the server." },
              503,
            );
          }
          return;
        }
        if (typeof body.payload?.media_filename === "string" && body.payload.media_filename.startsWith("voice-note.")) {
          state.voiceNoteUploadCount += 1;
          state.lastVoiceNoteVanish = body.payload.is_vanish_mode === true;
        }
        const conversationId = body.payload?.conversation_id;
        if (typeof conversationId === "string") {
          state.sentMessages.push({
            id: `e2e-message-${state.sendMessageCount}`,
            conversation_id: conversationId,
            sender_id: user.id,
            body: typeof body.payload?.body === "string" ? body.payload.body : "Voice note",
            created_at: new Date().toISOString(),
            read_at: null,
            moderator_removed: false,
            media_path: null,
            media_type: null,
            is_vanish_mode: body.payload?.is_vanish_mode === true,
            vanish_viewed_at: null,
          });
        }
        await jsonResponse(route, { ok: true });
        return;
      }
      if (body.action === "open_vanish_media") {
        await jsonResponse(route, {
          signed_url: "data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=",
          expires_in: 10,
        });
        return;
      }
      if (body.action === "expire_vanish_voice_note") {
        state.vanishVoiceNoteExpiryCount += 1;
        await jsonResponse(route, { ok: true });
        return;
      }
      if (body.action === "sign_dm_media") {
        await jsonResponse(route, {
          signed_url: "data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=",
          expires_in: 60,
        });
        return;
      }
      if (body.action === "report_vanish_screenshot") {
        state.screenshotAlertCount += 1;
        await jsonResponse(route, { ok: true });
        return;
      }
      if (body.action === "create_post") {
        state.postAttempts += 1;
        if (options.delayCreatePostMs) {
          await new Promise((resolve) => setTimeout(resolve, options.delayCreatePostMs));
        }
        const images = body.payload?.images;
        state.postImageAltTexts = Array.isArray(images)
          ? images.flatMap((image) =>
              typeof image === "object"
              && image !== null
              && "alt_text" in image
              && typeof image.alt_text === "string"
                ? [image.alt_text]
                : []
            )
          : [];
        if (state.postAttempts > 10) {
          await jsonResponse(
            route,
            { message: "You’ve reached the limit for posts. Please try again later." },
            429,
            { "retry-after": "3600" },
          );
          return;
        }
        await jsonResponse(route, { ok: true, post_id: `e2e-post-${state.postAttempts}` });
        return;
      }
      if (body.action === "react") {
        const type = body.payload?.type;
        state.reaction = type === state.reaction ? null : type as MockState["reaction"];
        await jsonResponse(route, { ok: true });
        return;
      }
      if (body.action === "create_comment") {
        state.comments.push({
          id: `e2e-comment-${state.comments.length + 1}`,
          author_name: user.user_metadata.full_name,
          avatar_url: null,
          body: String(body.payload?.body ?? ""),
          created_at: new Date().toISOString(),
        });
        await jsonResponse(route, { ok: true, comment_id: state.comments.at(-1)?.id });
        return;
      }
      await jsonResponse(route, { ok: true });
      return;
    }

    if (url.pathname === "/auth/v1/user") {
      await jsonResponse(route, user);
      return;
    }

    if (url.pathname.startsWith("/rest/v1/rpc/")) {
      const rpcName = url.pathname.split("/").at(-1);
      if (rpcName === "get_my_privacy_status") {
        if (options.delayPrivacyCheckMs) {
          await new Promise((resolve) => setTimeout(resolve, options.delayPrivacyCheckMs));
        }
        await jsonResponse(route, {
          ghost_mode: state.ghostMode,
          is_panicked: state.isPanicked,
          has_panic_pin: state.hasPanicPin,
        });
      } else if (rpcName === "is_admin") {
        await jsonResponse(route, role === "admin");
      } else if (rpcName === "admin_ai_usage_daily") {
        await jsonResponse(route, options.includeAIUsage ? [{
          usage_date: "2026-12-01",
          provider: "groq",
          tokens_in: 1000,
          tokens_out: 500,
          message_count: 4,
          estimated_cost_usd: 0.000985,
        }] : []);
      } else if (rpcName === "admin_ai_usage_top_users") {
        await jsonResponse(route, options.includeAIUsage ? [{
          user_id: adminUserId,
          display_name: "E2E Admin",
          username: "e2e-admin",
          message_count: 4,
          tokens_in: 1000,
          tokens_out: 500,
        }] : []);
      } else if (rpcName === "get_social_feed") {
        if (options.delayFeedMs) {
          await new Promise((resolve) => setTimeout(resolve, options.delayFeedMs));
        }
        await jsonResponse(
          route,
          options.failFeedLoad
            ? { code: "XX000", message: "simulated feed RPC failure" }
            : options.includePostWithRepeatedTitle
              ? [fixturePost("A single line typed once.", "A single line typed once.\nThe rest of the post remains visible.")]
              : options.includeInteractionPost ? [fixturePost()] : [],
          options.failFeedLoad ? 500 : 200,
        );
      } else if (rpcName === "get_social_post_interactions") {
        await jsonResponse(
          route,
          options.includeInteractionPost || options.includeExplorePost ? interactionsFor(state) : [],
        );
      } else if (rpcName === "get_visible_social_profile_handles") {
        await jsonResponse(
          route,
          options.failProfileHandles
            ? { code: "PGRST202", message: "function not found in schema cache" }
            : options.includeInteractionPost
              ? [{ user_id: postAuthorId, handle: "e2e-author" }]
              : [],
          options.failProfileHandles ? 404 : 200,
        );
      } else if (rpcName === "list_social_connections") {
        await jsonResponse(route, options.includeFollowRequest ? [{
          connection_id: "00000000-0000-4000-8000-000000000501",
          person_id: postAuthorId,
          direction: "incoming",
          status: "pending",
          display_name: "Mira Chen",
          handle: "mira",
          avatar_url: null,
        }] : []);
      } else if (rpcName === "unread_direct_message_count") {
        await jsonResponse(route, 0);
      } else if (rpcName === "list_direct_conversations") {
        await jsonResponse(route, options.includeMessageConversations ? [
          {
            conversation_id: "00000000-0000-4000-8000-000000000201",
            other_user_id: postAuthorId,
            display_name: "Mira Chen",
            handle: "mira",
            last_message: "Hey there",
            last_message_at: publishedAt,
            unread_count: 2,
          },
          {
            conversation_id: "00000000-0000-4000-8000-000000000202",
            other_user_id: "00000000-0000-4000-8000-000000000004",
            display_name: "Tomas Rivera",
            handle: "tomas",
            last_message: "Project update",
            last_message_at: publishedAt,
            unread_count: 0,
          },
        ] : []);
      } else if (rpcName === "get_trending_hashtags") {
        await jsonResponse(route, [{ tag: "e2e", usage_count: 1 }]);
      } else if (rpcName === "get_new_voices") {
        await jsonResponse(route, [{
          user_id: postAuthorId,
          display_name: "E2E Explore Voice",
          username: "explore-voice",
          avatar_url: null,
          bio: "A voice used by the Explore loading test.",
          created_at: publishedAt,
          engagement_count: 1,
          post_count: 1,
        }]);
      } else if (rpcName === "get_connection_degrees") {
        if (options.delayConnectionDegreesMs) {
          await new Promise((resolve) => setTimeout(resolve, options.delayConnectionDegreesMs));
        }
        await jsonResponse(route, [{
          target_id: postAuthorId,
          connection_degree: 1,
        }]);
      } else if (rpcName === "list_social_managed_pages") {
        if (options.delayManagedPagesMs) {
          await new Promise((resolve) => setTimeout(resolve, options.delayManagedPagesMs));
        }
        await jsonResponse(route, []);
      } else {
        await jsonResponse(route, []);
      }
      return;
    }

    if (request.method() === "HEAD") {
      await route.fulfill({
        status: 200,
        headers: {
          "access-control-allow-origin": "*",
          "content-range": "*/0",
        },
      });
      return;
    }

    if (request.method() === "GET" && url.pathname === "/rest/v1/profiles") {
      if (options.delayProfileMs) {
        await new Promise((resolve) => setTimeout(resolve, options.delayProfileMs));
      }
      await jsonResponse(
        route,
        {
          id: user.id,
          full_name: user.user_metadata.full_name,
          username: state.username,
          referral_code: "TEJOC123",
          avatar_url: state.avatarUrl,
          bio: "",
          is_private: false,
          ai_mate_gender: "unspecified",
          xp: 150,
          xp_points: 150,
          level: 2,
        },
        200,
        { "content-type": "application/vnd.pgrst.object+json" },
      );
      return;
    }

    if (
      request.method() === "GET"
      && url.pathname === "/rest/v1/user_badges"
      && options.failProfileBadges
    ) {
      await jsonResponse(route, { code: "42501", message: "simulated badge permission error" }, 403);
      return;
    }

    if (request.method() === "GET" && options.includeProfessionalEntries) {
      if (url.pathname === "/rest/v1/experiences") {
        await jsonResponse(route, [{
          id: "00000000-0000-4000-8000-000000000401",
          title: "Product Designer",
          company: "Example Studio",
          location: "Remote",
          start_date: "2024-01-15",
          end_date: null,
          description: "Designing accessible product experiences.",
          order_index: 0,
          created_at: publishedAt,
        }]);
        return;
      }
      if (url.pathname === "/rest/v1/educations") {
        await jsonResponse(route, [{
          id: "00000000-0000-4000-8000-000000000402",
          school: "Example University",
          degree: "BSc",
          field: "Design",
          start_year: 2020,
          end_year: null,
          description: "Studied product and interaction design.",
          created_at: publishedAt,
        }]);
        return;
      }
      if (url.pathname === "/rest/v1/skills") {
        await jsonResponse(route, [{
          id: "00000000-0000-4000-8000-000000000403",
          name: "Product design",
          endorsement_count: 0,
          created_at: publishedAt,
        }]);
        return;
      }
    }

    if (request.method() === "GET" && url.pathname === "/rest/v1/posts" && options.includeExplorePost) {
      await jsonResponse(route, [{
        id: postId,
        author_id: user.id,
        page_id: null,
        author_name: user.user_metadata.full_name,
        category: "Community",
        title: "A clean Explore card",
        excerpt: "Text-only posts use a white background with readable body copy.",
        image_path: null,
        image_moderation_status: "ok",
        created_at: publishedAt,
      }]);
      return;
    }

    if (request.method() === "GET" && url.pathname === "/rest/v1/direct_messages" && options.includeMessageConversations) {
      const selectedConversation = url.searchParams.get("conversation_id")?.replace(/^eq\./, "");
      const fixtureMessages = [
        {
          id: "00000000-0000-4000-8000-000000000301",
          conversation_id: selectedConversation,
          sender_id: postAuthorId,
          body: "Hey, nice to meet you.",
          created_at: publishedAt,
          read_at: null,
          moderator_removed: false,
          media_path: null,
          media_type: null,
          is_vanish_mode: false,
          vanish_viewed_at: null,
        },
        {
          id: "00000000-0000-4000-8000-000000000302",
          conversation_id: selectedConversation,
          sender_id: user.id,
          body: "Likewise!",
          created_at: "2026-01-01T12:01:00.000Z",
          read_at: null,
          moderator_removed: false,
          media_path: null,
          media_type: null,
          is_vanish_mode: false,
          vanish_viewed_at: null,
        },
      ];
      if (options.includeVanishMessage && selectedConversation === "00000000-0000-4000-8000-000000000201") {
        fixtureMessages.push({
          id: "00000000-0000-4000-8000-000000000303",
          conversation_id: selectedConversation,
          sender_id: postAuthorId,
          body: "A photo that disappears.",
          created_at: "2026-01-01T12:02:00.000Z",
          read_at: null,
          moderator_removed: false,
          media_path: `${postAuthorId}/dm/00000000-0000-4000-8000-000000000201/photo.webp`,
          media_type: "image/webp",
          is_vanish_mode: true,
          vanish_viewed_at: null,
        });
      }
      if (options.includeVanishVoiceNote && selectedConversation === "00000000-0000-4000-8000-000000000201") {
        fixtureMessages.push({
          id: "00000000-0000-4000-8000-000000000304",
          conversation_id: selectedConversation,
          sender_id: postAuthorId,
          body: "Voice note",
          created_at: "2026-01-01T12:03:00.000Z",
          read_at: null,
          moderator_removed: false,
          media_path: `${postAuthorId}/dm/00000000-0000-4000-8000-000000000201/voice-note.webm`,
          media_type: "audio/webm",
          is_vanish_mode: true,
          vanish_viewed_at: null,
        });
      }
      if (selectedConversation === "00000000-0000-4000-8000-000000000201") {
        fixtureMessages.push(...state.sentMessages.filter(
          (message) => message.conversation_id === selectedConversation,
        ));
        await jsonResponse(route, fixtureMessages);
      } else {
        await jsonResponse(route, []);
      }
      return;
    }

    await jsonResponse(route, []);
  };
  await page.route("**/functions/v1/**", mockBackendRoute);
  await page.route("**/auth/v1/**", mockBackendRoute);
  await page.route("**/rest/v1/**", mockBackendRoute);
  await page.route("**/storage/v1/object/avatars/**", mockBackendRoute);
  await page.route("**/storage/v1/object/post-images/**", mockBackendRoute);

  return state;
}

export async function loginAs(page: Page, role: TestRole = "user") {
  page.setDefaultNavigationTimeout(60_000);
  await page.goto("/login", { waitUntil: "domcontentloaded", timeout: 60_000 });
  await page.waitForSelector("#login-submit", { state: "visible", timeout: 30_000 });
  await page.getByLabel("Email or username").fill(role === "admin" ? TEST_ADMIN_EMAIL : TEST_USER_EMAIL);
  await page.getByLabel("Password", { exact: true }).fill(TEST_PASSWORD);
  await page.locator("#login-submit").click();
  await page.waitForURL("**/social", { waitUntil: "commit", timeout: 60_000 });
  await page.waitForSelector("#feed-heading", { state: "visible", timeout: 30_000 });
}
