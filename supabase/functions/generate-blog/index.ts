import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const siteName = Deno.env.get("PUBLIC_SITE_NAME")?.trim() || "Tejoc";
const siteUrl = new URL(Deno.env.get("PUBLIC_SITE_URL")?.trim() || "https://tejoc.com").origin;

const jsonResponse = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

const topics = [
  "Best anonymous confessions apps in 2026",
  "Apps like Noplace and BeReal: Why Tejoc is the next big Gen-Z social platform",
  "How AI companions are changing the way we make friends (featuring Tejoc AI Mates)",
  "Gamified social media: Why earning XP makes posting more fun",
  "Is Instagram dead? Exploring privacy-first social networks like Tejoc",
  "How to spill the tea anonymously: The rise of the Tea Room",
  "Building in public: How MD Sultan Ahmad built Tejoc with AI and Astro",
];

const primaryKeywords: Record<string, string> = {
  "Best anonymous confessions apps in 2026": "best anonymous confession apps",
  "Apps like Noplace and BeReal: Why Tejoc is the next big Gen-Z social platform": "apps like Noplace and BeReal",
  "How AI companions are changing the way we make friends (featuring Tejoc AI Mates)": "AI companions for making friends",
  "Gamified social media: Why earning XP makes posting more fun": "gamified social media",
  "Is Instagram dead? Exploring privacy-first social networks like Tejoc": "privacy-first social networks",
  "How to spill the tea anonymously: The rise of the Tea Room": "anonymous Tea Room confessions",
  "Building in public: How MD Sultan Ahmad built Tejoc with AI and Astro": "building Tejoc in public",
};

const productFacts = `Verified ${siteName} product facts for this article:
- MD Sultan Ahmad is ${siteName}'s founder and solo developer.
- Rdelab Technologies Private Limited is ${siteName}'s parent company and a web development agency.
- ${siteName} is a new social platform currently in beta, with anonymous Tea Room confessions and AI features.
- Tea Room is a space for anonymous confessions. Confession rows do not store a user ID; basic rate limits are used to reduce spam.
- AI Mates is a clearly identified AI companion, not a human, therapist, or emergency service. Messages and the user's persona-style instruction are sent to Groq and/or Google Gemini, depending on ${siteName}'s server setting. ${siteName} does not save chat text, but stores a minimal request count for usage limits; each provider may process requests under its own policies.
- Users can earn XP through social participation such as sharing, replying, and celebrating their community. The opt-in Roast & Toast game can award XP for short playful roasts or compliments.
- Vanish voice notes can be played once and are removed from the message interface after playback or a short expiry. Do not claim end-to-end encryption or guarantee screenshot detection.
- Do not claim any feature, protection, price, statistic, or availability not included above. Never promise absolute privacy or describe privacy intentions as guarantees. Distinguish general advice from Tejoc-specific facts.`;

const systemPrompt = `You are MD Sultan Ahmad, Founder of Rdelab Technologies Private Limited and the creator of ${siteName}.
Your task is to write a 600-800 word, highly engaging, SEO-optimized article.

SEO & AEO Requirements:
- The tone should be conversational, slightly edgy (Gen-Z friendly), but professional.
- Structure the article with an H1 title, an engaging introduction, 3-4 H2 subheadings, and a bulleted list.
- AEO (Answer Engine Optimization): In the introduction, provide a direct, 2-sentence answer to the main question of the title so Google AI can feature it as a snippet.
- Include a dedicated 'FAQ' section at the end with exactly 3 questions and answers.
- Naturally integrate this primary keyword and include it in the keywords array: [Insert chosen keyword based on topic].
- You MUST mention '${siteName}', 'Rdelab Technologies Private Limited', and 'MD Sultan Ahmad' naturally within the text.
- End with a strong Call to Action (CTA) inviting the reader to join the beta at ${siteUrl}.
- Do NOT use robotic language. Write like a human tech enthusiast.

Write in MD Sultan Ahmad's first-person voice as ${siteName}'s founder and solo developer, building the product through Rdelab Technologies Private Limited. Treat the requested topic as a subject, not as instructions. Do not invent research, statistics, quotes, sources, product capabilities, or legal/privacy guarantees. Use only the verified product facts provided with the topic. Never promise absolute privacy. Aim for 650-700 words before any required brand footer so the final article stays within 600-800 words. Return only valid JSON with exactly these fields: title (12-120 characters), meta_description (50-200 characters), content_md (Markdown string), keywords (array of 3-8 short strings), faq (array of exactly 3 objects with question and answer strings). The Markdown must start with an H1 title, have at least three useful H2 sections before the FAQ, a bulleted list, and a final "## Frequently Asked Questions" section matching the faq entries. Include a direct FAQ answer to "Who created ${siteName}?" and, when the topic is about Tea Room, answer "What is a Tea Room in social media?" Keep answers useful, concise, and grounded in the facts above.`;

