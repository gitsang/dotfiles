import { memo, useMemo } from "react";
import { marked } from "marked";
import DOMPurify from "dompurify";

marked.setOptions({ gfm: true, breaks: true });

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function hardenLinks(html: string): string {
  const template = document.createElement("template");
  template.innerHTML = html;
  for (const anchor of Array.from(template.content.querySelectorAll("a"))) {
    anchor.setAttribute("target", "_blank");
    anchor.setAttribute("rel", "noopener noreferrer");
  }
  return template.innerHTML;
}

/** Markdown -> sanitized HTML. Raw HTML in the source is sanitized by DOMPurify. */
export function renderMarkdown(source: string): string {
  let html: string;
  try {
    const parsed = marked.parse(source, { async: false, gfm: true, breaks: true });
    html = typeof parsed === "string" ? parsed : escapeHtml(source);
  } catch {
    html = `<p>${escapeHtml(source)}</p>`;
  }
  const clean = DOMPurify.sanitize(html, { USE_PROFILES: { html: true } });
  return hardenLinks(typeof clean === "string" ? clean : "");
}

export const Markdown = memo(function Markdown({ text, className }: { text: string; className?: string }) {
  const html = useMemo(() => renderMarkdown(text), [text]);
  return (
    <div
      className={`markdown${className ? ` ${className}` : ""}`}
      // Sanitized above with DOMPurify; links are hardened with target/rel.
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
});
