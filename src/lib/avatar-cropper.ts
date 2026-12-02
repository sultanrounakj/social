import Cropper from "cropperjs";
import "cropperjs/dist/cropper.css";

const supportedTypes = new Set(["image/jpeg", "image/png", "image/webp"]);

export interface AvatarCropSession {
  cropToWebP(): Promise<Blob>;
  zoomIn(): void;
  zoomOut(): void;
  destroy(): void;
}

export async function createAvatarCropSession(
  image: HTMLImageElement,
  file: File,
): Promise<AvatarCropSession> {
  if (!supportedTypes.has(file.type)) {
    throw new Error("Choose a JPEG, PNG, or WebP image.");
  }
  if (file.size < 1 || file.size > 10 * 1024 * 1024) {
    throw new Error("Choose an image smaller than 10 MB.");
  }

  const objectUrl = URL.createObjectURL(file);
  image.alt = "Adjust your profile picture";
  image.src = objectUrl;

  let cropper: Cropper | null = null;
  try {
    await image.decode();
    await new Promise<void>((resolve) => {
      cropper = new Cropper(image, {
        aspectRatio: 1,
        autoCropArea: 1,
        background: false,
        center: false,
        checkOrientation: true,
        cropBoxMovable: false,
        cropBoxResizable: false,
        dragMode: "move",
        guides: false,
        highlight: false,
        responsive: true,
        toggleDragModeOnDblclick: false,
        viewMode: 1,
        wheelZoomRatio: 0.1,
        zoomOnWheel: true,
        ready: () => resolve(),
      });
    });
  } catch {
    cropper?.destroy();
    URL.revokeObjectURL(objectUrl);
    image.removeAttribute("src");
    throw new Error("That image could not be opened. Try another image.");
  }

  const activeCropper = cropper;
  if (!activeCropper) {
    URL.revokeObjectURL(objectUrl);
    throw new Error("The image cropper could not be initialized.");
  }

  return {
    async cropToWebP() {
      const canvas = activeCropper.getCroppedCanvas({
        width: 400,
        height: 400,
        imageSmoothingEnabled: true,
        imageSmoothingQuality: "high",
      });
      if (!canvas) throw new Error("The selected area could not be cropped.");
      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (converted) => converted
            ? resolve(converted)
            : reject(new Error("The profile picture could not be converted to WebP.")),
          "image/webp",
          0.86,
        );
      });
      if (blob.type !== "image/webp") {
        throw new Error("This browser could not convert the profile picture to WebP.");
      }
      if (blob.size > 2 * 1024 * 1024) {
        throw new Error("The cropped profile picture exceeds the 2 MB limit.");
      }
      return blob;
    },
    zoomIn() {
      activeCropper.zoom(0.1);
    },
    zoomOut() {
      activeCropper.zoom(-0.1);
    },
    destroy() {
      activeCropper.destroy();
      URL.revokeObjectURL(objectUrl);
      image.removeAttribute("src");
    },
  };
}
