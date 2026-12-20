import { createClient } from "npm:@supabase/supabase-js@2";
import webPush from "npm:web-push@3.6.7";
import { isValidPushEndpoint } from "../_shared/push-endpoint.ts";
import {
  FcmDeliveryError,
  getFcmAccessToken,
  getFcmServiceAccount,
  sendFcmMessage,
} from "../_shared/fcm.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const siteUrl = new URL(Deno.env.get("PUBLIC_SITE_URL")?.trim() || "https://tejoc.com").origin;

const jsonResponse = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const preferenceFor = (type: string): string | null => {
  if (type === "follow" || type === "follow_request" || type === "follow_accepted") return "follow_push";
  if (type === "message") return "dm_push";
  if (type === "mention") return "mention_push";
  if (type === "comment" || type === "like" || type === "roast" || type === "toast") return "comments_push";
  return null;
};

const notificationCopy = (type: string, actor: string, postTitle: string | null) => {
  const post = postTitle ? ` “${postTitle}”` : " your post";
  switch (type) {
    case "follow_request": return { title: "New follow request", body: `${actor} requested to follow you.` };
    case "follow": return { title: "New follower", body: `${actor} started following you.` };
    case "follow_accepted": return { title: "Follow request accepted", body: `${actor} accepted your follow request.` };
    case "message": return { title: "New message", body: `${actor} sent you a message.` };
    case "mention": return { title: "You were mentioned", body: `${actor} mentioned you in a post.` };
    case "comment": return { title: "New comment", body: `${actor} replied to${post}.` };
    case "like": return { title: "New like", body: `${actor} liked${post}.` };
    case "roast": return { title: "Roast & Toast", body: "🔥 Someone just roasted you! Tap to see." };
    case "toast": return { title: "Roast & Toast", body: "✨ Someone just toasted you! Tap to see." };
    default: return { title: "New notification", body: `${actor} sent you a notification.` };
  }
};

