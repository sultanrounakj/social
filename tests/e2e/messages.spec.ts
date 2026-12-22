import { expect, test, type Page } from "@playwright/test";
import { loginAs, mockSupabase } from "./helpers/mock-supabase";

const mockVoiceNotePlayback = async (page: Page) => {
  await page.addInitScript(() => {
    class FakeMediaRecorder {
      state = "inactive";
      mimeType = "audio/webm;codecs=opus";
      ondataavailable: ((event: BlobEvent) => void) | null = null;
      onstop: (() => void) | null = null;

      static isTypeSupported() {
        return true;
      }

      start() {
        this.state = "recording";
      }

      stop() {
        this.state = "inactive";
        this.ondataavailable?.({
          data: new Blob(["voice note"], { type: this.mimeType }),
        } as BlobEvent);
        this.onstop?.();
      }
    }

    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: async () => new MediaStream() },
    });
    Object.defineProperty(window, "MediaRecorder", {
      configurable: true,
      value: FakeMediaRecorder,
    });
    Object.defineProperty(HTMLMediaElement.prototype, "play", {
      configurable: true,
      value: function (this: HTMLMediaElement) {
        this.dispatchEvent(new Event("play"));
        return Promise.resolve();
      },
    });
  });
};

test("shows the empty inbox when no conversations are returned", async ({ page }) => {
  await mockSupabase(page);
  await loginAs(page);
  await page.goto("/messages");

  await expect(page.locator(".conversation-item")).toHaveCount(0);
  await expect(page.locator(".conversation-list")).toContainText("No inbox conversations yet.");
});