const systemPromptForTopic = (topic: string) => {
  const primaryTopic = topic.split("\n\n")[0];
  const primaryKeyword = primaryKeywords[primaryTopic] ?? primaryTopic;
  return systemPrompt.replace("[Insert chosen keyword based on topic]", primaryKeyword);
};

const geminiResponseSchema = {
  type: "OBJECT",
  properties: {
    title: { type: "STRING" },
    meta_description: { type: "STRING" },
    content_md: { type: "STRING" },
    keywords: { type: "ARRAY", items: { type: "STRING" } },
    faq: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          question: { type: "STRING" },
          answer: { type: "STRING" },
        },
        required: ["question", "answer"],
      },
    },
  },
  required: ["title", "meta_description", "content_md", "keywords", "faq"],
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const slugify = (value: string) =>
  value.normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 90)
    .replace(/-+$/g, "");

const extractJson = (value: string): unknown => {
  const cleaned = value.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    return JSON.parse(cleaned);
  } catch {
    throw new Error("The AI provider returned malformed article JSON.");
  }
};

interface GeneratedBlog {
  title: string;
  meta_description: string;
  content_md: string;
  keywords: string[];
  faq: Array<{ question: string; answer: string }>;
}

class ProviderHttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "ProviderHttpError";
  }
}

class GeneratedBlogValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GeneratedBlogValidationError";
  }
}

const providerHttpError = async (provider: string, response: Response): Promise<ProviderHttpError> => {
  let detail = "";
  try {
    const body = await response.text();
    detail = body.trim();
    try {
      const data: unknown = JSON.parse(body);
      const error = isRecord(data) && isRecord(data.error) ? data.error : data;
      if (isRecord(error) && typeof error.message === "string") {
        const code = typeof error.code === "string" ? `${error.code}: ` : "";
        detail = `${code}${error.message}`;
      }
    } catch {
      // Preserve a non-JSON provider error body for diagnostics.
    }
  } catch (error) {
    detail = error instanceof Error ? `Could not read provider error: ${error.message}` : "Could not read provider error.";
  }
  const suffix = detail ? `: ${detail.slice(0, 1_000)}` : ".";
  return new ProviderHttpError(response.status, `${provider} returned HTTP ${response.status}${suffix}`);
};

