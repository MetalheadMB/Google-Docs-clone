import sanitizeHtml from "sanitize-html";

/**
 * Document content is stored as HTML. Everything that reaches the database,
 * whether typed in the editor or imported from a file, goes through this
 * allowlist, so stored content can only contain the formatting the editor
 * supports, never scripts, styles or event handlers.
 */
const OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [
    "p", "br", "h1", "h2", "h3", "strong", "em", "u", "s",
    "ul", "ol", "li", "blockquote", "pre", "code", "hr", "a",
  ],
  allowedAttributes: { a: ["href"], ol: ["start"] },
  allowedSchemes: ["http", "https", "mailto"],
  transformTags: {
    b: "strong",
    i: "em",
    strike: "s",
    del: "s",
    h4: "h3",
    h5: "h3",
    h6: "h3",
    div: "p",
    a: sanitizeHtml.simpleTransform("a", { rel: "noopener noreferrer", target: "_blank" }),
  },
  // Keep the text of tags we drop (e.g. <span>, <table> cells) rather than losing it.
  nonTextTags: ["script", "style", "textarea", "option", "noscript", "title"],
};

export function sanitizeDocHtml(html: string): string {
  return sanitizeHtml(html, OPTIONS).trim();
}
