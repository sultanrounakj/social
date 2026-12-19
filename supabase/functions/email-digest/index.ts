import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const siteUrl = new URL(Deno.env.get("PUBLIC_SITE_URL")?.trim() || "https://tejoc.com").origin;
const batchSize = 100;
const pageSize = 500;

const jsonResponse = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const preferenceFor = (type: string): string | null => {
  if (type === "follow" || type === "follow_request" || type === "follow_accepted") return "follow_email";
  if (type === "message") return "dm_email";
  if (type === "mention") return "mention_email";
  if (type === "comment" || type === "like") return "comments_email";
  return null;
};

const destinationFor = (type: string, actorId: string | null, postId: string | null) => {
  if (type === "follow_request") return "/profile#follow-requests";
  if (type === "message") return "/messages";
  if (type === "like" || type === "comment" || type === "mention") {
    return postId ? `/social#post-${encodeURIComponent(postId)}` : "/social";
  }
  return actorId ? `/member?user=${encodeURIComponent(actorId)}` : "/notifications";
};

const messageFor = (type: string, actor: string, postTitle: string | null) => {
  const post = postTitle ? ` “${postTitle}”` : " your post";
  switch (type) {
    case "follow_request": return `${actor} requested to follow you.`;
    case "follow": return `${actor} started following you.`;
    case "follow_accepted": return `${actor} accepted your follow request.`;
    case "message": return `${actor} sent you a message.`;
    case "mention": return `${actor} mentioned you in a post.`;
    case "comment": return `${actor} replied to${post}.`;
    case "like": return `${actor} liked${post}.`;
    default: return "You have a new notification.";
  }
};

const escapeHtml = (value: string) => value
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;")
  .replaceAll("'", "&#39;");

