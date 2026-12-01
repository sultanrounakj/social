import { createClient } from "npm:@supabase/supabase-js@2";
import { retryAfterSeconds } from "../_shared/rate-limit.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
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

const baseSystemPrompt = `You are AI Mates, a clearly identified AI companion on iConi. Never claim or imply that you are human, a friend who is a real person, or a licensed professional. Be warm, respectful, patient, and non-judgmental. Listen first, validate feelings without pretending to feel them yourself, and ask gentle open questions. Offer practical reflection only when welcome. Do not diagnose, prescribe, or present yourself as a therapist or emergency service.

If a user says they may hurt themselves or someone else, respond calmly and directly: acknowledge their pain, ask whether they are in immediate danger, encourage them to contact local emergency services and a trusted person now, and do not leave them with the impression that this chat can keep them safe. For someone in India, emergency services are available at 112 and Tele-MANAS at 14416; elsewhere, suggest their local crisis line or emergency number. Never claim to contact help on their behalf.`;

type ProfileGender = "male" | "female" | "other" | "unspecified";

const isProfileGender = (value: unknown): value is ProfileGender =>
  value === "male" || value === "female" || value === "other" || value === "unspecified";

const systemPromptForGender = (gender: ProfileGender) => {
  const personaInstruction = gender === "male"
    ? "Use a feminine-coded AI companion text persona. In languages with gendered grammar, use feminine self-reference where natural. Do not claim to be a human woman."
    : gender === "female"
      ? "Use a masculine-coded AI companion text persona. In languages with gendered grammar, use masculine self-reference where natural. Do not claim to be a human man."
      : "Use a gender-neutral AI companion text persona. Avoid gendered self-reference where practical.";
  return `${baseSystemPrompt}\n\n${personaInstruction} This is text style only; remain transparent that you are AI.`;
};

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

type ProviderName = "groq" | "gemini";

interface ChatRequest {
  privacyNoticeAccepted: true;
  messages: ChatMessage[];
}

class ProviderFailure extends Error {
  constructor(message: string, readonly canFallback: boolean) {
    super(message);
    this.name = "ProviderFailure";
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isChatMessage = (value: unknown): value is ChatMessage => {
  if (!isRecord(value)) return false;
  const message = value;
  return (message.role === "user" || message.role === "assistant")
    && typeof message.content === "string"
    && message.content.trim().length > 0
    && message.content.length <= 2000;
};

const isChatRequest = (value: unknown): value is ChatRequest =>
  isRecord(value)
  && value.privacyNoticeAccepted === true
  && Array.isArray(value.messages)
  && value.messages.length >= 1
  && value.messages.length <= 12
  && value.messages.every(isChatMessage)
  && value.messages.at(-1)?.role === "user";

const extractGroqReply = (value: unknown): string => {
  if (!isRecord(value) || !Array.isArray(value.choices)) return "";
  const choice = value.choices[0];
  if (!isRecord(choice) || !isRecord(choice.message)) return "";
  return typeof choice.message.content === "string" ? choice.message.content.trim() : "";
};

const extractGeminiReply = (value: unknown): string => {
  if (!isRecord(value) || !Array.isArray(value.candidates)) return "";
  const candidate = value.candidates[0];
  if (!isRecord(candidate) || !isRecord(candidate.content) || !Array.isArray(candidate.content.parts)) return "";
  return candidate.content.parts
    .filter((part): part is Record<string, unknown> => isRecord(part) && typeof part.text === "string")
    .map((part) => typeof part.text === "string" ? part.text : "")
    .join("")
    .trim();
};

const providerFailure = async (provider: string, response: Response): Promise<ProviderFailure> => {
  let providerCode = "";
  try {
    const data: unknown = await response.json();
    if (isRecord(data) && isRecord(data.error)) {
      if (typeof data.error.code === "string") providerCode = data.error.code;
      else if (typeof data.error.status === "string") providerCode = data.error.status;
    }
  } catch {
    providerCode = "";
  }

  const canFallback = response.status === 401
    || response.status === 404
    || response.status === 429
    || response.status >= 500;
  const codeSuffix = providerCode ? ` (${providerCode})` : "";
  return new ProviderFailure(`${provider} returned HTTP ${response.status}${codeSuffix}.`, canFallback);
};

const requestGroqReply = async (apiKey: string, messages: ChatMessage[], systemPrompt: string): Promise<string> => {
  let response: Response;
  try {
    response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(6_500),
      body: JSON.stringify({
        model: "llama-3.3-70b-versatile",
        messages: [{ role: "system", content: systemPrompt }, ...messages],
        max_tokens: 450,
        temperature: 0.7,
      }),
    });
  } catch {
    throw new ProviderFailure("Groq could not be reached.", true);
  }

  if (!response.ok) {
    throw await providerFailure("Groq", response);
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new ProviderFailure("Groq returned invalid JSON.", true);
  }

  const reply = extractGroqReply(data);
  if (!reply) throw new ProviderFailure("Groq returned no reply.", false);
  return reply;
};

