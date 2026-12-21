interface FcmServiceAccount {
  client_email: string;
  private_key: string;
  project_id: string;
  token_uri?: string;
}

export class FcmDeliveryError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly providerCode: string | null,
  ) {
    super(message);
    this.name = "FcmDeliveryError";
  }
}

const encoder = new TextEncoder();
let cachedAccessToken: { value: string; expiresAt: number } | null = null;

const base64Url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

const decodeBase64 = (value: string): Uint8Array => {
  const normalized = value.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "="));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parseServiceAccount = (raw: string): FcmServiceAccount => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("FCM_SERVICE_ACCOUNT_JSON must contain valid JSON.");
  }
  if (
    !isRecord(parsed)
    || typeof parsed.client_email !== "string"
    || typeof parsed.private_key !== "string"
    || typeof parsed.project_id !== "string"
    || (parsed.token_uri !== undefined && typeof parsed.token_uri !== "string")
  ) {
    throw new Error("FCM service account JSON is missing required fields.");
  }
  return {
    client_email: parsed.client_email,
    private_key: parsed.private_key,
    project_id: parsed.project_id,
    ...(typeof parsed.token_uri === "string" ? { token_uri: parsed.token_uri } : {}),
  };
};

export const getFcmServiceAccount = (): FcmServiceAccount | null => {
  const raw = Deno.env.get("FCM_SERVICE_ACCOUNT_JSON")?.trim();
  if (!raw) return null;
  return parseServiceAccount(raw);
};

export const getFcmAccessToken = async (
  serviceAccount: FcmServiceAccount,
): Promise<string> => {
  if (cachedAccessToken && cachedAccessToken.expiresAt > Date.now() + 60_000) {
    return cachedAccessToken.value;
  }

  const issuedAt = Math.floor(Date.now() / 1000);
  const header = base64Url(encoder.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const claims = base64Url(encoder.encode(JSON.stringify({
    iss: serviceAccount.client_email,
    scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: serviceAccount.token_uri ?? "https://oauth2.googleapis.com/token",
    iat: issuedAt,
    exp: issuedAt + 3600,
  })));
  const unsignedAssertion = `${header}.${claims}`;
  const privateKeyPem = serviceAccount.private_key
    .replaceAll("\\n", "\n")
    .replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "");
  const signingKey = await crypto.subtle.importKey(
    "pkcs8",
    decodeBase64(privateKeyPem),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = new Uint8Array(await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    signingKey,
    encoder.encode(unsignedAssertion),
  ));
  const assertion = `${unsignedAssertion}.${base64Url(signature)}`;
  const tokenUrl = serviceAccount.token_uri ?? "https://oauth2.googleapis.com/token";
  if (new URL(tokenUrl).origin !== "https://oauth2.googleapis.com") {
    throw new Error("The FCM service account token URL is not allowed.");
  }
  const response = await fetch(tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });
  if (!response.ok) {
    throw new Error(`Google OAuth token request failed with status ${response.status}.`);
  }
  const tokenResponse: unknown = await response.json();
  if (
    !isRecord(tokenResponse)
    || typeof tokenResponse.access_token !== "string"
    || typeof tokenResponse.expires_in !== "number"
  ) {
    throw new Error("Google OAuth returned an invalid access token response.");
  }
  cachedAccessToken = {
    value: tokenResponse.access_token,
    expiresAt: Date.now() + tokenResponse.expires_in * 1000,
  };
  return tokenResponse.access_token;
};

export const sendFcmMessage = async (
  serviceAccount: FcmServiceAccount,
  accessToken: string,
  token: string,
  title: string,
  body: string,
  url: string,
): Promise<void> => {
  const response = await fetch(
    `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(serviceAccount.project_id)}/messages:send`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        message: {
          token,
          notification: { title, body },
          data: { url },
          android: {
            priority: "HIGH",
            notification: {
              channel_id: "tejoc_default",
              icon: "ic_notification",
              color: "#FFFFFF",
            },
          },
        },
      }),
    },
  );
  if (!response.ok) {
    let providerCode: string | null = null;
    try {
      const payload: unknown = await response.json();
      if (isRecord(payload) && isRecord(payload.error)) {
        if (typeof payload.error.status === "string") providerCode = payload.error.status;
        if (Array.isArray(payload.error.details)) {
          const detail = payload.error.details.find(
            (item) => isRecord(item) && typeof item.errorCode === "string",
          );
          if (isRecord(detail) && typeof detail.errorCode === "string") {
            providerCode = detail.errorCode;
          }
        }
      }
    } catch {
      providerCode = null;
    }
    throw new FcmDeliveryError(
      `Firebase Cloud Messaging request failed with status ${response.status}.`,
      response.status,
      providerCode,
    );
  }
};
