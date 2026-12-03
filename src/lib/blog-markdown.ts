import { marked, Renderer } from "marked";

const escapeHtml = (value: string) => value
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;")
  .replaceAll("'", "&#39;");

export const renderBlogMarkdown = async (markdown: string) => {
  const renderer = new Renderer();
  renderer.html = ({ text }) => escapeHtml(text);
  return await marked.parse(markdown, { renderer });
};