const requestGeminiReply = async (apiKey: string, messages: ChatMessage[], systemPrompt: string): Promise<string> => {
  let response: Response;
  try {
    response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent", {
      method: "POST",
      headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(6_500),
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: messages.map((message) => ({
          role: message.role === "assistant" ? "model" : "user",
          parts: [{ text: message.content }],
        })),
        generationConfig: { maxOutputTokens: 450 },
      }),
    });
  } catch {
    throw new ProviderFailure("Google Gemini could not be reached.", true);
  }

  if (!response.ok) {
    throw await providerFailure("Google Gemini", response);
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new ProviderFailure("Google Gemini returned invalid JSON.", true);
  }

  const reply = extractGeminiReply(data);
  if (!reply) throw new ProviderFailure("Google Gemini returned no reply.", false);
  return reply;
};

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (request.method !== "POST") {
    return jsonResponse(405, { message: "Method not allowed." });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const providerMode = (Deno.env.get("AI_MATE_PROVIDER") ?? "both").trim().toLowerCase();
  const groqApiKey = Deno.env.get("GROQ_API_KEY");
  const geminiApiKey = Deno.env.get("GEMINI_API_KEY");
  if (!supabaseUrl || !supabaseAnonKey) {
    console.error("AI Mates is missing required Supabase configuration.");
    return jsonResponse(503, { message: "AI Mates is not configured yet." });
  }

  let providers: Array<{ name: ProviderName; apiKey: string }>;
  if (providerMode === "groq" && groqApiKey) {
    providers = [{ name: "groq", apiKey: groqApiKey }];
  } else if (providerMode === "gemini" && geminiApiKey) {
    providers = [{ name: "gemini", apiKey: geminiApiKey }];
  } else if (providerMode === "both" && groqApiKey && geminiApiKey) {
    providers = [
      { name: "groq", apiKey: groqApiKey },
      { name: "gemini", apiKey: geminiApiKey },
    ];
  } else if (providerMode === "groq" || providerMode === "gemini" || providerMode === "both") {
    console.error(`AI Mates is missing an API key required by provider mode "${providerMode}".`);
    return jsonResponse(503, { message: "Add the API key required by the selected AI Mates provider mode." });
  } else {
    console.error("AI Mates has an unsupported provider mode.");
    return jsonResponse(503, { message: "Set AI_MATE_PROVIDER to groq, gemini, or both." });
  }

  const authorization = request.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) {
    return jsonResponse(401, { message: "Sign in to use AI Mates." });
  }

  const supabase = createClient(supabaseUrl, supabaseAnonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: authorization } },
  });
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData.user) {
    return jsonResponse(401, { message: "Your session is invalid. Please sign in again." });
  }

  const { data: isVerified, error: verificationError } = await supabase.rpc("is_verified");
  if (verificationError) {
    console.error("AI Mates could not verify the user's email:", verificationError.message);
    return jsonResponse(503, { message: "AI Mates could not verify your account. Please try again later." });
  }
  if (isVerified !== true) {
    return jsonResponse(403, { message: "Confirm your email address before using AI Mates." });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(400, { message: "Invalid chat request." });
  }

  if (!isChatRequest(body)) {
    return jsonResponse(400, { message: "Accept the privacy notice and send a valid message to continue." });
  }
  const messages = body.messages.map(({ role, content }) => ({ role, content }));

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("ai_mate_gender")
    .eq("id", userData.user.id)
    .single();
  if (profileError) {
    if (profileError.code === "PGRST204" || profileError.code === "42703") {
      return jsonResponse(503, { message: "Apply the AI Mates profile-gender migration in Supabase to enable personalization." });
    }
    console.error("AI Mates could not read the user's private gender setting:", profileError.code);
    return jsonResponse(503, { message: "AI Mates could not load your profile setting. Please try again later." });
  }
  if (!isRecord(profile) || !isProfileGender(profile.ai_mate_gender)) {
    console.error("AI Mates profile returned an unsupported gender setting.");
    return jsonResponse(503, { message: "Update your AI Mates gender setting in your profile, then try again." });
  }
  const systemPrompt = systemPromptForGender(profile.ai_mate_gender);

  const { data: allowed, error: rateLimitError } = await supabase.rpc("consume_ai_mate_rate_limit");
  if (rateLimitError) {
    if (rateLimitError.code === "PGRST202") {
      return jsonResponse(503, { message: "Apply the AI Mates rate-limit migration in Supabase to enable chat." });
    }
    console.error("AI Mates rate-limit check failed:", rateLimitError.message);
    return jsonResponse(503, { message: "AI Mates is temporarily unavailable. Please try again later." });
  }
  if (allowed !== true) {
    return jsonResponse(429, {
      message: "You’ve reached the daily AI Mates message limit. Please try again tomorrow.",
    }, retryAfterSeconds(86400));
  }

  for (let index = 0; index < providers.length; index += 1) {
    const provider = providers[index];
    try {
      const reply = provider.name === "groq"
        ? await requestGroqReply(provider.apiKey, messages, systemPrompt)
        : await requestGeminiReply(provider.apiKey, messages, systemPrompt);
      return jsonResponse(200, { reply, provider: provider.name });
    } catch (error) {
      if (!(error instanceof ProviderFailure)) {
        console.error("AI Mates provider request failed unexpectedly.");
        return jsonResponse(502, { message: "AI Mates could not create a reply right now. Please try again." });
      }

      console.error(`AI Mates ${provider.name} request failed:`, error.message);
      const hasFallback = index < providers.length - 1;
      if (!hasFallback || !error.canFallback) {
        return jsonResponse(502, { message: "AI Mates could not create a reply right now. Please try again." });
      }
      console.warn("AI Mates is trying its configured fallback provider.");
    }
  }

  return jsonResponse(502, { message: "AI Mates could not create a reply right now. Please try again." });
});
