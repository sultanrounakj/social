import { Webhook } from "npm:standardwebhooks@1.0.0";
import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, webhook-id, webhook-timestamp, webhook-signature",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const jsonResponse = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

interface PasswordAttempt {
  user_id: string;
  valid: boolean;
}

const isPasswordAttempt = (value: unknown): value is PasswordAttempt => {
  if (typeof value !== "object" || value === null) return false;
  const attempt = value as Record<string, unknown>;
  return typeof attempt.user_id === "string"
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(attempt.user_id)
    && typeof attempt.valid === "boolean";
};

const webhookIdAsUuid = async (webhookId: string) => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(webhookId));
  const bytes = new Uint8Array(digest).slice(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (request.method !== "POST") {
    return jsonResponse(405, { message: "Method not allowed." });
  }

  const hookSecret = Deno.env.get("PASSWORD_VERIFICATION_HOOK_SECRET");
  if (!hookSecret) {
    console.error("Password verification hook signing secret is missing.");
    return jsonResponse(503, { message: "The Auth Hook is not configured." });
  }

  const payload = await request.text();
  let event: unknown;
  try {
    const secret = hookSecret.replace(/^v1,whsec_/, "");
    event = new Webhook(secret).verify(payload, Object.fromEntries(request.headers));
  } catch {
    return jsonResponse(401, { message: "Invalid Auth Hook signature." });
  }
  if (!isPasswordAttempt(event)) {
    return jsonResponse(400, { message: "Invalid password verification event." });
  }

  if (event.valid) {
    return jsonResponse(200, { decision: "continue" });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const resendApiKey = Deno.env.get("RESEND_API_KEY");
  const fromAddress = Deno.env.get("SECURITY_ALERT_FROM");
  if (!supabaseUrl || !serviceRoleKey || !resendApiKey || !fromAddress) {
    console.error("Password verification alert is missing required Supabase or Resend configuration.");
    return jsonResponse(200, { decision: "continue" });
  }

  const webhookId = request.headers.get("webhook-id");
  if (!webhookId) {
    return jsonResponse(400, { message: "The Auth Hook event identifier is missing." });
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: alert, error: recordError } = await adminClient.rpc("record_password_verification_attempt", {
    p_user_id: event.user_id,
    p_attempt_id: await webhookIdAsUuid(webhookId),
  });
  if (recordError) {
    console.error("Password verification attempt could not be recorded:", recordError.message);
    return jsonResponse(503, { message: "Could not record this security event." });
  }

  if (
    typeof alert !== "object"
    || alert === null
    || !("notify" in alert)
    || alert.notify !== true
    || !("alert_id" in alert)
    || typeof alert.alert_id !== "string"
    || !("email" in alert)
    || typeof alert.email !== "string"
  ) {
    return jsonResponse(200, { decision: "continue" });
  }

  let response: Response;
  try {
    response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${resendApiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": `password-verification-alert-${alert.alert_id}`,
      },
      body: JSON.stringify({
        from: fromAddress,
        to: [alert.email],
        subject: "Security alert: repeated sign-in attempts",
        text: "We detected several unsuccessful password sign-in attempts on your Tejoc account in the last 24 hours. If this wasn't you, reset your password and review your account security at https://tejoc.com/settings/security.",
        html: '<p>We detected several unsuccessful password sign-in attempts on your Tejoc account in the last 24 hours.</p><p>If this wasn’t you, <a href="https://tejoc.com/forgot-password">reset your password</a> and review your <a href="https://tejoc.com/settings/security">account security</a>.</p>',
      }),
    });
  } catch (error) {
    console.error(
      "Password verification alert email could not reach Resend:",
      error instanceof Error ? error.message : "Unexpected network error",
    );
    return jsonResponse(503, { message: "Could not send the security notification." });
  }

  if (!response.ok) {
    console.error("Password verification alert email provider returned HTTP", response.status);
    return jsonResponse(503, { message: "Could not send the security notification." });
  }

  const { error: markError } = await adminClient.rpc("mark_password_verification_alert_sent", {
    p_alert_id: alert.alert_id,
  });
  if (markError) {
    console.error("Password verification alert could not be marked as sent:", markError.message);
    return jsonResponse(503, { message: "The security notification status could not be saved." });
  }

  return jsonResponse(200, { decision: "continue" });
});
