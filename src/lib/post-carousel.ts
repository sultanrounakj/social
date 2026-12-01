export interface PostCarouselSlide {
  element: HTMLElement;
  onShow?: () => void;
}

export const createPostCarousel = (
  slides: PostCarouselSlide[],
  label: string,
): HTMLDivElement => {
  const carousel = document.createElement("div");
  carousel.className = "post-carousel";
  carousel.setAttribute("role", "group");
  carousel.setAttribute("aria-label", label);
  carousel.setAttribute("aria-roledescription", "carousel");

  const track = document.createElement("div");
  track.className = "post-carousel-track";
  track.tabIndex = 0;
  track.setAttribute("role", "list");

  slides.forEach(({ element }, index) => {
    element.classList.add("post-carousel-slide");
    element.setAttribute("role", "listitem");
    element.setAttribute("aria-roledescription", "slide");
    element.setAttribute("aria-label", `Image ${index + 1} of ${slides.length}`);
    track.append(element);
  });

  if (slides.length < 2) {
    carousel.append(track);
    slides[0]?.onShow?.();
    return carousel;
  }

  const previous = document.createElement("button");
  previous.className = "post-carousel-arrow post-carousel-previous";
  previous.type = "button";
  previous.textContent = "‹";
  previous.setAttribute("aria-label", "Show previous image");

  const next = document.createElement("button");
  next.className = "post-carousel-arrow post-carousel-next";
  next.type = "button";
  next.textContent = "›";
  next.setAttribute("aria-label", "Show next image");

  const indicator = document.createElement("span");
  indicator.className = "post-carousel-indicator";
  indicator.setAttribute("aria-live", "polite");

  let activeIndex = -1;
  const setActiveIndex = (index: number) => {
    const nextIndex = Math.max(0, Math.min(slides.length - 1, index));
    if (activeIndex === nextIndex) return;
    activeIndex = nextIndex;
    indicator.textContent = `${activeIndex + 1} / ${slides.length}`;
    previous.disabled = activeIndex === 0;
    next.disabled = activeIndex === slides.length - 1;
    slides[activeIndex]?.onShow?.();
  };
  const scrollTo = (index: number) => {
    track.scrollTo({ left: index * track.clientWidth, behavior: "smooth" });
  };

  previous.addEventListener("click", () => scrollTo(activeIndex - 1));
  next.addEventListener("click", () => scrollTo(activeIndex + 1));
  track.addEventListener("scroll", () => {
    if (!track.clientWidth) return;
    setActiveIndex(Math.round(track.scrollLeft / track.clientWidth));
  }, { passive: true });

  carousel.append(track, previous, next, indicator);
  setActiveIndex(0);
  return carousel;
};
