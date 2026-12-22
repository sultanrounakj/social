import { expect, test } from "@playwright/test";
import { loginAs, mockSupabase } from "./helpers/mock-supabase";

test("shows feed and sidebar skeletons while account and feed data load", async ({ page }) => {
  await mockSupabase(page, {
    includeInteractionPost: true,
    delayPrivacyCheckMs: 800,
    delayFeedMs: 800,
    delayProfileMs: 800,
  });
  await loginAs(page);
  await page.goto("/social");

  await expect(page.locator("#panic-lock-screen")).toBeHidden();
  await expect(page.locator("#feed-list .feed-skeleton-list")).toBeVisible();
  await expect(page.locator(".feed-account-skeleton")).toBeVisible();
  await expect(page.locator("#feed-trending-tags .feed-widget-empty")).toBeVisible();
  await expect(page.locator("#feed-status")).toBeHidden();
  await expect(page.locator("#feed-list .feed-post")).toBeVisible();
});

test("shows profile skeletons while the profile query is pending", async ({ page }) => {
  await mockSupabase(page, { delayProfileMs: 800 });
  await loginAs(page);
  await page.goto("/profile");

  const profile = page.locator(".profile-page");
  await expect(profile).toHaveClass(/profile-data-loading/);
  await expect(page.locator(".profile-xp-skeleton")).toBeVisible();
  await expect(page.locator(".profile-form-skeleton")).toBeVisible();
  await expect(profile).not.toHaveClass(/profile-data-loading/);
  await expect(profile).toHaveAttribute("aria-busy", "false");
});

test("creates a post successfully", async ({ page }) => {
  await mockSupabase(page);
  await loginAs(page);

  let socialWriteAuthorization: string | undefined;
  let submittedPayload: unknown;
  page.on("request", (request) => {
    if (
      request.method() === "POST"
      && new URL(request.url()).pathname === "/functions/v1/social-write"
    ) {
      socialWriteAuthorization = request.headers().authorization;
      submittedPayload = request.postDataJSON();
    }
  });
  const excerpt = "A post created in the E2E test.";
  await page.locator("#post-excerpt").fill(excerpt);
  await page.locator("#post-submit").click();

  await expect(page.locator("#feed-status")).toContainText("Your post was shared.");
  await expect.poll(() => socialWriteAuthorization).toMatch(/^Bearer \S+$/);
  expect(submittedPayload).toMatchObject({
    action: "create_post",
    payload: { title: "", excerpt },
  });
});

test("renders the full body without a heading when the title repeats its prefix", async ({ page }) => {
  await mockSupabase(page, { includeInteractionPost: true, includePostWithRepeatedTitle: true });
  await loginAs(page);

  const post = page.locator(".feed-post").first();
  await expect(post.locator(".post-title")).toHaveCount(0);
  await expect(post.locator(".post-excerpt")).toHaveText(
    "A single line typed once.\nThe rest of the post remains visible.",
  );
});

test("renders an explicit title when it differs from the body", async ({ page }) => {
  await mockSupabase(page, { includeInteractionPost: true });
  await loginAs(page);

  const post = page.locator(".feed-post").first();
  await expect(post.locator(".post-title")).toHaveText("E2E fixture post");
  await expect(post.locator(".post-excerpt")).toHaveText("A post used by the Playwright interaction test.");
});

test("ignores duplicate post submissions while the request is pending", async ({ page }) => {
  const state = await mockSupabase(page, { delayCreatePostMs: 300 });
  await loginAs(page);
  await page.locator("#post-excerpt").fill("A post submitted only once.");

  const submitButton = page.locator("#post-submit");
  await submitButton.click();
  await expect(submitButton).toBeDisabled();
  await expect(submitButton).toHaveAttribute("aria-busy", "true");
  await page.locator("#post-form").evaluate((form) =>
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
  );

  await expect(page.locator("#feed-status")).toContainText("Your post was shared.");
  expect(state.postAttempts).toBe(1);
  await expect(submitButton).toBeEnabled();
  await expect(submitButton).not.toHaveAttribute("aria-busy", "true");
});

