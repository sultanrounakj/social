const sitemapPageSize = 1000;
const maximumRowsPerSource = 100_000;

export interface PublicProfileSeo {
  id: string;
  handle: string;
  display_name: string;
  bio: string;
  avatar_url: string | null;
}

export interface PublishedArticleSeo {
  id: string;
  author_id: string;
  title: string;
  slug: string;
  cover_url: string | null;
  body_md: string;
  published_at: string;
}

export interface BlogFaqSeo {
  question: string;
  answer: string;
}

export interface PublishedBlogSeo {
  id: string;
  title: string;
  slug: string;
  meta_description: string;
  cover_image_url: string | null;
  keywords: string[];
  content_md: string;
  faq: BlogFaqSeo[];
  published_at: string;
}

export interface PublishedBlogSummary {
  id: string;
  title: string;
  slug: string;
  meta_description: string;
  cover_image_url: string | null;
  published_at: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const publicSupabaseConfig = () => {
  const url = import.meta.env.PUBLIC_SUPABASE_URL?.trim().replace(/\/$/, "");
  const anonKey = import.meta.env.PUBLIC_SUPABASE_ANON_KEY?.trim();
  if (!url || !anonKey) throw new Error("Public sitemap requires Supabase build variables.");
  return { url, anonKey };
};

const parseRows = async (response: Response, description: string): Promise<unknown[]> => {
  if (!response.ok) {
    throw new Error(`Could not load ${description} (HTTP ${response.status}).`);
  }
  const data: unknown = await response.json();
  if (!Array.isArray(data)) throw new Error(`${description} returned an unexpected response.`);
  return data;
};

const fetchAllRows = async (
  endpoint: string,
  description: string,
  headers: HeadersInit,
  method: "GET" | "POST",
  body?: string,
) => {
  const rows: unknown[] = [];
  for (let start = 0; ; start += sitemapPageSize) {
    if (start > maximumRowsPerSource) {
      throw new Error(`${description} exceeded the sitemap row limit.`);
    }
    const requestHeaders = new Headers(headers);
    requestHeaders.set("Range-Unit", "items");
    requestHeaders.set("Range", `${start}-${start + sitemapPageSize - 1}`);
    const response = await fetch(endpoint, {
      method,
      headers: requestHeaders,
      ...(body === undefined ? {} : { body }),
    });
    const page = await parseRows(response, description);
    if (start === maximumRowsPerSource && page.length > 0) {
      throw new Error(`${description} exceeded the sitemap row limit.`);
    }
    rows.push(...page);
    if (page.length < sitemapPageSize) return rows;
  }
};

const profileFromRow = (row: unknown): PublicProfileSeo | null => {
  if (!isRecord(row)) return null;
  if (
    typeof row.id !== "string"
    || typeof row.handle !== "string"
    || typeof row.display_name !== "string"
    || typeof row.bio !== "string"
    || (typeof row.avatar_url !== "string" && row.avatar_url !== null)
  ) return null;
  return {
    id: row.id,
    handle: row.handle,
    display_name: row.display_name,
    bio: row.bio,
    avatar_url: row.avatar_url,
  };
};

const articleFromRow = (row: unknown): PublishedArticleSeo | null => {
  if (!isRecord(row)) return null;
  if (
    typeof row.id !== "string"
    || typeof row.author_id !== "string"
    || typeof row.title !== "string"
    || typeof row.slug !== "string"
    || (typeof row.cover_url !== "string" && row.cover_url !== null)
    || typeof row.body_md !== "string"
    || typeof row.published_at !== "string"
  ) return null;
  return {
    id: row.id,
    author_id: row.author_id,
    title: row.title,
    slug: row.slug,
    cover_url: row.cover_url,
    body_md: row.body_md,
    published_at: row.published_at,
  };
};

const blogFromRow = (row: unknown): PublishedBlogSeo | null => {
  if (!isRecord(row)) return null;
  if (
    typeof row.id !== "string"
    || typeof row.title !== "string"
    || typeof row.slug !== "string"
    || typeof row.meta_description !== "string"
    || (typeof row.cover_image_url !== "string" && row.cover_image_url !== null)
    || typeof row.content_md !== "string"
    || !Array.isArray(row.keywords)
    || !Array.isArray(row.faq)
    || typeof row.published_at !== "string"
  ) return null;

  const keywords = row.keywords.filter((keyword): keyword is string => typeof keyword === "string");
  const faq = row.faq.flatMap((entry) => {
    if (!isRecord(entry) || typeof entry.question !== "string" || typeof entry.answer !== "string") return [];
    return [{ question: entry.question, answer: entry.answer }];
  });
  return {
    id: row.id,
    title: row.title,
    slug: row.slug,
    meta_description: row.meta_description,
    cover_image_url: row.cover_image_url,
    keywords,
    content_md: row.content_md,
    faq,
    published_at: row.published_at,
  };
};

const blogSummaryFromRow = (row: unknown): PublishedBlogSummary | null => {
  if (!isRecord(row)) return null;
  if (
    typeof row.id !== "string"
    || typeof row.title !== "string"
    || typeof row.slug !== "string"
    || typeof row.meta_description !== "string"
    || (typeof row.cover_image_url !== "string" && row.cover_image_url !== null)
    || typeof row.published_at !== "string"
  ) return null;
  return {
    id: row.id,
    title: row.title,
    slug: row.slug,
    meta_description: row.meta_description,
    cover_image_url: row.cover_image_url,
    published_at: row.published_at,
  };
};

const publicProfileEndpoint = (url: string, functionName: string) =>
  `${url}/rest/v1/rpc/${functionName}`;

export const getPublicProfileSeoByHandle = async (handle: string) => {
  const { url, anonKey } = publicSupabaseConfig();
  const headers = {
    apikey: anonKey,
    Authorization: `Bearer ${anonKey}`,
    "Content-Type": "application/json",
  };
  const response = await fetch(publicProfileEndpoint(url, "get_public_profile_seo_by_handle"), {
    method: "POST",
    headers,
    body: JSON.stringify({ p_handle: handle }),
  });
  if (response.status === 404) {
    console.warn("The handle-specific profile SEO RPC is unavailable; using the public profile list temporarily.");
    const rows = await fetchAllRows(
      publicProfileEndpoint(url, "get_public_profile_seo"),
      "public profile SEO data",
      headers,
      "POST",
      "{}",
    );
    return rows.map(profileFromRow).find((profile) =>
      profile?.handle.toLowerCase() === handle.toLowerCase()
    ) ?? null;
  }
  const rows = await parseRows(response, "public profile SEO data");
  return rows.map(profileFromRow).find((profile) => profile !== null) ?? null;
};

export const getPublishedArticleBySlug = async (slug: string) => {
  const { url, anonKey } = publicSupabaseConfig();
  const query = new URLSearchParams({
    select: "id,author_id,title,slug,cover_url,body_md,published_at",
    slug: `eq.${slug}`,
    status: "eq.published",
    limit: "1",
  });
  const response = await fetch(`${url}/rest/v1/articles?${query}`, {
    headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}` },
  });
  const rows = await parseRows(response, "published article SEO data");
  return rows.map(articleFromRow).find((article) => article !== null) ?? null;
};

export const getPublishedBlogs = async (limit = 30) => {
  const { url, anonKey } = publicSupabaseConfig();
  const query = new URLSearchParams({
    select: "id,title,slug,meta_description,cover_image_url,published_at",
    status: "eq.published",
    order: "published_at.desc",
    limit: String(Math.max(1, Math.min(100, Math.trunc(limit)))),
  });
  const response = await fetch(`${url}/rest/v1/blogs?${query}`, {
    headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}` },
  });
  const rows = await parseRows(response, "published blogs");
  return rows.map(blogSummaryFromRow).filter((blog): blog is PublishedBlogSummary => blog !== null);
};

