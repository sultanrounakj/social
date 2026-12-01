const HASHTAG_PATTERN = /#([a-zA-Z0-9_]{1,50})/g;

export const appendHashtagLinks = (element: HTMLElement, text: string) => {
  let cursor = 0;
  for (const match of text.matchAll(HASHTAG_PATTERN)) {
    const index = match.index;
    const tag = match[1];
    if (index === undefined || !tag) continue;

    element.append(document.createTextNode(text.slice(cursor, index)));
    const link = document.createElement("a");
    link.className = "hashtag-link";
    link.href = `/hashtag/${encodeURIComponent(tag.toLowerCase())}`;
    link.textContent = match[0];
    element.append(link);
    cursor = index + match[0].length;
  }
  element.append(document.createTextNode(text.slice(cursor)));
};
