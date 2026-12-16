import { expect, test } from "bun:test";
import { scanHtml } from "../lib/siteHtml.js";

const check = (source, name = "index.html", mime = "text/html") =>
  scanHtml(Buffer.from(source), name, mime, "fixture").passed;

test("HTML inspection accepts ordinary inline scripts, HTTPS libraries and images", () => {
  expect(
    check(`<!doctype html>
  <html lang="ko"><head><script src="https://example.com/charts.js"></script></head>
  <body><img src="https://example.com/photo.jpg"><button onclick="render()">Start</button>
  <script>function render() { document.body.dataset.ready = "true" }</script></body></html>`)
  ).toBe(true);
  expect(check("<h1>이전 파일</h1>", "보고서.HTM", "application/octet-stream")).toBe(true);
});

test("HTML inspection rejects invalid formats, risky script patterns and embedded documents", () => {
  expect(check("<h1>Hi</h1>", "text.txt")).toBe(false);
  expect(check("<h1>Hi</h1>", "image.html", "image/png")).toBe(false);
  for (const text of [
    "plain text",
    "<!-- only -->",
    Buffer.from([255, 0, 18]),
    "<div>\0</div>",
    '<meta http-equiv="refresh" content="1">',
    '<input type="password">',
    '<script>eval("hello")</script>',
    '<IMG onerror="window.top.location = this.src">',
    '<a href="java&#115;cript:example">link</a>',
    '<object data="demo"></object>',
    "<html><body><IFRAME></IFRAME></body></html>",
  ]) {
    expect(check(text)).toBe(false);
  }
});
