// Enforces the privacy-center controls "block external images" / "block tracking pixels".
//
// The preferences were stored (and defaulted to "blocked") but nothing ever read them, while the server-side HTML
// sanitizer deliberately keeps <img src="https://..."> - so every remote image, including 1x1 tracking pixels that
// reveal when a message was opened and from which IP, loaded for every user. This runs on already-sanitized HTML,
// in an inert document (DOMParser: nothing is fetched or executed), and only ever removes content.

export interface RemoteImagePolicy {
  blockExternalImages: boolean;
  blockTrackingPixels: boolean;
}

const REMOTE_SRC = /^(?:https?:)?\/\//i;

function dimension(img: Element, name: "width" | "height"): number | null {
  const raw = img.getAttribute(name)?.trim();
  return raw && /^\d+(?:px)?$/i.test(raw) ? Number.parseInt(raw, 10) : null;
}

function isTrackingPixel(img: Element): boolean {
  const width = dimension(img, "width");
  const height = dimension(img, "height");
  return (width !== null && width <= 2) || (height !== null && height <= 2);
}

export function blockRemoteImages(html: string, policy: RemoteImagePolicy): string {
  if (!html || (!policy.blockExternalImages && !policy.blockTrackingPixels)) return html;
  // Without a DOM (never the case in the browser) fail closed: drop every image instead of letting remote ones through.
  if (typeof DOMParser === "undefined") return html.replace(/<img\b[^>]*>/gi, "");

  const doc = new DOMParser().parseFromString(html, "text/html");
  for (const img of Array.from(doc.body.querySelectorAll("img"))) {
    const remote = REMOTE_SRC.test((img.getAttribute("src") ?? "").trim()) || img.hasAttribute("srcset");
    if (!remote) continue; // cid:, data: and same-origin images never leave the app
    const pixel = isTrackingPixel(img);
    if (!policy.blockExternalImages && !(policy.blockTrackingPixels && pixel)) continue;

    const alt = (img.getAttribute("alt") ?? "").trim();
    if (alt && !pixel) {
      const placeholder = doc.createElement("span");
      placeholder.className = "email-blocked-image";
      placeholder.textContent = alt;
      img.replaceWith(placeholder);
    } else {
      img.remove();
    }
  }
  return doc.body.innerHTML;
}
