import { extname, basename } from "node:path";
import mammoth from "mammoth";
import { marked } from "marked";
import { sanitizeDocHtml } from "./sanitize.ts";
import { HttpError } from "./errors.ts";

export const SUPPORTED_EXTENSIONS = [".txt", ".md", ".docx"] as const;
export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024; // 2 MB

export interface ImportedDocument {
  title: string;
  contentHtml: string;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Plain text: blank lines separate paragraphs, single newlines become line breaks. */
export function textToHtml(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
    .map((para) => para.trim())
    .filter(Boolean)
    .map((para) => `<p>${escapeHtml(para).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

function decodeUtf8(buffer: Buffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer).replace(/^﻿/, "");
  } catch {
    throw new HttpError(422, "unreadable_file", "The file is not valid UTF-8 text.");
  }
}

/** Converts an uploaded file into a new document's title and sanitized HTML. */
export async function importFile(originalName: string, buffer: Buffer): Promise<ImportedDocument> {
  const ext = extname(originalName).toLowerCase();
  const title = basename(originalName, extname(originalName)).trim().slice(0, 200) || "Imported document";

  let html: string;
  switch (ext) {
    case ".txt":
      html = textToHtml(decodeUtf8(buffer));
      break;
    case ".md":
      html = await marked.parse(decodeUtf8(buffer), { gfm: true });
      break;
    case ".docx":
      try {
        const result = await mammoth.convertToHtml({ buffer }, { styleMap: ["u => u"] });
        html = result.value;
      } catch {
        throw new HttpError(422, "unreadable_file", "That .docx file could not be read. Is it a valid Word document?");
      }
      break;
    default:
      throw new HttpError(
        415,
        "unsupported_file_type",
        `Unsupported file type "${ext || "none"}". Supported: ${SUPPORTED_EXTENSIONS.join(", ")}.`,
      );
  }

  const contentHtml = sanitizeDocHtml(html);
  return { title, contentHtml: contentHtml || "<p></p>" };
}