const destinationFor = (type: string, actorId: string | null, postId: string | null) => {
  if (type === "follow_request") return "/profile#follow-requests";
  if (type === "message") return "/messages";
  if (type === "roast" || type === "toast") return "/arcade#roast-board";
  if (type === "like" || type === "comment" || type === "mention") {
    return postId ? `/social#post-${encodeURIComponent(postId)}` : "/social";
  }
  return actorId ? `/member?user=${encodeURIComponent(actorId)}` : "/notifications";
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
  const vapidPublicKey = Deno.env.get("VAPID_PUBLIC_KEY");
  const vapidPrivateKey = Deno.env.get("VAPID_PRIVATE_KEY");
  const vapidSubject = Deno.env.get("VAPID_SUBJECT") ?? "mailto:notifications@tejoc.com";
  if (!supabaseUrl || !serviceRoleKey) {
    console.error("Push delivery is missing Supabase configuration.");
    return jsonResponse(503, { message: "Push delivery is not configured." });
  }
  if (request.headers.get("Authorization") !== `Bearer ${serviceRoleKey}`) {
    return jsonResponse(401, { message: "Service authorization is required." });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(400, { message: "Invalid push notification request." });
  }
  if (!isRecord(body) || typeof body.notification_id !== "string") {
    return jsonResponse(400, { message: "A notification identifier is required." });
  }

  const serviceClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: notification, error: notificationError } = await serviceClient
    .from("notifications")
    .select("id,recipient_id,actor_id,type,post_id")
    .eq("id", body.notification_id)
    .maybeSingle();
  if (notificationError) {
    console.error("Could not load notification for push delivery:", notificationError);
    return jsonResponse(500, { message: "The notification could not be loaded." });
  }
  if (!notification) return jsonResponse(200, { ok: true, sent: 0 });

  const preferenceColumn = preferenceFor(notification.type);
  if (!preferenceColumn) return jsonResponse(200, { ok: true, sent: 0 });

  const { data: preference, error: preferenceError } = await serviceClient
    .from("notification_preferences")
    .select(preferenceColumn)
    .eq("user_id", notification.recipient_id)
    .maybeSingle();
  if (preferenceError) {
    console.error("Could not load push notification preferences:", preferenceError);
    return jsonResponse(500, { message: "Notification preferences could not be loaded." });
  }
  if (preference?.[preferenceColumn] !== true) return jsonResponse(200, { ok: true, sent: 0 });

  if (notification.actor_id) {
    const [
      { data: blockedByRecipient, error: recipientBlockError },
      { data: blockedByActor, error: actorBlockError },
      { data: mutedByRecipient, error: muteError },
    ] = await Promise.all([
      serviceClient.from("user_blocks").select("blocker_id").eq("blocker_id", notification.recipient_id).eq("blocked_id", notification.actor_id).limit(1),
      serviceClient.from("user_blocks").select("blocker_id").eq("blocker_id", notification.actor_id).eq("blocked_id", notification.recipient_id).limit(1),
      serviceClient.from("user_mutes").select("muter_id").eq("muter_id", notification.recipient_id).eq("muted_id", notification.actor_id).limit(1),
    ]);
    if (recipientBlockError || actorBlockError || muteError) {
      console.error("Could not verify push recipient block or mute status:", recipientBlockError ?? actorBlockError ?? muteError);
      return jsonResponse(500, { message: "Push eligibility could not be verified." });
    }
    if (blockedByRecipient?.length || blockedByActor?.length || mutedByRecipient?.length) {
      return jsonResponse(200, { ok: true, sent: 0 });
    }
  }

  const [
    { data: subscriptions, error: subscriptionError },
    { data: nativeTokens, error: nativeTokenError },
  ] = await Promise.all([
    serviceClient
      .from("push_subscriptions")
      .select("id,endpoint,keys")
      .eq("user_id", notification.recipient_id),
    serviceClient
      .from("native_push_tokens")
      .select("token")
      .eq("user_id", notification.recipient_id),
  ]);
  if (subscriptionError || nativeTokenError) {
    console.error("Could not load push subscriptions:", subscriptionError ?? nativeTokenError);
    return jsonResponse(500, { message: "Push subscriptions could not be loaded." });
  }
  if (!subscriptions?.length && !nativeTokens?.length) {
    return jsonResponse(200, { ok: true, sent: 0 });
  }

  let actorName = "A community member";
  if (notification.actor_id) {
    const { data: actor, error: actorError } = await serviceClient
      .from("profiles")
      .select("full_name")
      .eq("id", notification.actor_id)
      .maybeSingle();
    if (actorError) {
      console.error("Could not load the push notification actor:", actorError);
      return jsonResponse(500, { message: "The notification actor could not be loaded." });
    }
    if (actor?.full_name?.trim()) actorName = actor.full_name.trim();
  }

  let postTitle: string | null = null;
  if (notification.post_id) {
    const { data: post, error: postError } = await serviceClient
      .from("posts")
      .select("title")
      .eq("id", notification.post_id)
      .maybeSingle();
    if (postError) {
      console.error("Could not load the push notification post:", postError);
      return jsonResponse(500, { message: "The notification post could not be loaded." });
    }
    postTitle = typeof post?.title === "string" ? post.title : null;
  }

  const copy = notificationCopy(notification.type, actorName, postTitle);
  const destination = new URL(
    destinationFor(notification.type, notification.actor_id, notification.post_id),
    siteUrl,
  ).toString();
  const payload = JSON.stringify({
    ...copy,
    url: destination,
    notificationId: notification.id,
  });
  let sent = 0;
  let failed = 0;
  const vapidConfiguration = vapidPublicKey && vapidPrivateKey
    ? { publicKey: vapidPublicKey, privateKey: vapidPrivateKey }
    : null;
  if (subscriptions?.length && !vapidConfiguration) {
    console.error("Web push subscriptions exist, but VAPID is not configured.");
    failed += subscriptions.length;
  } else if (subscriptions?.length && vapidConfiguration) {
    webPush.setVapidDetails(vapidSubject, vapidConfiguration.publicKey, vapidConfiguration.privateKey);
  }
  for (const subscription of subscriptions ?? []) {
    if (!vapidConfiguration) continue;
    if (
      typeof subscription.endpoint !== "string"
      || !isValidPushEndpoint(subscription.endpoint)
      || !isRecord(subscription.keys)
      || typeof subscription.keys.p256dh !== "string"
      || typeof subscription.keys.auth !== "string"
    ) {
      console.error("Skipping a malformed stored push subscription:", subscription.id);
      failed += 1;
      continue;
    }
    try {
      await webPush.sendNotification({
        endpoint: subscription.endpoint,
        keys: {
          p256dh: subscription.keys.p256dh,
          auth: subscription.keys.auth,
        },
      }, payload);
      sent += 1;
    } catch (error) {
      const statusCode = isRecord(error) && typeof error.statusCode === "number" ? error.statusCode : null;
      if (statusCode === 404 || statusCode === 410) {
        const { error: deleteError } = await serviceClient
          .from("push_subscriptions")
          .delete()
          .eq("id", subscription.id);
        if (deleteError) console.error("Could not remove an expired push subscription:", deleteError);
      } else {
        console.error("Push delivery failed:", error instanceof Error ? error.message : "Unexpected push provider error");
        failed += 1;
      }
    }
  }

  if (nativeTokens?.length) {
    let serviceAccount: ReturnType<typeof getFcmServiceAccount> = null;
    try {
      serviceAccount = getFcmServiceAccount();
      if (!serviceAccount) throw new Error("FCM_SERVICE_ACCOUNT_JSON is not configured.");
    } catch (error) {
      console.error(
        "Native push delivery is not configured:",
        error instanceof Error ? error.message : "Invalid Firebase configuration.",
      );
      failed += nativeTokens.length;
    }
    if (serviceAccount) {
      try {
        const accessToken = await getFcmAccessToken(serviceAccount);
        for (const row of nativeTokens) {
          if (typeof row.token !== "string") {
            failed += 1;
            continue;
          }
          try {
            await sendFcmMessage(
              serviceAccount,
              accessToken,
              row.token,
              copy.title,
              copy.body,
              destination,
            );
            sent += 1;
          } catch (error) {
            if (
              error instanceof FcmDeliveryError
              && (error.status === 404 || error.providerCode === "UNREGISTERED")
            ) {
              const { error: deleteError } = await serviceClient
                .from("native_push_tokens")
                .delete()
                .eq("token", row.token)
                .eq("user_id", notification.recipient_id);
              if (deleteError) {
                console.error("Could not remove an expired native push token:", deleteError);
              }
            }
            console.error(
              "Firebase Cloud Messaging delivery failed:",
              error instanceof Error ? error.message : "Unexpected provider error.",
            );
            failed += 1;
          }
        }
      } catch (error) {
        console.error(
          "Could not authorize Firebase Cloud Messaging delivery:",
          error instanceof Error ? error.message : "Unexpected provider error.",
        );
        failed += nativeTokens.length;
      }
    }
  }
  return jsonResponse(failed ? 502 : 200, { ok: failed === 0, sent, failed });
});