test("generates and closes a premium feed summary", async ({ page }) => {
  const state = await mockSupabase(page, { delayFeedSummaryMs: 1000 });
  await loginAs(page);

  const button = page.locator("#feed-summary-button");
  await expect(button).toHaveText(/Catch me up/);
  await button.click();
  await expect(button).toHaveAttribute("aria-busy", "true");
  await expect(page.locator("#feed-summary-card")).toBeVisible();
  await expect(page.locator("#feed-summary-spinner")).toBeVisible();
  await expect(page.locator("#feed-summary-content li")).toHaveCount(3);
  await expect(page.locator("#feed-summary-content")).toContainText("New community updates");
  await expect(page.locator(".feed-summary-read-more")).toHaveAttribute("href", "#feed-list");
  expect(state.feedSummaryRequests).toBe(1);

  await page.locator("#feed-summary-close").click();
  await expect(page.locator("#feed-summary-card")).toBeHidden();
  await expect(button).toHaveAttribute("aria-expanded", "false");
});

test("shows the daily summary rate limit from the Edge Function", async ({ page }) => {
  const state = await mockSupabase(page, { rateLimitFeedSummary: true });
  await loginAs(page);
  await page.locator("#feed-summary-button").click();

  await expect(page.locator("#feed-summary-content")).toContainText(
    "You’ve reached the limit of 5 feed summaries per day.",
  );
  expect(state.feedSummaryRequests).toBe(1);
});

test("loads the feed without waiting for composer-only page data", async ({ page }) => {
  await mockSupabase(page, { includeInteractionPost: true, delayManagedPagesMs: 2000 });
  await loginAs(page);

  let managedPagesFinished = false;
  page.on("response", (response) => {
    if (new URL(response.url()).pathname.endsWith("/rpc/list_social_managed_pages")) {
      managedPagesFinished = true;
    }
  });
  const managedPagesResponse = page.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith("/rpc/list_social_managed_pages")
  );

  await page.goto("/social", { waitUntil: "domcontentloaded" });
  await expect.poll(async () =>
    (await page.locator("#post-00000000-0000-4000-8000-000000000101").isVisible())
      && !managedPagesFinished
  ).toBe(true);
  await managedPagesResponse;
});

test("shows a your-story circle when there are no active stories and hides Home on mobile", async ({ page }) => {
  await mockSupabase(page);
  await loginAs(page);
  await page.goto("/social");

  await expect(page.locator("#stories-list .story-avatar-button")).toHaveCount(1);
  await expect(page.locator("#stories-list .story-avatar-name")).toHaveText("Your story");
  await expect(page.locator("#stories-list .story-add-badge")).toHaveText("+");
  await expect(page.locator("#stories-list .story-avatar")).toHaveCSS("width", "64px");
  await expect(page.locator("#stories-list .story-avatar")).toHaveCSS("height", "64px");
  await expect(page.locator("#stories-list .story-avatar-name")).toHaveCSS("font-size", "12px");
  await expect(page.locator("#stories-list")).not.toContainText("No active stories yet");

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator("#feed-heading")).toBeHidden();
  await expect(page.locator(".feed-home-star")).toBeHidden();
  await expect(page.locator(".feed-mobile-brand")).toBeVisible();
  await expect(page.locator("#feed-type-toggle")).toBeVisible();
  await expect(page.locator("#feed-type-toggle button")).toHaveText(["For you", "Following"]);
});