test("filters conversations and keeps the split chat responsive", async ({ page }) => {
  await mockSupabase(page, { includeMessageConversations: true });
  await loginAs(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/messages");

  await expect(page.locator(".conversation-item")).toHaveCount(2);
  await expect(page.locator(".conversation-unread")).toHaveText("2");
  await page.getByRole("button", { name: /Mira Chen/ }).click();
  await expect(page.locator('.chat-message[data-own="false"]')).toHaveCSS("background-color", "rgb(242, 242, 247)");
  await expect(page.locator('.chat-message[data-own="true"]')).toHaveCSS("background-color", "rgb(91, 94, 244)");
  await page.getByRole("button", { name: "Back to messages" }).click();

  const search = page.getByRole("searchbox", { name: "Search conversations" });
  await search.fill("mira");
  await expect(page.locator(".conversation-item")).toHaveCount(1);
  await expect(page.locator(".conversation-item")).toContainText("Mira Chen");

  await search.fill("project update");
  await expect(page.locator(".conversation-item")).toHaveCount(1);
  await expect(page.locator(".conversation-item")).toContainText("Tomas Rivera");

  await search.fill("no matching conversation");
  await expect(page.locator(".conversation-list")).toContainText("No conversations match your search.");

  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await expect(page.locator(".feed-bottom-nav")).toBeVisible();
});

test("switches between the mobile inbox and compact chat view", async ({ page }) => {
  await mockSupabase(page, { includeMessageConversations: true });
  await loginAs(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/messages");

  await expect(page.locator("#messages-heading")).toHaveText("Messages");
  await expect(page.locator(".conversation-sidebar")).toBeVisible();
  await expect(page.locator("#chat-panel")).toBeHidden();
  await page.getByRole("button", { name: /Mira Chen/ }).click();

  await expect(page.locator("body")).toHaveClass(/messages-chat-active/);
  await expect(page.locator(".conversation-sidebar")).toBeHidden();
  await expect(page.locator("#chat-panel")).toBeVisible();
  await expect(page.locator("#chat-name")).toHaveText("Mira Chen");
  await expect(page.locator(".message-day-separator")).toHaveCount(1);
  await expect(page.locator(".chat-message time")).toHaveCount(0);
  await expect(page.locator(".message-file-picker")).toHaveCount(0);
  await expect(page.locator(".vanish-disclaimer")).toHaveCount(0);
  await expect(page.locator(".message-form-footer")).toHaveCount(0);

  await page.getByRole("button", { name: "Back to messages" }).click();
  await expect(page.locator("body")).not.toHaveClass(/messages-chat-active/);
  await expect(page.locator(".conversation-sidebar")).toBeVisible();
});

test("sends a DM optimistically once and resets the composer", async ({ page }) => {
  const state = await mockSupabase(page, {
    includeMessageConversations: true,
    delaySendMessageMs: 200,
  });
  await loginAs(page);
  await page.goto("/messages");
  await page.getByRole("button", { name: /Mira Chen/ }).click();

  const sendButton = page.locator("#send-message");
  const messageBody = page.locator("#message-body");
  await expect(sendButton).toHaveAttribute("data-mode", "record");
  await expect(sendButton).toBeEnabled();
  await messageBody.fill("A new DM");
  await expect(sendButton).toBeEnabled();
  await page.locator("#message-form").evaluate((form: HTMLFormElement) => {
    form.requestSubmit();
    form.requestSubmit();
  });

  const optimisticMessage = page.locator(
    '.chat-message[data-optimistic="true"][data-status="sending"]',
  );
  await expect(optimisticMessage).toContainText("A new DM");
  await expect(optimisticMessage).toContainText("Sending…");
  await expect.poll(() => state.sendMessageCount).toBe(1);
  await expect(messageBody).toHaveValue("");
  await expect(sendButton).toHaveAttribute("data-mode", "record");
  await expect(sendButton).toBeEnabled();
  await expect(page.locator(".chat-message").filter({ hasText: "A new DM" })).toBeVisible();
});

test("sends on desktop Enter, allows Shift+Enter, and ignores empty or composing drafts", async ({ page }) => {
  const state = await mockSupabase(page, {
    includeMessageConversations: true,
    delaySendMessageMs: 300,
  });
  await loginAs(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/messages");
  await page.getByRole("button", { name: /Mira Chen/ }).click();

  const messageBody = page.locator("#message-body");
  const sendButton = page.locator("#send-message");
  await expect.poll(() =>
    page.evaluate(() => navigator.maxTouchPoints === 0 || window.matchMedia("(pointer: fine)").matches),
  ).toBe(true);

  await messageBody.press("Enter");
  await expect.poll(() => state.sendMessageCount).toBe(0);
  await messageBody.fill("line 1");
  await messageBody.press("Shift+Enter");
  await messageBody.pressSequentially("line 2");
  await expect(messageBody).toHaveValue("line 1\nline 2");
  await messageBody.press("Enter");
  await expect.poll(() => state.sendMessageCount).toBe(1);
  await expect(messageBody).toHaveValue("");

  await messageBody.fill("send once");
  await messageBody.press("Enter");
  await expect(page.locator('.chat-message[data-status="sending"]')).toContainText("send once");
  await expect.poll(() => state.sendMessageCount).toBe(2);
  await messageBody.fill("must not send twice");
  await messageBody.press("Enter");
  await expect.poll(() => state.sendMessageCount).toBe(2);
  await expect(
    page.locator('.chat-message[data-optimistic="true"]').filter({ hasText: "must not send twice" }),
  ).toHaveCount(0);
  await expect(sendButton).toBeEnabled();
  await expect(messageBody).toHaveValue("must not send twice");

  await messageBody.fill("namaste");
  const composingEventWasPrevented = await messageBody.evaluate((textarea: HTMLTextAreaElement) => {
    const event = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
      isComposing: true,
    });
    textarea.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(composingEventWasPrevented).toBe(false);
  await expect.poll(() => state.sendMessageCount).toBe(2);
  await expect(messageBody).toHaveValue("namaste");

  await messageBody.fill("🔥");
  await messageBody.press("Enter");
  await expect.poll(() => state.sendMessageCount).toBe(3);
  await expect(messageBody).toHaveValue("");
});

test("keeps Enter as a newline on a coarse-pointer touch device", async ({ page }) => {
  const state = await mockSupabase(page, { includeMessageConversations: true });
  await loginAs(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/messages");
  await page.getByRole("button", { name: /Mira Chen/ }).click();
  await page.evaluate(() => {
    Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: 5 });
    const nativeMatchMedia = window.matchMedia.bind(window);
    window.matchMedia = (query: string) => {
      if (query === "(pointer: fine)") {
        return new Proxy(nativeMatchMedia(query), {
          get(target, property) {
            return property === "matches" ? false : Reflect.get(target, property, target);
          },
        });
      }
      return nativeMatchMedia(query);
    };
  });

  const messageBody = page.locator("#message-body");
  await messageBody.fill("mobile draft");
  await messageBody.press("Enter");
  await expect(messageBody).toHaveValue("mobile draft\n");
  await expect.poll(() => state.sendMessageCount).toBe(0);
});

test("keeps a failed DM draft and retries after a network error", async ({ page }) => {
  const state = await mockSupabase(page, {
    includeMessageConversations: true,
    failFirstSendMessage: "network",
  });
  await loginAs(page);
  await page.goto("/messages");
  await page.getByRole("button", { name: /Mira Chen/ }).click();

  const messageBody = page.locator("#message-body");
  const sendButton = page.locator("#send-message");
  await messageBody.fill("Retry this DM");
  await sendButton.click();

  await expect(page.locator("#messages-status")).toContainText("Message failed to send.");
  await expect(messageBody).toHaveValue("Retry this DM");
  await expect(sendButton).toBeEnabled();
  const failedMessage = page.locator('.chat-message[data-status="failed"]');
  await expect(failedMessage).toContainText("Retry this DM");
  await failedMessage.getByRole("button", { name: "Retry" }).click();

  await expect.poll(() => state.sendMessageCount).toBe(2);
  await expect(messageBody).toHaveValue("");
  await expect(page.locator(".chat-message").filter({ hasText: "Retry this DM" })).toBeVisible();
});

test("shows the Edge Function error when a DM is rejected", async ({ page }) => {
  const state = await mockSupabase(page, {
    includeMessageConversations: true,
    failFirstSendMessage: "server",
    sendMessageError: "This message was rejected by the server.",
  });
  await loginAs(page);
  await page.goto("/messages");
  await page.getByRole("button", { name: /Mira Chen/ }).click();
  await page.locator("#message-body").fill("Please show the backend error");
  await page.locator("#send-message").click();

  await expect(page.locator("#messages-status")).toContainText(
    "This message was rejected by the server.",
  );
  await expect(page.locator("#message-body")).toHaveValue("Please show the backend error");
  await expect(page.locator("#send-message")).toBeEnabled();
  expect(state.sendMessageCount).toBe(1);
});

test("prepares an anonymous Tea Room spill as a reviewable DM draft", async ({ page }) => {
  await mockSupabase(page, { includeMessageConversations: true });
  await loginAs(page);
  await page.evaluate(() => {
    sessionStorage.setItem(
      "tejoc:tea-room-share",
      "#CollegeLife\nI miss the people I met in my first year.",
    );
  });
  await page.goto("/messages?spill=1");

  await expect(page.locator("#messages-status")).toContainText(
    "Choose a conversation to prepare this anonymous confession",
  );
  await page.getByRole("button", { name: /Mira Chen/ }).click();
  await expect(page.locator("#message-body")).toHaveValue(
    /Anonymous Tea Room confession:\n#CollegeLife\nI miss the people I met in my first year\./,
  );
  await expect(page.locator("#messages-live-status")).toContainText(
    "Review it before sending",
  );
  expect(await page.evaluate(() => sessionStorage.getItem("tejoc:tea-room-share"))).toBeNull();
});

test("protects Secret Vault media behind the four-digit PIN", async ({ page }) => {
  const state = await mockSupabase(page, { includeMessageConversations: true });
  await loginAs(page);
  await page.goto("/messages");
  await page.getByRole("tab", { name: "Secret Vault" }).click();

  await expect(page.getByLabel("Four-digit Vault PIN")).toBeVisible();
  await expect(page.locator("#vault-pin-submit")).toHaveText("Set PIN and unlock");
  await page.getByLabel("Four-digit Vault PIN").fill("1234");
  await page.locator("#vault-pin-submit").click();
  await expect(page.locator(".vault-empty")).toContainText("Your Vault is empty");
  await expect(page.locator("#vault-status")).toContainText("Vault unlocked");

  await page.getByRole("tab", { name: "Inbox" }).click();
  await page.getByRole("tab", { name: "Secret Vault" }).click();
  await expect(page.locator("#vault-pin-submit")).toHaveText("Unlock vault");
  await page.getByLabel("Four-digit Vault PIN").fill("9999");
  await page.locator("#vault-pin-submit").click();
  await expect(page.locator("#vault-status")).toContainText("Vault PIN is incorrect.");

  await page.getByRole("tab", { name: "Inbox" }).click();
  await page.getByRole("button", { name: /Mira Chen/ }).click();
  await page.locator("#message-media").setInputFiles({
    name: "private-photo.png",
    mimeType: "image/png",
    buffer: Buffer.from("vault fixture"),
  });
  await page.locator("#send-to-vault").click();
  await page.locator("#send-message").click();
  await expect.poll(() => state.vaultUploadCount).toBe(1);
});

test("opens vanish media for ten seconds and reports PrintScreen best-effort", async ({ page }) => {
  const state = await mockSupabase(page, {
    includeMessageConversations: true,
    includeVanishMessage: true,
  });
  await loginAs(page);
  await page.goto("/messages");
  await page.getByRole("button", { name: /Mira Chen/ }).click();

  const openButton = page.getByRole("button", { name: /Open vanish media/ });
  await openButton.click();
  await expect(page.locator(".vanish-media-content")).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent("keyup", { key: "PrintScreen" })));
  await expect(page.locator(".vanish-expired")).toContainText("This vanish media has expired.");
  await expect.poll(() => state.screenshotAlertCount).toBe(1);
});

