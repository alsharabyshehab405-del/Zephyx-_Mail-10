// HTML helpers for the compose editor (contenteditable). Kept free of React so they can be tested in a real browser.
//
// Why this exists: the editor used to do `editor.innerHTML = asEditorHtml(text)` where asEditorHtml() trusted any
// text that merely *looked* like HTML. Reply/forward bodies are built from the received message (sender-controlled
// subject, display name and plain-text body), so a message containing e.g. an <img onerror> tag executed script in
// the app origin when the recipient pressed Reply. stripHtml() had the same problem: assigning innerHTML to a
// detached element still starts image loads and runs onerror handlers.

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;

// Mirrors the server-side allowlist in api-server/src/lib/sanitize-email-html.ts (minus anything the editor cannot produce).
const ALLOWED_TAGS = new Set([
  "p", "br", "div", "span", "strong", "b", "em", "i", "u", "s",
  "blockquote", "pre", "code", "ul", "ol", "li",
  "table", "thead", "tbody", "tfoot", "tr", "th", "td", "hr",
  "a", "img", "h1", "h2", "h3", "h4", "h5", "h6",
]);
// Tags whose content must be discarded together with the tag (not unwrapped).
const DROP_WITH_CONTENT = new Set([
  "script", "style", "iframe", "frame", "frameset", "object", "embed", "noscript", "template", "svg", "math",
  "textarea", "select", "option", "head", "title", "form", "button", "input", "link", "meta", "base", "audio", "video",
]);
const SAFE_LINK = /^(?:https?:|mailto:|tel:)/i;
const SAFE_IMAGE = /^(?:https?:|cid:|data:image\/(?:png|jpe?g|gif|webp);base64,)/i;
const PLAIN_ATTRIBUTES = ["dir", "lang", "title"];

function copyAllowedChildren(source: Node, target: Node, doc: Document): void {
  for (const child of Array.from(source.childNodes)) {
    if (child.nodeType === TEXT_NODE) {
      target.appendChild(doc.createTextNode(child.textContent ?? ""));
      continue;
    }
    if (child.nodeType !== ELEMENT_NODE) continue;
    const element = child as Element;
    const tag = element.tagName.toLowerCase();
    if (DROP_WITH_CONTENT.has(tag)) continue;
    if (!ALLOWED_TAGS.has(tag)) {
      copyAllowedChildren(element, target, doc); // unknown wrapper: keep its text/children, drop the tag itself
      continue;
    }
    const clean = doc.createElement(tag);
    for (const name of PLAIN_ATTRIBUTES) {
      const value = element.getAttribute(name);
      if (value) clean.setAttribute(name, value);
    }
    if (tag === "a") {
      const href = (element.getAttribute("href") ?? "").trim();
      if (SAFE_LINK.test(href)) {
        clean.setAttribute("href", href);
        clean.setAttribute("target", "_blank");
        clean.setAttribute("rel", "noopener noreferrer nofollow");
      }
    } else if (tag === "img") {
      const src = (element.getAttribute("src") ?? "").trim();
      if (!SAFE_IMAGE.test(src)) continue;
      clean.setAttribute("src", src);
      for (const name of ["alt", "width", "height"]) {
        const value = element.getAttribute(name);
        if (value) clean.setAttribute(name, value);
      }
    } else if (tag === "td" || tag === "th") {
      for (const name of ["colspan", "rowspan"]) {
        const value = element.getAttribute(name);
        if (value && /^\d{1,3}$/.test(value)) clean.setAttribute(name, value);
      }
    }
    copyAllowedChildren(element, clean, doc);
    target.appendChild(clean);
  }
}

/** Rebuilds untrusted HTML from an allowlist of tags/attributes, parsing it in an inert document (no script, no loads). */
export function sanitizeEditorHtml(value: string): string {
  if (typeof DOMParser === "undefined") return escapeHtml(value);
  const parsed = new DOMParser().parseFromString(value, "text/html");
  const container = parsed.createElement("div");
  copyAllowedChildren(parsed.body, container, parsed);
  return container.innerHTML;
}

/** Visible text of an HTML string, computed in an inert document so nothing in it can execute. */
export function stripHtml(value: string): string {
  if (typeof DOMParser === "undefined") return value.replace(/<[^>]+>/g, " ").trim();
  const parsed = new DOMParser().parseFromString(value, "text/html");
  return (parsed.body.textContent || "").replace(/\u00a0/g, " ").trim();
}

/** Plain text is escaped; anything that looks like HTML is sanitized before it can reach `innerHTML`. */
export function asEditorHtml(value: string): string {
  if (!value) return "";
  return /<([a-z][\s\S]*?)>/i.test(value)
    ? sanitizeEditorHtml(value)
    : `<p>${escapeHtml(value).replace(/\n/g, "<br />")}</p>`;
}