test("optimizes composer photos to WebP before upload", async ({ page }) => {
  const state = await mockSupabase(page, { delayCreatePostMs: 300 });
  await loginAs(page);
  await expect(page.locator("#post-image")).toBeHidden();
  await expect(page.locator("#post-video")).toBeHidden();
  await expect(page.getByText(/Add photos.*up to 10/i)).toHaveCount(0);
  await expect(page.locator(".composer-tools .composer-tool")).toHaveCount(5);
  await expect(page.locator("#composer-advanced")).toHaveCount(0);
  await page.getByRole("button", { name: "Add photos" }).click();
  const pngDataUrl = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1600;
    canvas.height = 1200;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas is unavailable in the test browser.");
    context.fillStyle = "#5064d8";
    context.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
  });
  const pngBuffer = Buffer.from(pngDataUrl.split(",")[1], "base64");
  await page.locator("#post-image").setInputFiles({
    name: "test-photo.png",
    mimeType: "image/png",
    buffer: pngBuffer,
  });
  await expect(page.locator("#feed-status")).toContainText("Photos optimized to WebP:");
  await expect(page.locator("#post-image-preview-count")).toHaveText("1/10 photos");
  await expect(page.locator("#composer-media-hint")).toBeHidden();
  await expect(page.locator("#post-image-preview-list .post-image-remove-button")).toHaveAttribute(
    "aria-label",
    "Remove photo 1",
  );
  const previewSize = await page.locator("#post-image-preview-list img").evaluate((image) => {
    const preview = image as HTMLImageElement;
    return { width: preview.clientWidth, height: preview.clientHeight };
  });
  expect(previewSize).toEqual({ width: 80, height: 80 });
  const optimizedDimensions = await page.locator("#post-image-preview-list img").evaluate((image) => {
    const preview = image as HTMLImageElement;
    return { width: preview.naturalWidth, height: preview.naturalHeight };
  });
  expect(optimizedDimensions.width).toBe(1280);
  expect(optimizedDimensions.height).toBe(960);
  await page.getByRole("button", { name: "Add video" }).click();
  await expect(page.locator("#bookmark-toast")).toHaveText("Add either photos or one video per post");
  await page.locator("#post-excerpt").fill("Uploaded after client-side conversion.");
  await expect(page.locator("#post-excerpt")).toHaveCSS("border-top-color", "rgb(91, 94, 244)");
  await page.locator("#post-submit").click();
  await expect(page.locator("#feed-status")).toContainText(
    "Add alternative text for each photo",
  );
  await expect(page.locator("#post-image-preview-list input")).toBeFocused();
  expect(state.uploadedImage).toBeNull();
  await page.locator("#post-image-preview-list input").fill("A colorful abstract pattern.");
  await page.locator("#post-submit").click();
  await expect(page.locator("#post-image-upload-progress")).toBeVisible();
  await expect.poll(() =>
    page.locator("#post-image-progress").evaluate((progress) => (progress as HTMLProgressElement).value)
  ).toBe(100);
  await expect(page.locator("#feed-status")).toContainText("Your post was shared.");
  await expect(page.locator("#post-image-upload-progress")).toBeHidden();

  expect(state.uploadedImage).not.toBeNull();
  expect(state.uploadedImage?.path).toMatch(/\.webp$/);
  expect(state.uploadedImage?.contentType).toContain("image/webp");
  expect(state.uploadedImage?.bytes).toBeGreaterThan(0);
  expect(state.uploadedImage?.bytes).toBeLessThan(5 * 1024 * 1024);
  expect(state.uploadedImage?.bytes).toBeLessThan(pngBuffer.byteLength);
  expect(state.postImageAltTexts).toEqual(["A colorful abstract pattern."]);
});

test("caps the composer at ten photos and reports rejected extra files", async ({ page }) => {
  await mockSupabase(page);
  await loginAs(page);
  await expect(page.locator("#stories-list .story-avatar-button")).toHaveCount(1);
  const tinyPngDataUrl = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 8;
    canvas.height = 8;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas is unavailable in the test browser.");
    context.fillStyle = "#5b5ef4";
    context.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
  });
  const tinyPng = Buffer.from(tinyPngDataUrl.split(",")[1], "base64");
  await page.locator("#post-image").setInputFiles(
    Array.from({ length: 11 }, (_, index) => ({
      name: `photo-${index + 1}.png`,
      mimeType: "image/png",
      buffer: tinyPng,
    })),
  );

  await expect(page.locator("#post-image-preview-count")).toHaveText("10/10 photos");
  await expect(page.locator("#post-image-preview-list .post-image-preview-item")).toHaveCount(10);
  await expect(page.locator("#bookmark-toast")).toHaveText("Maximum 10 photos");
});

test("rejects composer videos larger than 50 MB with a clear toast", async ({ page }) => {
  await mockSupabase(page);
  await loginAs(page);
  await expect(page.locator("#stories-list .story-avatar-button")).toHaveCount(1);
  const selectedFileSize = await page.locator("#post-video").evaluate((input: HTMLInputElement) => {
    const file = new File(
      [new Uint8Array(50 * 1024 * 1024 + 1)],
      "oversized-video.mp4",
      { type: "video/mp4" },
    );
    const transfer = new DataTransfer();
    transfer.items.add(file);
    input.files = transfer.files;
    const size = input.files[0]?.size ?? 0;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    return size;
  });
  expect(selectedFileSize).toBe(50 * 1024 * 1024 + 1);

  await expect(page.locator("#bookmark-toast")).toHaveText("Video must be under 90s and 50 MB");
  await expect(page.locator("#post-video-preview")).toBeHidden();
});

