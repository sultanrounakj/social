export interface PageSeo {
  title: string;
  description: string;
  image?: string | null;
  url?: string;
  robots?: string;
  type?: "website" | "article";
  structuredData?: Record<string, unknown>;
}

const defaultImage = new URL("/iconi-campus.jpg", window.location.origin).href;

const setMetaContent = (selector: string, value: string) => {
  const element = document.head.querySelector<HTMLMetaElement>(selector);
  if (!element) throw new Error(`Missing SEO metadata element: ${selector}`);
  element.content = value;
};

export const updatePageSeo = ({
  title,
  description,
  image,
  url = window.location.href,
  robots = "index, follow",
  type = "website",
  structuredData,
}: PageSeo) => {
  let safeImage = defaultImage;
  if (image) {
    try {
      const parsed = new URL(image, window.location.origin);
      if (parsed.protocol === "https:" || parsed.origin === window.location.origin) {
        safeImage = parsed.href;
      }
    } catch {
      safeImage = defaultImage;
    }
  }

  document.title = title;
  setMetaContent('meta[name="description"]', description);
  setMetaContent('meta[name="robots"]', robots);
  setMetaContent('meta[property="og:type"]', type);
  setMetaContent('meta[property="og:title"]', title);
  setMetaContent('meta[property="og:description"]', description);
  setMetaContent('meta[property="og:image"]', safeImage);
  setMetaContent('meta[property="og:url"]', url);
  setMetaContent('meta[name="twitter:title"]', title);
  setMetaContent('meta[name="twitter:description"]', description);
  setMetaContent('meta[name="twitter:image"]', safeImage);

  const canonical = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!canonical) throw new Error("Missing canonical link element.");
  canonical.href = url;

  let schema = document.head.querySelector<HTMLScriptElement>("#page-jsonld");
  if (!structuredData) {
    schema?.remove();
    return;
  }
  if (!schema) {
    schema = document.createElement("script");
    schema.id = "page-jsonld";
    schema.type = "application/ld+json";
    document.head.append(schema);
  }
  schema.textContent = JSON.stringify(structuredData).replace(/</g, "\\u003c");
};
