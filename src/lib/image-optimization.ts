const MAX_OPTIMIZED_IMAGE_BYTES = 5 * 1024 * 1024;
const WEBP_QUALITIES = [0.8, 0.7, 0.6, 0.5, 0.4] as const;

const canvasBlob = (canvas: HTMLCanvasElement, quality: number) =>
  new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("This browser could not convert the image to WebP."));
    }, "image/webp", quality);
  });

export async function optimizeImage(
  file: File,
  maxWidth: number,
  maxHeight: number,
): Promise<File> {
  if (!Number.isFinite(maxWidth) || !Number.isFinite(maxHeight) || maxWidth <= 0 || maxHeight <= 0) {
    throw new Error("Image dimensions must be positive numbers.");
  }
  if (!file.type.startsWith("image/") || file.size === 0) {
    throw new Error("Choose a valid image file.");
  }

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("This image could not be opened. Try another image file.");
  }

  try {
    const scale = Math.min(1, maxWidth / bitmap.width, maxHeight / bitmap.height);
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Image optimization is unavailable in this browser.");

    context.drawImage(bitmap, 0, 0, width, height);
    let optimizedBlob: Blob | null = null;
    for (const quality of WEBP_QUALITIES) {
      const blob = await canvasBlob(canvas, quality);
      if (blob.type !== "image/webp") {
        throw new Error("This browser does not support WebP image conversion.");
      }
      optimizedBlob = blob;
      if (blob.size <= MAX_OPTIMIZED_IMAGE_BYTES) break;
    }

    if (!optimizedBlob || optimizedBlob.size > MAX_OPTIMIZED_IMAGE_BYTES) {
      throw new Error("This image is still larger than 5 MB after optimization.");
    }

    const baseName = file.name.replace(/\.[^.]+$/, "") || "image";
    return new File([optimizedBlob], `${baseName}.webp`, {
      type: "image/webp",
      lastModified: file.lastModified,
    });
  } finally {
    bitmap.close();
  }
}