test("shows a friendly toast when a selected photo exceeds 5 MB", async ({ page }) => {
  await mockSupabase(page);
  await loginAs(page);
  await page.getByRole("button", { name: "Add photos" }).click();
  await page.locator("#post-image").setInputFiles({
    name: "oversized-photo.png",
    mimeType: "image/png",
    buffer: Buffer.alloc(5 * 1024 * 1024 + 1),
  });

  await expect(page.locator("#bookmark-toast")).toHaveText(
    "Each photo must be 5 MB or smaller. Please choose smaller files.",
  );
  await expect(page.locator("#feed-status")).toContainText("5 MB or smaller");
  await expect(page.locator("#post-image-preview")).toBeHidden();
});

test("lets people swipe across selected photo previews", async ({ page }) => {
  await mockSupabase(page);
  await loginAs(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const pngDataUrl = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 800;
    canvas.height = 600;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas is unavailable in the test browser.");
    context.fillStyle = "#5064d8";
    context.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
  });
  const pngBuffer = Buffer.from(pngDataUrl.split(",")[1], "base64");
  await page.locator("#post-image").setInputFiles(
    Array.from({ length: 6 }, (_, index) => ({
      name: `photo-${index + 1}.png`,
      mimeType: "image/png",
      buffer: pngBuffer,
    })),
  );

  const previewList = page.locator("#post-image-preview-list");
  await expect(previewList.locator(".post-image-preview-item")).toHaveCount(6);
  await expect(previewList).toHaveCSS("overflow-x", "auto");
  await expect(previewList).toHaveCSS("scroll-snap-type", /x mandatory/);
  await previewList.evaluate((list) => {
    list.scrollLeft = list.clientWidth;
  });
  await expect.poll(() => previewList.evaluate((list) => list.scrollLeft)).toBeGreaterThan(0);
});

test("shows a rate-limit message on the eleventh post", async ({ page }) => {
  await mockSupabase(page);
  await loginAs(page);

  for (let attempt = 1; attempt <= 11; attempt += 1) {
    await page.locator("#post-excerpt").fill(`Post attempt ${attempt}.`);
    await page.locator("#post-submit").click();
    await expect(page.locator("#feed-status")).toContainText(
      attempt === 11 ? "limit for posts" : "Your post was shared.",
    );
    if (attempt < 11) await expect(page.locator("#post-submit")).toBeEnabled();
  }
});

test("likes a post and adds a comment", async ({ page }) => {
  await mockSupabase(page, { includeInteractionPost: true });
  await loginAs(page);
  const post = page.locator("#post-00000000-0000-4000-8000-000000000101");
  await expect(post).toBeVisible();
  await expect(post.locator(".post-meta")).toContainText("@e2e-author");

  await post.locator(".post-reaction-picker").hover();
  const likeOption = post.locator('.post-reaction-option[aria-label="Like"]');
  await expect(likeOption).toBeVisible();
  await likeOption.click();
  await expect(page.locator("#feed-status")).toContainText("Reaction updated.");

  await post.getByRole("button", { name: "Show 0 comments" }).click();
  await post.getByLabel("Write a reply to E2E fixture post").fill("A Playwright comment.");
  await post.getByRole("button", { name: "Reply" }).click();
  await expect(post.locator(".comment-body")).toContainText("A Playwright comment.");
});

test("keeps the feed available when the optional profile-handle RPC is missing", async ({ page }) => {
  await mockSupabase(page, { includeInteractionPost: true, failProfileHandles: true });
  await loginAs(page);

  await expect(page.locator("#post-00000000-0000-4000-8000-000000000101")).toBeVisible();
  await expect(page.locator("#feed-status")).toContainText("Showing 1 recent updates.");
  await expect(page.locator("#feed-retry")).toBeHidden();
});

test("shows a retry fallback when the feed RPC itself fails", async ({ page }) => {
  await mockSupabase(page, { failFeedLoad: true });
  await loginAs(page);

  await expect(page.locator("#feed-status")).toHaveText("Failed to load feed. Please retry.");
  await expect(page.locator("#feed-retry")).toBeVisible();
  await expect(page.locator("#feed-list .feed-loading")).toHaveCount(0);
});