export const getPublishedBlogBySlug = async (slug: string) => {
  const { url, anonKey } = publicSupabaseConfig();
  const query = new URLSearchParams({
    select: "id,title,slug,meta_description,cover_image_url,keywords,faq,content_md,published_at",
    slug: `eq.${slug}`,
    status: "eq.published",
    limit: "1",
  });
  const response = await fetch(`${url}/rest/v1/blogs?${query}`, {
    headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}` },
  });
  const rows = await parseRows(response, "published blog data");
  return rows.map(blogFromRow).find((blog) => blog !== null) ?? null;
};

export const getPublicSitemapUrls = async (origin: string) => {
  const { url, anonKey } = publicSupabaseConfig();
  const headers = {
    apikey: anonKey,
    Authorization: `Bearer ${anonKey}`,
  };
  const articleQuery = new URLSearchParams({
    select: "slug",
    status: "eq.published",
    order: "slug.asc",
  });
  const [profileRows, articleRows, blogRows] = await Promise.all([
    fetchAllRows(
      publicProfileEndpoint(url, "get_public_profile_seo"),
      "public profile sitemap data",
      { ...headers, "Content-Type": "application/json" },
      "POST",
      "{}",
    ),
    fetchAllRows(
      `${url}/rest/v1/articles?${articleQuery}`,
      "published article sitemap data",
      headers,
      "GET",
    ),
    fetchAllRows(
      `${url}/rest/v1/blogs?${articleQuery}`,
      "published blog sitemap data",
      headers,
      "GET",
    ),
  ]);
  const entries = [
    new URL("/", origin).href,
    new URL("/blog", origin).href,
    ...profileRows.flatMap((row) => {
      const profile = profileFromRow(row);
      return profile ? [new URL(`/member/${encodeURIComponent(profile.handle)}`, origin).href] : [];
    }),
    ...articleRows.flatMap((row) => {
      const article = isRecord(row) && typeof row.slug === "string" ? row.slug : null;
      return article ? [new URL(`/articles/${encodeURIComponent(article)}`, origin).href] : [];
    }),
    ...blogRows.flatMap((row) => {
      const blog = isRecord(row) && typeof row.slug === "string" ? row.slug : null;
      return blog ? [new URL(`/blog/${encodeURIComponent(blog)}`, origin).href] : [];
    }),
  ];
  return [...new Set(entries)].sort();
};