type DigestNotification = {
  id: string;
  recipient_id: string;
  actor_id: string | null;
  type: string;
  post_id: string | null;
  post_title: string | null;
  actor_name: string;
};

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (request.method !== "POST") {
    return jsonResponse(405, { message: "Method not allowed." });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const resendApiKey = Deno.env.get("RESEND_API_KEY");
  const fromAddress = Deno.env.get("NOTIFICATION_FROM_EMAIL") ?? Deno.env.get("SECURITY_ALERT_FROM");
  if (!supabaseUrl || !serviceRoleKey || !resendApiKey || !fromAddress) {
    console.error("Email digests are missing Supabase or Resend configuration.");
    return jsonResponse(503, { message: "Email digests are not configured." });
  }
  if (request.headers.get("Authorization") !== `Bearer ${serviceRoleKey}`) {
    return jsonResponse(401, { message: "Service authorization is required." });
  }

  const serviceClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: preferences, error: preferenceError } = await serviceClient
    .from("notification_preferences")
    .select("user_id,digest_frequency,follow_email,dm_email,mention_email,comments_email");
  if (preferenceError) {
    console.error("Could not load notification preferences for email digests:", preferenceError);
    return jsonResponse(500, { message: "Email digest preferences could not be loaded." });
  }

  const isWeeklyRun = new Date().getUTCDay() === 1;
  const recipients = (preferences ?? []).filter((preference) =>
    (preference.digest_frequency !== "weekly" || isWeeklyRun)
    && (
      preference.follow_email === true
      || preference.dm_email === true
      || preference.mention_email === true
      || preference.comments_email === true
    )
  );
  if (!recipients.length) return jsonResponse(200, { ok: true, delivered: 0, failed: 0 });

  let delivered = 0;
  let failed = 0;
  for (let recipientStart = 0; recipientStart < recipients.length; recipientStart += batchSize) {
    const preferenceBatch = recipients.slice(recipientStart, recipientStart + batchSize);
    const recipientIds = preferenceBatch.map((preference) => preference.user_id);
    const preferenceByUser = new Map(preferenceBatch.map((preference) => [preference.user_id, preference]));
    const [{ data: profiles, error: profileError }, { data: blocksFromUsers, error: blockFromError }, { data: blocksToUsers, error: blockToError }, { data: mutes, error: muteError }] =
      await Promise.all([
        serviceClient.from("profiles").select("id,full_name").in("id", recipientIds),
        serviceClient.from("user_blocks").select("blocker_id,blocked_id").in("blocker_id", recipientIds),
        serviceClient.from("user_blocks").select("blocker_id,blocked_id").in("blocked_id", recipientIds),
        serviceClient.from("user_mutes").select("muter_id,muted_id").in("muter_id", recipientIds),
      ]);
    if (profileError || blockFromError || blockToError || muteError) {
      console.error("Could not load email digest recipients or privacy settings:", profileError ?? blockFromError ?? blockToError ?? muteError);
      failed += preferenceBatch.length;
      continue;
    }

    const profileById = new Map((profiles ?? []).map((profile) => [profile.id, profile]));
    const blockedPairs = new Set([
      ...(blocksFromUsers ?? []).map((row) => `${row.blocker_id}:${row.blocked_id}`),
      ...(blocksToUsers ?? []).map((row) => `${row.blocker_id}:${row.blocked_id}`),
    ]);
    const mutedPairs = new Set((mutes ?? []).map((row) => `${row.muter_id}:${row.muted_id}`));
    const pendingByUser = new Map<string, DigestNotification[]>();

    for (let start = 0; ; start += pageSize) {
      const { data: notifications, error: notificationError } = await serviceClient
        .from("notifications")
        .select("id,recipient_id,actor_id,type,post_id,posts(title)")
        .in("recipient_id", recipientIds)
        .is("read_at", null)
        .is("email_digest_sent_at", null)
        .order("created_at", { ascending: true })
        .range(start, start + pageSize - 1);
      if (notificationError) {
        console.error("Could not load unread notifications for email digest:", notificationError);
        failed += preferenceBatch.length;
        pendingByUser.clear();
        break;
      }
      const page = notifications ?? [];
      for (const notification of page) {
        const preference = preferenceByUser.get(notification.recipient_id);
        const channel = preferenceFor(notification.type);
        if (!preference || !channel || preference[channel] !== true) continue;
        if (notification.actor_id && (
          blockedPairs.has(`${notification.recipient_id}:${notification.actor_id}`)
          || blockedPairs.has(`${notification.actor_id}:${notification.recipient_id}`)
          || mutedPairs.has(`${notification.recipient_id}:${notification.actor_id}`)
        )) continue;

        const post = Array.isArray(notification.posts) ? notification.posts[0] : notification.posts;
        const actorName = notification.actor_id
          ? profileById.get(notification.actor_id)?.full_name?.trim() || "A community member"
          : "Tejoc";
        const entries = pendingByUser.get(notification.recipient_id) ?? [];
        if (entries.length < 50) {
          entries.push({
            id: notification.id,
            recipient_id: notification.recipient_id,
            actor_id: notification.actor_id,
            type: notification.type,
            post_id: notification.post_id,
            post_title: isRecord(post) && typeof post.title === "string" ? post.title : null,
            actor_name: actorName,
          });
          pendingByUser.set(notification.recipient_id, entries);
        }
      }
      if (page.length < pageSize) break;
    }
    if (!pendingByUser.size) continue;

    for (const [userId, entries] of pendingByUser) {
      const { data: authData, error: authError } = await serviceClient.auth.admin.getUserById(userId);
      if (authError) {
        console.error("Could not verify the email digest recipient:", authError);
        failed += 1;
        continue;
      }
      const email = authData.user?.email;
      if (!email || !authData.user?.email_confirmed_at) {
        console.warn("Skipping email digest for an account without a verified email:", userId);
        continue;
      }

      const lines = entries.map((entry) => {
        const href = new URL(destinationFor(entry.type, entry.actor_id, entry.post_id), siteUrl).toString();
        const text = messageFor(entry.type, entry.actor_name, entry.post_title);
        return { href, text };
      });
      const textBody = [
        "Your Tejoc notification digest:",
        "",
        ...lines.map((line) => `- ${line.text} ${line.href}`),
        "",
        `Manage your preferences: ${new URL("/settings/notifications", siteUrl).toString()}`,
      ].join("\n");
      const htmlBody = [
        "<h1>Your Tejoc notification digest</h1>",
        "<ul>",
        ...lines.map((line) => `<li><a href="${escapeHtml(line.href)}">${escapeHtml(line.text)}</a></li>`),
        "</ul>",
        `<p><a href="${escapeHtml(new URL("/settings/notifications", siteUrl).toString())}">Manage notification preferences</a></p>`,
      ].join("");

      let response: Response;
      try {
        response = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${resendApiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            from: fromAddress,
            to: [email],
            subject: "Your Tejoc notification digest",
            text: textBody,
            html: htmlBody,
          }),
        });
      } catch (error) {
        console.error("Resend could not be reached for an email digest:", error instanceof Error ? error.message : "Unexpected network error");
        failed += 1;
        continue;
      }
      if (!response.ok) {
        console.error("Resend rejected an email digest with HTTP", response.status);
        failed += 1;
        continue;
      }

      const notificationIds = entries.map((entry) => entry.id);
      for (let start = 0; start < notificationIds.length; start += 100) {
        const { error: markError } = await serviceClient
          .from("notifications")
          .update({ email_digest_sent_at: new Date().toISOString() })
          .in("id", notificationIds.slice(start, start + 100))
          .is("email_digest_sent_at", null);
        if (markError) {
          console.error("Email was sent, but its notifications could not be marked as delivered:", markError);
          failed += 1;
          break;
        }
      }
      delivered += 1;
    }
  }

  return jsonResponse(failed ? 502 : 200, { ok: failed === 0, delivered, failed });
});
