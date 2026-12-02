import { expect, test } from "@playwright/test";
import { loginAs, mockSupabase } from "./helpers/mock-supabase";

test("plays portrait reels full-screen, toggles sound, and pauses off-screen", async ({ page }) => {
  await mockSupabase(page);
  await page.addInitScript(() => {
    HTMLMediaElement.prototype.play = function () {
      Object.defineProperty(this, "paused", { configurable: true, value: false });
      this.dataset.testPlayCount = String(Number(this.dataset.testPlayCount ?? 0) + 1);
      this.dispatchEvent(new Event("playing"));
      return Promise.resolve();
    };
    HTMLMediaElement.prototype.pause = function () {
      Object.defineProperty(this, "paused", { configurable: true, value: true });
      this.dataset.testPauseCount = String(Number(this.dataset.testPauseCount ?? 0) + 1);
    };
  });
  await loginAs(page);

  const authorId = "00000000-0000-4000-8000-000000000101";
  const makeReel = (postId: string) => ({
    post_id: postId,
    author_id: authorId,
    author_name: "Reel Creator",
    author_username: "reel_creator",
    author_avatar_url: "https://cdn.example.test/avatar.webp",
    title: "A day outside",
    excerpt: "A sunny moment with friends.",
    video_url: `${authorId}/${postId}.mp4`,
    thumbnail_url: `${authorId}/${postId}.jpg`,
    duration_seconds: 12,
    width: 720,
    height: 1280,
    created_at: "2026-12-01T10:00:00.000Z",
  });
  await page.route("**/rest/v1/rpc/get_social_reels", async (route) => {
    if (route.request().method() === "OPTIONS") {
      await route.fulfill({
        status: 204,
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-headers": "*",
          "access-control-allow-methods": "POST, OPTIONS",
        },
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "access-control-allow-origin": "*" },
      body: JSON.stringify([makeReel("00000000-0000-4000-8000-000000000201"), makeReel("00000000-0000-4000-8000-000000000202")]),
    });
  });
  await page.route("**/storage/v1/object/sign/**", async (route) => {
    if (route.request().method() === "OPTIONS") {
      await route.fulfill({
        status: 204,
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-headers": "*",
          "access-control-allow-methods": "POST, OPTIONS",
        },
      });
      return;
    }
    const isVideo = new URL(route.request().url()).pathname.includes("/post-videos/");
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "access-control-allow-origin": "*" },
      body: JSON.stringify([
        { signedURL: isVideo ? "data:video/mp4;base64,AAAA" : "data:image/jpeg;base64,AAAA" },
        { signedURL: isVideo ? "data:video/mp4;base64,AAAA" : "data:image/jpeg;base64,AAAA" },
      ]),
    });
  });

  await page.goto("/reels");
  await expect(page.locator(".reel-item")).toHaveCount(2);
  await expect(page.locator(".reel-author").first()).toHaveText("@reel_creator");
  await expect(page.locator(".reel-overlay p").first()).toHaveText("A sunny moment with friends.");
  await expect(page.locator(".reel-author-avatar img").first()).toHaveAttribute(
    "src",
    "https://cdn.example.test/avatar.webp",
  );
  await expect(page.locator(".reels-main")).toHaveCSS("width", "1280px");
  await expect(page.locator(".reel-video").first()).toHaveCSS("object-fit", "cover");

  const firstReel = page.locator(".reel-item").first();
  await expect.poll(() => firstReel.locator("video").getAttribute("data-test-play-count")).not.toBeNull();
  await firstReel.getByRole("button", { name: "Unmute video" }).click();
  await expect(firstReel.getByRole("button", { name: "Mute video" })).toBeVisible();
  await firstReel.getByRole("button", { name: "Mute video" }).click();
  await expect(firstReel.getByRole("button", { name: "Unmute video" })).toBeVisible();

  await page.locator("#reels-list").evaluate((list) => {
    list.scrollTop = list.clientHeight;
  });
  await expect.poll(() => firstReel.locator("video").getAttribute("data-test-pause-count")).not.toBeNull();
  await expect.poll(() => page.locator(".reel-item").nth(1).locator("video").getAttribute("data-test-play-count"))
    .not.toBeNull();
});
