import { expect, test, type Page, type Route } from "@playwright/test";
import { loginAs, mockSupabase } from "./helpers/mock-supabase";

const publishedAt = "2026-04-01T10:00:00.000Z";

const fixtureBlog = (overrides: Record<string, unknown> = {}) => ({
  id: "00000000-0000-4000-8000-000000000701",
  title: "A thoughtful guide to private social spaces",
  slug: "thoughtful-guide-to-private-social-spaces",
  meta_description: "Explore what privacy-first social communities can look like and how to find one that suits you.",
  content_md: "## A more thoughtful way to connect\n\nA useful introduction to private social spaces.\n\n- Start with boundaries\n- Choose features carefully\n\n## Frequently Asked Questions\n\n### What is a private social space?\n\nA place to connect with more choice.",
  status: "published",
  published_at: publishedAt,
  created_at: publishedAt,
  ...overrides,
});

const mockBlogApi = async (page: Page, initialBlogs: Record<string, unknown>[]) => {
  const blogs = [...initialBlogs];
  await page.route("**/rest/v1/blogs?*", async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "DELETE") {
      const idFilter = url.searchParams.get("id") ?? "";
      const id = idFilter.startsWith("eq.") ? idFilter.slice(3) : "";
      const index = blogs.findIndex((blog) => blog.id === id);
      if (index >= 0) blogs.splice(index, 1);
      await route.fulfill({ status: 204 });
      return;
    }
    const range = request.headers().range?.match(/(\d+)-(\d+)/);
    const offset = Number(url.searchParams.get("offset") ?? range?.[1] ?? 0);
    const limit = Number(url.searchParams.get("limit") ?? (range ? Number(range[2]) - offset + 1 : blogs.length));
    const rows = blogs.slice(offset, offset + limit);
    await route.fulfill({
      status: 200,
      headers: {
        "access-control-allow-origin": "*",
        "content-type": "application/json",
      },
      body: JSON.stringify(rows),
    });
  });
  await page.route("**/functions/v1/generate-blog", async (route: Route) => {
    const generated = fixtureBlog({
      id: "00000000-0000-4000-8000-000000000702",
      title: "A new guide to healthy online communities",
      slug: "new-guide-to-healthy-online-communities",
      status: "published",
    });
    blogs.unshift(generated);
    await route.fulfill({
      status: 200,
      headers: {
        "access-control-allow-origin": "*",
        "content-type": "application/json",
      },
      body: JSON.stringify({ message: "A new article was generated and published.", blog: generated }),
    });
  });
};

test("published blog routes are public and use the standalone publication layout", async ({ page }) => {
  await page.goto("/blog", { waitUntil: "domcontentloaded" });

  await expect(page).not.toHaveURL(/\/login/);
  await expect(page.locator(".publication-header")).toBeVisible();
  await expect(page.locator(".publication-join")).toHaveAttribute("href", "/signup");
  await expect(page.locator(".feed-sidebar-left, .feed-sidebar-right")).toHaveCount(0);

  await page.goto("/blog/public-access-check", { waitUntil: "domcontentloaded" });
  await expect(page).not.toHaveURL(/\/login/);
  await expect(page.locator(".publication-header")).toBeVisible();
  await expect(page.locator(".feed-sidebar-left, .feed-sidebar-right")).toHaveCount(0);
  await expect(page).toHaveTitle(/Tejoc/);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    "href",
    "https://tejoc.com/blog/public-access-check",
  );
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute(
    "content",
    "https://tejoc.com/og-tejoc-banner.png",
  );
});

test("denies regular users access to blog management without loading articles", async ({ page }) => {
  await mockSupabase(page, { role: "user" });
  await loginAs(page);
  let blogRequests = 0;
  page.on("request", (request) => {
    if (request.url().includes("/rest/v1/blogs")) blogRequests += 1;
  });
  await page.goto("/admin/blogs");

  await expect(page.locator("#admin-blogs-status")).toContainText("403");
  await expect(page.locator("#admin-blogs-panel")).toBeHidden();
  expect(blogRequests).toBe(0);
});

test("allows admins to preview and delete generated blogs", async ({ page }) => {
  await mockSupabase(page, { role: "admin" });
  await loginAs(page, "admin");
  await mockBlogApi(page, [
    fixtureBlog(),
    fixtureBlog({
      id: "00000000-0000-4000-8000-000000000703",
      title: "A draft about respectful online conversation",
      slug: "draft-respectful-online-conversation",
      status: "draft",
      published_at: null,
    }),
  ]);
  await page.goto("/admin/blogs");

  await expect(page.locator("#admin-blogs-panel")).toBeVisible();
  await expect(page.locator("#admin-blogs-list")).toContainText("A thoughtful guide to private social spaces");
  await expect(page.locator("#admin-blogs-list")).toContainText("draft");
  await page.getByRole("button", { name: "Preview" }).first().click();
  await expect(page.locator("#admin-blogs-preview")).toBeVisible();
  await expect(page.locator("#admin-blogs-preview-content h2").first()).toContainText("A more thoughtful way to connect");
  await page.locator("#admin-blogs-preview-close").click();

  page.on("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Delete" }).first().click();
  await expect(page.locator("#admin-blogs-list")).not.toContainText("A thoughtful guide to private social spaces");
  await expect(page.locator("#admin-blogs-count")).toHaveText("1 article loaded");
});

test("allows admins to manually generate and publish a blog", async ({ page }) => {
  await mockSupabase(page, { role: "admin" });
  await loginAs(page, "admin");
  await mockBlogApi(page, []);
  await page.goto("/admin/blogs");
  await expect(page.locator("#admin-blogs-panel")).toBeVisible();

  await page.getByRole("button", { name: "Generate article" }).click();
  await expect(page.locator("#admin-blogs-status")).toContainText("Article generated and published live successfully.");
  await expect(page.locator("#admin-blogs-list")).toContainText("A new guide to healthy online communities");
});

test("allows admins to page through the full generated blog list", async ({ page }) => {
  await mockSupabase(page, { role: "admin" });
  await loginAs(page, "admin");
  const manyBlogs = Array.from({ length: 51 }, (_, index) => fixtureBlog({
    id: `00000000-0000-4000-8000-${String(index + 1000).padStart(12, "0")}`,
    title: `Generated article ${index + 1}`,
    slug: `generated-article-${index + 1}`,
  }));
  await mockBlogApi(page, manyBlogs);
  await page.goto("/admin/blogs");

  await expect(page.locator("#admin-blogs-list")).toContainText("Generated article 50");
  await expect(page.locator("#admin-blogs-list")).not.toContainText("Generated article 51");
  await page.getByRole("button", { name: "Load older articles" }).click();
  await expect(page.locator("#admin-blogs-list")).toContainText("Generated article 51");
  await expect(page.locator("#admin-blogs-count")).toHaveText("51 articles loaded");
});