test("shows the premium three-column timeline and mobile navigation drawer", async ({ page }) => {
  await mockSupabase(page, { includeInteractionPost: true });
  await loginAs(page);

  await expect(page.locator(".feed-sidebar-left")).toBeVisible();
  await expect(page.locator(".feed-sidebar-right")).toBeVisible();
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(247, 247, 245)");
  await expect(page.locator(".social-main")).toHaveCSS("border-radius", "24px");
  await expect(page.locator(".social-main")).not.toHaveCSS("box-shadow", "none");
  await expect(page.locator(".feed-sidebar-left")).toHaveCSS("border-radius", "24px");
  await expect(page.locator(".feed-sidebar-right")).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(page.locator(".feed-home-header")).toHaveCSS("backdrop-filter", "blur(16px)");
  await expect(page.locator("#feed-heading")).toHaveCSS("font-weight", "600");
  await expect(page.locator("#feed-type-toggle")).toBeVisible();
  await expect(page.locator("#feed-heading")).toHaveText("Home");
  await expect(page.locator("#feed-type-toggle button")).toHaveText(["For you", "Following"]);
  await expect(page.locator(".feed-sidebar-nav > a")).toHaveText([
    "Home", "Explore", "Reels", "Arcade", "Tea Room", "Notifications0", "Messages0", "Lists", "Bookmarks", "Profile0",
  ]);
  await expect(page.locator(".feed-more-panel a").filter({ hasText: "Tea Room" })).toHaveCount(0);
  const activeNavLink = page.locator(".feed-sidebar-nav > a[aria-current='page']");
  await expect(activeNavLink).toHaveCSS("background-color", "rgba(37, 99, 235, 0.1)");
  await expect(activeNavLink).toHaveCSS("font-size", "18px");
  await expect(activeNavLink).toHaveCSS("font-weight", "600");
  await expect(activeNavLink.locator("svg")).toHaveCSS("fill", "rgb(29, 78, 216)");
  const exploreNavLink = page.locator(".feed-sidebar-nav > a").filter({ hasText: "Explore" });
  await exploreNavLink.hover();
  await expect(exploreNavLink).toHaveCSS("background-color", "rgb(243, 244, 246)");
  await expect(page.locator("#notification-count-badge")).toHaveCSS("position", "absolute");
  await expect(page.locator("#notification-count-badge")).toHaveCSS("left", "32px");
  await expect(page.locator(".feed-sidebar-nav > a").filter({ hasText: "Drafts" })).toHaveCount(0);
  await expect(page.locator(".feed-composer")).not.toHaveCSS("box-shadow", "none");
  await expect(page.locator(".feed-composer")).toHaveCSS("border-radius", "24px");
  await expect(page.locator("#post-excerpt")).toHaveCSS("background-color", "rgb(242, 244, 247)");
  await expect(page.locator(".feed-sidebar-post")).toHaveCSS("border-radius", "9999px");
  await expect(page.locator(".feed-post").first()).toHaveCSS("border-radius", "24px");
  await expect(page.locator(".feed-bottom-nav")).toBeHidden();

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator(".feed-sidebar-left")).toBeHidden();
  await expect(page.locator(".feed-sidebar-right")).toBeHidden();
  await expect(page.locator(".feed-bottom-nav")).toBeVisible();
  await expect(page.locator(".feed-bottom-nav a")).toHaveCount(5);
  await expect(page.locator("#feed-heading")).toBeHidden();
  await expect(page.locator(".feed-home-star")).toBeHidden();
  await expect(page.locator(".feed-bottom-nav a[href='/tea-room']")).toContainText("Tea Room");
  await expect(page.locator(".feed-bottom-nav a").filter({ hasText: "Spaces" })).toHaveCount(0);
  await expect(page.locator("#feed-mobile-menu-button")).toBeVisible();
  await page.locator("#feed-mobile-menu-button").click();
  await expect(page.locator(".feed-sidebar-left")).toBeVisible();
  await page.locator(".feed-account-menu > summary").click();
  await expect(page.locator("#social-logout")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".feed-sidebar-left")).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("hides sidebar admin tools from regular users", async ({ page }) => {
  await mockSupabase(page, { role: "user" });
  await loginAs(page);
  await expect(page.locator("#feed-admin-tools")).toBeHidden();
});

test("shows sidebar admin tools to administrators", async ({ page }) => {
  await mockSupabase(page, { role: "admin" });
  await loginAs(page, "admin");
  await page.locator("#feed-more-menu > summary").click();
  await expect(page.locator("#feed-admin-tools")).toBeVisible();
});
