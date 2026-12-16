import {
  FILE_CATEGORIES,
  FILE_CATEGORY_DEFINITIONS,
  getMimeFromExtension,
} from "@faster-chat/shared";
import { API_BASE } from "./api";

export function fileContentUrl(fileId) {
  return `${API_BASE}/api/files/${encodeURIComponent(fileId)}/content`;
}

export function previewKind(file) {
  const ext = file.filename.includes(".") ? file.filename.split(".").at(-1).toLowerCase() : "";
  const mime = file.mimeType?.split(";")[0].trim().toLowerCase();
  const type = !mime || mime === "application/octet-stream" ? getMimeFromExtension(ext) : mime;
  if (type?.startsWith("image/")) {
    return "image";
  }
  if (type === "text/html" || ext === "html" || ext === "htm") {
    return "html";
  }
  if (
    type?.startsWith("text/") ||
    FILE_CATEGORY_DEFINITIONS[FILE_CATEGORIES.TEXT_LIKE].mimeTypes.includes(type) ||
    FILE_CATEGORY_DEFINITIONS[FILE_CATEGORIES.TEXT_LIKE].extensions.includes(ext)
  ) {
    return "text";
  }
  return "other";
}