test("automatically removes opened vanish media after ten seconds", async ({ page }) => {
  await page.clock.install();
  await mockSupabase(page, {
    includeMessageConversations: true,
    includeVanishMessage: true,
  });
  await loginAs(page);
  await page.goto("/messages");
  await page.getByRole("button", { name: /Mira Chen/ }).click();
  await page.getByRole("button", { name: /Open vanish media/ }).click();
  await expect(page.locator(".vanish-media-content")).toBeVisible();
  await page.clock.fastForward(10_000);
  await expect(page.locator(".vanish-expired")).toContainText("This vanish media has expired.");
});

test("records and sends a vanish voice note", async ({ page }) => {
  const state = await mockSupabase(page, { includeMessageConversations: true });
  await mockVoiceNotePlayback(page);
  await loginAs(page);
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto("/messages");
  await page.getByRole("button", { name: /Mira Chen/ }).click();

  await expect(page.locator(".message-composer-pill > #message-body")).toBeVisible();
  await expect(page.locator("#vanish-mode-toggle")).toHaveAttribute(
    "title",
    /Vanish mode/,
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.locator("#voice-note-record").click();
  await expect(page.locator("#voice-note-status")).toContainText("Recording");
  await page.locator("#voice-note-record").click();
  await expect(page.locator("#voice-note-preview")).toBeVisible();
  await page.locator("#vanish-mode-toggle").click();
  await page.getByRole("button", { name: "Send vanish voice note" }).click();

  await expect.poll(() => state.voiceNoteUploadCount).toBe(1);
  expect(state.lastVoiceNoteVanish).toBe(true);
});

test("discards a voice recording when switching conversations", async ({ page }) => {
  const state = await mockSupabase(page, { includeMessageConversations: true });
  await mockVoiceNotePlayback(page);
  await loginAs(page);
  await page.goto("/messages");
  await page.getByRole("button", { name: /Mira Chen/ }).click();

  await page.locator("#voice-note-record").click();
  await expect(page.locator("#voice-note-status")).toContainText("Recording");
  await page.getByRole("button", { name: /Tomas Rivera/ }).click();

  await expect(page.locator("#chat-name")).toHaveText("Tomas Rivera");
  await expect(page.locator("#voice-note-preview")).toBeHidden();
  expect(state.voiceNoteUploadCount).toBe(0);
});

test("plays and expires a vanish voice note when playback ends", async ({ page }) => {
  const state = await mockSupabase(page, {
    includeMessageConversations: true,
    includeVanishVoiceNote: true,
  });
  await mockVoiceNotePlayback(page);
  await loginAs(page);
  await page.goto("/messages");
  await page.getByRole("button", { name: /Mira Chen/ }).click();

  await page.getByRole("button", { name: /Tap to listen/ }).click();
  await expect(page.locator(".dm-voice-player[data-playing='true']")).toBeVisible();
  await page.locator(".dm-voice-player audio").evaluate((audio) => {
    audio.dispatchEvent(new Event("ended"));
  });
  await expect(page.locator(".vanish-expired")).toContainText("This vanish voice note has expired.");
  await expect.poll(() => state.vanishVoiceNoteExpiryCount).toBe(1);
});