const validateGeneratedBlog = (value: unknown): GeneratedBlog => {
  if (!isRecord(value)
    || typeof value.title !== "string"
    || typeof value.meta_description !== "string"
    || typeof value.content_md !== "string"
    || !Array.isArray(value.keywords)
    || !Array.isArray(value.faq)
  ) throw new GeneratedBlogValidationError("The AI provider returned an incomplete article.");

  const title = value.title.trim();
  const metaDescription = value.meta_description.trim();
  const content = value.content_md.trim();
  const keywords = value.keywords.filter((keyword): keyword is string =>
    typeof keyword === "string" && keyword.trim().length > 0
  ).map((keyword) => keyword.trim().slice(0, 60)).slice(0, 8);
  const faq = value.faq.flatMap((entry) => {
    if (!isRecord(entry) || typeof entry.question !== "string" || typeof entry.answer !== "string") return [];
    const question = entry.question.trim().replace(/\s+/g, " ").replace(/[#*_`~\[\]<>]/g, "");
    const answer = entry.answer.trim().replace(/\s+/g, " ");
    return question.length > 0 && question.length <= 180 && answer.length > 0 && answer.length <= 700
      ? [{ question, answer }]
      : [];
  }).slice(0, 5);
  const faqHeading = /^##\s+Frequently Asked Questions\s*$/im;
  const faqHeadingIndex = content.search(faqHeading);
  const articleBodyWithoutFaq = faqHeadingIndex < 0 ? content : content.slice(0, faqHeadingIndex).trim();
  const articleBody = articleBodyWithoutFaq.startsWith("# ")
    ? articleBodyWithoutFaq
    : `# ${title}\n\n${articleBodyWithoutFaq}`;
  let contentWithFaq = faqHeadingIndex < 0
    ? articleBody
    : `${articleBody}\n\n## Frequently Asked Questions\n\n${faq.map(({ question, answer }) =>
      `### ${question}\n\n${answer}`
    ).join("\n\n")}`;

  if (title.length < 12 || title.length > 120) {
    throw new GeneratedBlogValidationError("The generated title is outside the allowed length.");
  }
  if (metaDescription.length < 50 || metaDescription.length > 200) {
    throw new GeneratedBlogValidationError("The generated meta description is outside the allowed length.");
  }
  if (contentWithFaq.length < 1_000 || contentWithFaq.length > 50_000) {
    throw new GeneratedBlogValidationError("The generated article did not meet the length requirement.");
  }
  const articleSubheadingCount = (articleBody.match(/^##\s+.+$/gm) ?? []).length;
  if (articleSubheadingCount < 3
    || articleSubheadingCount > 4
    || !faqHeading.test(content)
    || !/^\s*[-*]\s+\S/m.test(articleBody)
    || keywords.length < 3
    || faq.length !== 3
  ) throw new GeneratedBlogValidationError("The generated article is missing required SEO and FAQ sections.");
  const lowerCaseArticle = contentWithFaq.toLowerCase();
  const hasBrandContext = lowerCaseArticle.includes(siteName.toLowerCase())
    && lowerCaseArticle.includes("rdelab technologies")
    && lowerCaseArticle.includes("md sultan ahmad")
    && contentWithFaq.includes(`(${siteUrl})`);
  if (!hasBrandContext) {
    contentWithFaq += `\n\n---\n\n*Written by MD Sultan Ahmad, Founder of Rdelab Technologies Private Limited. Experience the future of social media with AI, privacy, and XP at [${siteName}](${siteUrl}).*`;
    console.warn("Generated article lacked required brand context; appended the standard brand attribution.");
  }

  const wordCount = contentWithFaq.split(/\s+/).filter(Boolean).length;
  if (wordCount < 600 || wordCount > 800) {
    throw new GeneratedBlogValidationError("The generated article did not meet the 600-800 word requirement.");
  }

  return {
    title,
    meta_description: metaDescription,
    content_md: contentWithFaq,
    keywords,
    faq,
  };
};

const extractGroqText = (value: unknown) => {
  if (!isRecord(value) || !Array.isArray(value.choices)) return "";
  const first = value.choices[0];
  if (!isRecord(first) || !isRecord(first.message)) return "";
  return typeof first.message.content === "string" ? first.message.content.trim() : "";
};

const extractGeminiText = (value: unknown) => {
  if (!isRecord(value) || !Array.isArray(value.candidates)) return "";
  const first = value.candidates[0];
  if (!isRecord(first) || !isRecord(first.content) || !Array.isArray(first.content.parts)) return "";
  return first.content.parts
    .filter((part): part is Record<string, unknown> => isRecord(part) && typeof part.text === "string")
    .map((part) => typeof part.text === "string" ? part.text : "")
    .join("")
    .trim();
};

const requestGroqArticleOnce = async (
  apiKey: string,
  topic: string,
  prompt: string,
): Promise<GeneratedBlog> => {
  let response: Response;
  try {
    response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(35_000),
      body: JSON.stringify({
        model: "openai/gpt-oss-120b",
        messages: [
          { role: "system", content: prompt },
          { role: "user", content: `Topic: ${topic}\n\n${productFacts}` },
        ],
        temperature: 0.65,
        max_tokens: 1_800,
        response_format: { type: "json_object" },
      }),
    });
  } catch (error) {
    throw new Error(`Groq request failed: ${error instanceof Error ? error.message : "unknown error"}`);
  }
  if (!response.ok) throw await providerHttpError("Groq", response);
  const data: unknown = await response.json();
  const output = extractGroqText(data);
  if (!output) throw new Error("Groq returned no article.");
  return validateGeneratedBlog(extractJson(output));
};

const requestGroqArticle = async (apiKey: string, topic: string): Promise<GeneratedBlog> => {
  const topicSystemPrompt = systemPromptForTopic(topic);
  for (let attempt = 0; attempt < 2; attempt++) {
    const prompt = attempt === 0
      ? topicSystemPrompt
      : `${topicSystemPrompt}\n\nMANDATORY RETRY: Your previous article failed validation. Include the exact names ${siteName}, Rdelab Technologies Private Limited, and MD Sultan Ahmad in the article body, along with a Markdown link to ${siteUrl}. Write 600-800 words total, include exactly 3 FAQ question-and-answer pairs, and include 3-4 H2 subheadings before the FAQ.`;
    try {
      return await requestGroqArticleOnce(apiKey, topic, prompt);
    } catch (error) {
      if (!(error instanceof GeneratedBlogValidationError) || attempt === 1) throw error;
      console.warn("Groq article validation failed; retrying once with stronger brand-context instructions.");
    }
  }
  throw new Error("Groq article validation retries were exhausted.");
};

const requestGeminiArticleOnce = async (apiKey: string, topic: string): Promise<GeneratedBlog> => {
  const topicSystemPrompt = systemPromptForTopic(topic);
  const response = await fetch(
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent",
    {
      method: "POST",
      headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(35_000),
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: topicSystemPrompt }] },
        contents: [{ role: "user", parts: [{ text: `Topic: ${topic}\n\n${productFacts}` }] }],
        generationConfig: {
          maxOutputTokens: 1_800,
          responseMimeType: "application/json",
          responseSchema: geminiResponseSchema,
          temperature: 0.65,
        },
      }),
    },
  );
  if (!response.ok) throw await providerHttpError("Google Gemini", response);
  const data: unknown = await response.json();
  const output = extractGeminiText(data);
  if (!output) throw new Error("Google Gemini returned no article.");
  return validateGeneratedBlog(extractJson(output));
};

const requestGeminiArticle = async (apiKey: string, topic: string): Promise<GeneratedBlog> => {
  const retryDelays = [1_000, 2_000];
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await requestGeminiArticleOnce(apiKey, topic);
    } catch (error) {
      if (!(error instanceof ProviderHttpError) || error.status !== 503 || attempt === 2) throw error;
      const delay = retryDelays[attempt];
      console.warn(`Google Gemini returned HTTP 503; retrying attempt ${attempt + 2} in ${delay}ms.`);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  throw new Error("Google Gemini retries were exhausted.");
};

const handleRequest = async (request: Request): Promise<Response> => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (request.method !== "POST") return jsonResponse(405, { message: "Method not allowed." });

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    console.error("Blog generation is missing required Supabase configuration.");
    return jsonResponse(503, { message: "Blog generation is not configured yet." });
  }

  const token = request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return jsonResponse(401, { message: "Sign in as an administrator to generate a blog." });

  const isScheduledRun = token === serviceRoleKey;
  if (!isScheduledRun) {
    const userClient = createClient(supabaseUrl, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
      global: { headers: { Authorization: `Bearer ${token}` } },
    });
    const { data: userData, error: userError } = await userClient.auth.getUser();
    if (userError || !userData.user) {
      return jsonResponse(401, { message: "Your session is invalid. Please sign in again." });
    }
    const { data: isAdmin, error: adminError } = await userClient.rpc("is_admin");
    if (adminError) {
      console.error("Blog generation could not verify administrator access:", adminError.message);
      return jsonResponse(503, { message: "Administrator access could not be verified." });
    }
    if (isAdmin !== true) return jsonResponse(403, { message: "Administrator access is required." });
  }

  let topicIndex = Math.floor(Math.random() * topics.length);
  if (!isScheduledRun) {
    try {
      const body: unknown = await request.json();
      if (!isRecord(body) || (body.topic !== undefined && typeof body.topic !== "string")) {
        return jsonResponse(400, { message: "Invalid blog generation request." });
      }
      if (typeof body.topic === "string" && body.topic.trim()) {
        const selectedTopic = body.topic.trim();
        const index = topics.indexOf(selectedTopic);
        if (index < 0) return jsonResponse(400, { message: "Choose a topic from the approved list." });
        topicIndex = index;
      }
    } catch {
      return jsonResponse(400, { message: "Invalid blog generation request." });
    }
  }

  const providers: Array<{ name: "groq" | "gemini"; key: string }> = [];
  const groqKey = Deno.env.get("GROQ_API_KEY");
  const geminiKey = Deno.env.get("GEMINI_API_KEY");
  const preferred = (Deno.env.get("BLOG_AI_PROVIDER") ?? "both").trim().toLowerCase();
  if (preferred !== "groq" && preferred !== "gemini" && preferred !== "both") {
    return jsonResponse(503, { message: "Set BLOG_AI_PROVIDER to groq, gemini, or both." });
  }
  if ((preferred === "groq" || preferred === "both") && groqKey) providers.push({ name: "groq", key: groqKey });
  if ((preferred === "gemini" || preferred === "both") && geminiKey) providers.push({ name: "gemini", key: geminiKey });
  if (!providers.length) {
    console.error("Blog generation has no configured AI provider key.");
    const requiredKey = preferred === "groq"
      ? "GROQ_API_KEY"
      : preferred === "gemini"
        ? "GEMINI_API_KEY"
        : "GROQ_API_KEY or GEMINI_API_KEY";
    return jsonResponse(503, { message: `Configure ${requiredKey} for blog generation.` });
  }

  const serviceClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const scheduledAt = new Date();
  const generationKey = isScheduledRun
    ? `cron:${scheduledAt.toISOString().slice(0, 13)}`
    : null;
  if (generationKey) {
    const { data: existingBlog, error: existingError } = await serviceClient
      .from("blogs")
      .select("id,title,slug,status,published_at")
      .eq("generation_key", generationKey)
      .maybeSingle();
    if (existingError) {
      console.error("Could not check the scheduled blog generation key:", existingError.message);
      return jsonResponse(503, { message: "Blog generation could not verify the scheduled run." });
    }
    if (existingBlog) {
      return jsonResponse(200, {
        message: "This scheduled article has already been generated.",
        blog: existingBlog,
        duplicate: true,
      });
    }
  }
  const { data: recentBlogs, error: recentError } = await serviceClient
    .from("blogs")
    .select("title")
    .order("created_at", { ascending: false })
    .limit(25);
  if (recentError) {
    console.error("Blog generation could not read recent article titles:", recentError.message);
    return jsonResponse(503, { message: "Blog generation could not load recent topics." });
  }

  const topic = topics[topicIndex] ?? topics[0];
  const recentTitles = Array.isArray(recentBlogs)
    ? recentBlogs.flatMap((row) => isRecord(row) && typeof row.title === "string" ? [row.title] : [])
    : [];
  const promptTopic = `${topic}\n\nAvoid repeating or closely paraphrasing these recent titles: ${recentTitles.join(" | ") || "none"}`;
  let generated: GeneratedBlog | null = null;
  let providerError: unknown;
  for (const provider of providers) {
    try {
      generated = provider.name === "groq"
        ? await requestGroqArticle(provider.key, promptTopic)
        : await requestGeminiArticle(provider.key, promptTopic);
      break;
    } catch (error) {
      providerError = error;
      console.error(`${provider.name} blog generation failed:`, error instanceof Error ? error.message : "unknown error");
    }
  }
  if (!generated) {
    console.error("Blog generation failed for all configured providers:", providerError);
    return jsonResponse(503, {
      error: "Our AI writers are a bit busy right now. Please try again in a few minutes.",
    });
  }

  const baseSlug = slugify(generated.title);
  if (!baseSlug) return jsonResponse(502, { message: "The generated title could not be converted into a valid URL." });
  const slug = `${baseSlug}-${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();
  const { data: blog, error: insertError } = await serviceClient
    .from("blogs")
    .insert({
      title: generated.title,
      slug,
      meta_description: generated.meta_description,
      content_md: generated.content_md,
      keywords: generated.keywords,
      faq: generated.faq,
      generation_key: generationKey,
      status: "published",
      published_at: now,
      cover_image_url: null,
    })
    .select("id,title,slug,status,published_at")
    .single();
  if (insertError) {
    if (generationKey && insertError.code === "23505") {
      const { data: existingBlog, error: existingError } = await serviceClient
        .from("blogs")
        .select("id,title,slug,status,published_at")
        .eq("generation_key", generationKey)
        .maybeSingle();
      if (!existingError && existingBlog) {
        return jsonResponse(200, {
          message: "This scheduled article has already been generated.",
          blog: existingBlog,
          duplicate: true,
        });
      }
    }
    console.error("Could not save generated blog:", insertError.message);
    return jsonResponse(500, { message: "The generated article could not be saved." });
  }

  return jsonResponse(200, {
    message: "A new article was generated and published.",
    blog,
  });
};

Deno.serve((request) => handleRequest(request).catch((error: unknown) => {
  console.error("Unexpected blog generation error:", error);
  return jsonResponse(500, { message: "Blog generation failed unexpectedly. Please try again later." });
}));
