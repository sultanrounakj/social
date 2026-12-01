import type { SupabaseClient } from "@supabase/supabase-js";

export const POST_VIDEO_BUCKET = "post-videos";
export const POST_VIDEO_THUMBNAIL_BUCKET = "post-video-thumbnails";
export const POST_VIDEO_MAX_BYTES = 50 * 1024 * 1024;
export const POST_VIDEO_MAX_DURATION_SECONDS = 90;
export const POST_VIDEO_EXTENSIONS: Readonly<Record<string, string>> = Object.freeze({
  "video/mp4": "mp4",
  "video/webm": "webm",
});

export interface PostVideoMedia {
  post_id: string;
  url: string;
  thumbnail_url: string;
  duration_seconds: number;
  width: number;
  height: number;
}

export interface SignedPostVideoMedia extends PostVideoMedia {
  video_src: string;
  thumbnail_src: string;
}

export const isPostVideoMedia = (value: unknown): value is PostVideoMedia => {
  if (typeof value !== "object" || value === null) return false;
  const video = value as Record<string, unknown>;
  return typeof video.post_id === "string"
    && typeof video.url === "string"
    && typeof video.thumbnail_url === "string"
    && typeof video.duration_seconds === "number"
    && Number.isFinite(video.duration_seconds)
    && video.duration_seconds > 0
    && video.duration_seconds <= POST_VIDEO_MAX_DURATION_SECONDS
    && typeof video.width === "number"
    && Number.isInteger(video.width)
    && video.width > 0
    && video.width <= 8192
    && typeof video.height === "number"
    && Number.isInteger(video.height)
    && video.height > 0
    && video.height <= 8192;
};

export const inspectVideoAndMakeThumbnail = async (file: File) => {
  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.preload = "metadata";
  video.muted = true;
  video.playsInline = true;
  video.src = objectUrl;

  const waitForVideoEvent = (eventName: "loadedmetadata" | "loadeddata" | "seeked") =>
    new Promise<void>((resolve, reject) => {
      const timeoutId = window.setTimeout(() => {
        cleanup();
        reject(new Error("The video could not be inspected. Try another MP4 or WebM file."));
      }, 10_000);
      const cleanup = () => {
        window.clearTimeout(timeoutId);
        video.removeEventListener(eventName, handleEvent);
        video.removeEventListener("error", handleError);
      };
      const handleEvent = () => {
        cleanup();
        resolve();
      };
      const handleError = () => {
        cleanup();
        reject(new Error("The video could not be decoded. Try another MP4 or WebM file."));
      };
      video.addEventListener(eventName, handleEvent, { once: true });
      video.addEventListener("error", handleError, { once: true });
    });

  try {
    await waitForVideoEvent("loadedmetadata");
    const durationSeconds = video.duration;
    const width = video.videoWidth;
    const height = video.videoHeight;
    if (
      !Number.isFinite(durationSeconds)
      || durationSeconds <= 0
      || durationSeconds > POST_VIDEO_MAX_DURATION_SECONDS
      || width < 1
      || height < 1
      || width > 8192
      || height > 8192
    ) {
      throw new Error("Choose a video no longer than 90 seconds with valid dimensions.");
    }

    if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
      await waitForVideoEvent("loadeddata");
    }
    const seekComplete = waitForVideoEvent("seeked");
    video.currentTime = Math.min(0.1, durationSeconds / 2);
    await seekComplete;

    const scale = Math.min(1, 640 / Math.max(width, height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("A video thumbnail could not be generated in this browser.");
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    const thumbnailBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error("A video thumbnail could not be generated in this browser."));
      }, "image/jpeg", 0.82);
    });

    return {
      durationSeconds,
      width,
      height,
      thumbnail: new File([thumbnailBlob], "thumbnail.jpg", { type: "image/jpeg" }),
    };
  } finally {
    video.pause();
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(objectUrl);
  }
};

export const uploadStorageObjectWithProgress = (
  client: SupabaseClient,
  accessToken: string,
  bucket: string,
  path: string,
  file: File,
  onProgress: (loaded: number, total: number) => void,
) =>
  new Promise<void>((resolve, reject) => {
    const encodedPath = path.split("/").map(encodeURIComponent).join("/");
    const url = `${client.supabaseUrl.replace(/\/$/, "")}/storage/v1/object/${encodeURIComponent(bucket)}/${encodedPath}`;
    const request = new XMLHttpRequest();
    request.open("POST", url);
    request.setRequestHeader("apikey", client.supabaseKey);
    request.setRequestHeader("Authorization", `Bearer ${accessToken}`);
    request.setRequestHeader("Content-Type", file.type);
    request.setRequestHeader("cache-control", "3600");
    request.setRequestHeader("x-upsert", "false");
    request.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable) onProgress(event.loaded, event.total);
    });
    request.addEventListener("load", () => {
      if (request.status >= 200 && request.status < 300) {
        resolve();
        return;
      }

      let message = `Storage upload failed (${request.status}).`;
      try {
        const response: unknown = JSON.parse(request.responseText);
        if (
          typeof response === "object"
          && response !== null
          && "message" in response
          && typeof response.message === "string"
        ) {
          message = response.message;
        }
      } catch {
        message = `Storage upload failed (${request.status}); the server response was unreadable.`;
      }
      reject(new Error(message));
    });
    request.addEventListener("error", () => reject(new Error("The storage upload failed due to a network error.")));
    request.addEventListener("abort", () => reject(new Error("The storage upload was cancelled.")));
    request.send(file);
  });

export const signPostVideoMediaBatch = async <T extends PostVideoMedia>(
  client: SupabaseClient,
  media: T[],
): Promise<Array<(T & { video_src: string; thumbnail_src: string }) | null>> => {
  if (!media.length) return [];
  const [videoResult, thumbnailResult] = await Promise.all([
    client.storage.from(POST_VIDEO_BUCKET).createSignedUrls(media.map((item) => item.url), 1800),
    client.storage
      .from(POST_VIDEO_THUMBNAIL_BUCKET)
      .createSignedUrls(media.map((item) => item.thumbnail_url), 1800),
  ]);
  if (videoResult.error) throw videoResult.error;
  if (thumbnailResult.error) throw thumbnailResult.error;
  if (
    !Array.isArray(videoResult.data)
    || videoResult.data.length !== media.length
    || !Array.isArray(thumbnailResult.data)
    || thumbnailResult.data.length !== media.length
  ) throw new Error("Secure video links were not returned.");

  return media.map((item, index) => {
    const videoEntry = videoResult.data[index];
    const thumbnailEntry = thumbnailResult.data[index];
    const videoUrl = videoEntry?.signedUrl ?? videoEntry?.signedURL;
    const thumbnailUrl = thumbnailEntry?.signedUrl ?? thumbnailEntry?.signedURL;
    if (videoEntry?.error || thumbnailEntry?.error || !videoUrl || !thumbnailUrl) {
      return null;
    }
    return { ...item, video_src: videoUrl, thumbnail_src: thumbnailUrl };
  });
};
