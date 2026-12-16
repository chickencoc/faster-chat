import path from "node:path";
import { dbUtils } from "./db.js";
import {
  calculateFileHash,
  FILE_CONFIG,
  isGenericMimeType,
  normalizeMimeType,
} from "./fileUtils.js";

const CHECK_VERSION = 1;
const blockedElements = new Set(["iframe", "frame", "object", "embed", "applet", "base"]);
const unsafeScript =
  /\b(?:document\s*\.\s*cookie|(?:parent|top|opener)\s*\.\s*(?:document|location|postMessage)|navigator\s*\.\s*sendBeacon|eval\s*\(|new\s+Function\s*\(|window\s*\.\s*open\s*\()/i;
const invalidHtml = "UTF-8 HTML 문서만 게시할 수 있습니다.";
const riskyCode = "위험한 스크립트나 링크가 감지됐습니다.";

export function isHtmlFile(filename, mime) {
  return /\.html?$/i.test(filename) || normalizeMimeType(mime) === "text/html";
}

function inspectHtml(bytes, filename, mime) {
  if (
    !/\.html?$/i.test(filename) ||
    (!isGenericMimeType(mime) && normalizeMimeType(mime) !== "text/html")
  ) {
    return "HTML 확장자와 파일 형식을 확인해주세요.";
  }
  if (!bytes.length || bytes.length > FILE_CONFIG.MAX_SIZE || bytes.includes(0)) {
    return invalidHtml;
  }
  const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (!/^\s*(?:<!--|<!doctype\s+html\b|<[a-z])/i.test(source)) {
    return invalidHtml;
  }
  let hasMarkup = false;
  let reason = null;
  let script = "";
  new globalThis.HTMLRewriter()
    .on("*", {
      element(element) {
        if (reason) {
          return;
        }
        const tag = element.tagName;
        hasMarkup = true;
        if (
          blockedElements.has(tag) ||
          (tag === "meta" &&
            element.getAttribute("http-equiv")?.trim().toLowerCase() === "refresh") ||
          (tag === "input" && element.getAttribute("type")?.toLowerCase() === "password")
        ) {
          reason =
            "외부 문서 삽입, 자동 이동 또는 비밀번호 입력이 포함된 페이지는 게시할 수 없습니다.";
          return;
        }
        for (const [name, raw] of element.attributes) {
          if (name.startsWith("on") && (unsafeScript.test(raw) || raw.includes("&#"))) {
            reason = riskyCode;
          }
          if (["src", "href", "xlink:href", "action", "formaction"].includes(name)) {
            const url = raw.replace(/[\s\p{Cc}]+/gu, "");
            if (
              /^(?:javascript:|vbscript:|data:(?:text\/html|application\/javascript)|file:)/i.test(
                url
              ) ||
              /^[^/?#]*&(?:#|colon;|Tab;|NewLine;)/.test(url) ||
              (tag === "script" && name === "src" && !/^https:\/\//i.test(url)) ||
              ((name === "action" || name === "formaction") && url && !url.startsWith("#"))
            ) {
              reason = riskyCode;
            }
          }
        }
      },
    })
    .on("script", {
      text(chunk) {
        script += chunk.text;
        if (chunk.lastInTextNode) {
          if (unsafeScript.test(script)) {
            reason = riskyCode;
          }
          script = "";
        }
      },
    })
    .transform(source);
  return hasMarkup ? reason : invalidHtml;
}

export function scanHtml(bytes, filename, mime, hash) {
  let reason;
  try {
    reason = inspectHtml(bytes, filename, mime);
  } catch {
    reason = invalidHtml;
  }
  return { version: CHECK_VERSION, hash, passed: !reason, reason };
}

export async function checkStoredHtml(file, { listing = false } = {}) {
  const previous = file.meta?.siteCheck;
  if (listing && previous?.version === CHECK_VERSION) {
    return { check: previous };
  }
  const disk = Bun.file(path.join(FILE_CONFIG.UPLOAD_DIR, file.stored_filename));
  let bytes;
  try {
    bytes = await disk.bytes();
  } catch (error) {
    if (error.code === "ENOENT") {
      return { check: { passed: false, reason: "원본 파일을 찾을 수 없습니다." }, missing: true };
    }
    throw error;
  }
  const hash = calculateFileHash(bytes);
  if (previous?.version === CHECK_VERSION && previous.hash === hash) {
    return { check: previous, bytes };
  }
  const check = scanHtml(bytes, file.filename, file.mime_type, hash);
  dbUtils.updateFileMetadata(file.id, { ...file.meta, siteCheck: check });
  return { check, bytes };
}
