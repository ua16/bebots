import { Schema } from "effect";

export const ATTACHMENT_MARKER_KIND = "attachment" as const;

export const MAX_ATTACHMENT_BYTES = 150 * 1024 * 1024;

export const AttachmentOriginSchema = Schema.Literals(["user", "bot"]);
export type AttachmentOrigin = typeof AttachmentOriginSchema.Type;

const AttachmentMarkerSchema = Schema.Struct({
  kind: Schema.Literal(ATTACHMENT_MARKER_KIND),
  fileName: Schema.String,
  savedName: Schema.String,
  relativePath: Schema.String,
  size: Schema.Number,
  contentType: Schema.String,
  botId: Schema.String,
  conversationId: Schema.String,
  origin: Schema.optional(AttachmentOriginSchema),
});

type AttachmentMarkerDecoded = typeof AttachmentMarkerSchema.Type;

export type AttachmentMarker = Omit<AttachmentMarkerDecoded, "origin"> & {
  readonly origin: AttachmentOrigin;
};

export function attachmentRelativePath(conversationId: string, savedName: string): string {
  return `./receivedFiles/${conversationId}/${savedName}`;
}

export function sentAttachmentRelativePath(conversationId: string, savedName: string): string {
  return `./sentFiles/${conversationId}/${savedName}`;
}

export function attachmentPromptNote(relativePath: string): string {
  return `the user attached a file to this message and it has been saved in ${relativePath}`;
}

export function guessAttachmentContentType(fileName: string): string {
  const ext = fileName.includes(".") ? fileName.slice(fileName.lastIndexOf(".")).toLowerCase() : "";
  switch (ext) {
    case ".txt":
    case ".md":
    case ".csv":
      return "text/plain";
    case ".json":
      return "application/json";
    case ".html":
    case ".htm":
      return "text/html";
    case ".pdf":
      return "application/pdf";
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".gif":
      return "image/gif";
    case ".webp":
      return "image/webp";
    case ".svg":
      return "image/svg+xml";
    case ".zip":
      return "application/zip";
    case ".ts":
    case ".tsx":
    case ".js":
    case ".jsx":
    case ".css":
      return "text/plain";
    default:
      return "application/octet-stream";
  }
}

export function encodeAttachmentMarker(marker: Omit<AttachmentMarker, "kind">): string {
  const body: AttachmentMarker = {
    kind: ATTACHMENT_MARKER_KIND,
    ...marker,
  };
  return JSON.stringify(body);
}

export function parseAttachmentMarker(content: string): AttachmentMarker | null {
  const trimmed = content.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const decoded = Schema.decodeUnknownSync(AttachmentMarkerSchema)(JSON.parse(trimmed));
    return {
      ...decoded,
      origin: decoded.origin ?? "user",
    };
  } catch {
    return null;
  }
}

export function sanitizeAttachmentFileName(raw: string): string {
  const base = raw.replace(/\\/g, "/").split("/").pop() ?? "";
  const cleaned = base.replace(/\0/g, "").trim();
  if (cleaned.length === 0 || cleaned === "." || cleaned === "..") return "file";
  return cleaned;
}
