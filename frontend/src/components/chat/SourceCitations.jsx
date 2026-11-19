import { useState } from "preact/hooks";
import { Globe } from "lucide-preact";
import CitationLink from "./CitationLink";

export const TOOL_ERROR_MESSAGES = {
  RATE_LIMITED: "Search provider rate limited. Try again in a moment.",
  AUTH_FAILED: "Search API key is invalid or expired. Contact your admin.",
  PROVIDER_ERROR: "Search provider returned an error. Try again.",
  FETCH_FAILED: "Could not fetch the requested URL.",
  SSRF_BLOCKED: "URL blocked for security reasons.",
};

export function extractSources(parts) {
  if (!parts) {
    return [];
  }
  const sources = [];
  const seen = new Set();
  for (const part of parts) {
    if (part.type === "source-url") {
      if (!seen.has(part.url) && /^https?:\/\//i.test(part.url) && URL.canParse(part.url)) {
        seen.add(part.url);
        const domain = new URL(part.url).hostname;
        sources.push({ title: part.title || domain, url: part.url, domain });
      }
      continue;
    }
    if (part.type !== "tool-invocation" || part.state !== "result") {
      continue;
    }
    if (part.toolName === "webSearch" && part.result?.results) {
      for (const r of part.result.results) {
        if (!seen.has(r.url)) {
          seen.add(r.url);
          sources.push({
            title: r.title,
            url: r.url,
            snippet: r.snippet,
            domain: r.domain,
          });
        }
      }
    }
    if (part.toolName === "fetchUrl" && part.result?.url && !part.result?.error) {
      if (!seen.has(part.result.url)) {
        seen.add(part.result.url);
        sources.push({
          title: part.result.title,
          url: part.result.url,
          domain: new URL(part.result.url).hostname,
        });
      }
    }
  }
  return sources;
}

export default function SourceCitations({ sources }) {
  if (!sources?.length) {
    return null;
  }

  const [expanded, setExpanded] = useState(false);
  const visibleSources = expanded ? sources : sources.slice(0, 5);
  const hasMore = sources.length > 5;

  return (
    <div className="border-theme-border/30 mt-4 border-t pt-3">
      <div className="text-theme-text-muted mb-2 flex items-center gap-1.5 text-xs font-medium">
        <Globe size={12} />
        Sources
      </div>
      <div className="flex flex-wrap gap-2">
        {visibleSources.map((source) => (
          <CitationLink
            key={source.url}
            href={source.url}
            target="_blank"
            rel="noopener noreferrer"
            label={source.title || source.domain || source.url}
            description={source.snippet}>
            <img
              src={`https://www.google.com/s2/favicons?domain=${source.domain}&sz=16`}
              alt=""
              className="size-3.5 shrink-0 rounded-sm"
              loading="lazy"
              onError={(e) => {
                e.target.style.display = "none";
              }}
            />
          </CitationLink>
        ))}
        {hasMore && (
          <button
            type="button"
            onClick={() => setExpanded(!expanded)}
            className="text-theme-text-muted hover:bg-theme-surface-strong hover:text-theme-text cursor-pointer rounded-full px-2 py-1 text-xs font-medium transition-colors duration-75">
            {expanded ? "Show less" : `+${sources.length - 5} more`}
          </button>
        )}
      </div>
    </div>
  );
}
