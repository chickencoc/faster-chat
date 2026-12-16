import { createPortal } from "preact/compat";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { useQuery } from "@tanstack/react-query";
import { Download, Eye, FileText, X } from "lucide-preact";
import { sessionFetch } from "@/lib/api";
import { fileContentUrl, previewKind } from "@/lib/filePreview";
import ImagePreview from "@/components/chat/ImagePreview";

function HtmlFrame({ html }) {
  const frame = useRef(null);

  useLayoutEffect(() => {
    function sendHtml(event) {
      if (
        event.source !== frame.current?.contentWindow ||
        event.data !== "html-preview-ready" ||
        !event.ports[0]
      ) {
        return;
      }
      window.removeEventListener("message", sendHtml);
      event.ports[0].postMessage(html);
      event.ports[0].close();
    }
    window.addEventListener("message", sendHtml);
    return () => window.removeEventListener("message", sendHtml);
  }, [html]);

  return (
    <iframe
      ref={frame}
      title="HTML preview"
      className="h-full w-full border-0 bg-white"
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      src="/api/files/preview/html"
    />
  );
}

function DocumentContents({ file, kind }) {
  const { data, isLoading, error } = useQuery({
    queryKey: ["file", file.id, "preview"],
    queryFn: async ({ signal }) => {
      const response = await sessionFetch(fileContentUrl(file.id), {
        credentials: "include",
        signal,
      });
      if (!response.ok) {
        throw new Error("Could not load file");
      }
      return response.text();
    },
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });

  if (isLoading) {
    return <p className="p-6 text-sm">Loading preview...</p>;
  }
  if (error) {
    return (
      <p className="text-theme-red p-6 text-sm" role="alert">
        Could not load preview.
      </p>
    );
  }
  if (kind === "html" && file.siteCheck?.passed !== false) {
    return <HtmlFrame html={data} />;
  }
  return (
    <pre className="h-full overflow-y-scroll p-5 font-mono text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap [scrollbar-gutter:stable_both-edges]">
      {data}
    </pre>
  );
}

function PreviewDialog({ filename, url, onClose, children }) {
  const dialogRef = useRef(null);
  useEffect(() => {
    const dialog = dialogRef.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  return createPortal(
    <dialog
      ref={dialogRef}
      aria-label={`Preview: ${filename}`}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
      className="bg-theme-canvas border-theme-border text-theme-text backdrop:bg-theme-overlay/50 backdrop:backdrop-blur-xxs fixed inset-0 m-auto h-[92dvh] w-[96vw] max-w-[96vw] overflow-hidden rounded-xl border shadow-xl">
      <div className="flex h-full flex-col">
        <div className="border-theme-border flex items-center gap-2 border-b px-4 py-2">
          <h2 className="mr-auto truncate text-sm font-semibold" title={filename}>
            {filename}
          </h2>
          {url && (
            <a
              href={url}
              download={filename}
              className="hover:bg-theme-surface-strong rounded-md p-2"
              aria-label="Download"
              title="Download">
              <Download size={18} />
            </a>
          )}
          <button
            type="button"
            aria-label="Close preview"
            title="Close preview"
            autoFocus
            onClick={onClose}
            className="hover:bg-theme-surface-strong cursor-pointer rounded-md p-2">
            <X size={19} />
          </button>
        </div>
        <div className="min-h-0 flex-1">{children}</div>
      </div>
    </dialog>,
    document.body
  );
}

export default function FilePreview({ file, onClose }) {
  const url = fileContentUrl(file.id);
  const kind = previewKind(file);
  if (kind === "image") {
    return (
      <ImagePreview
        url={url}
        filename={file.filename}
        alt={file.prompt || file.filename}
        onClose={onClose}
      />
    );
  }

  return (
    <PreviewDialog filename={file.filename} url={url} onClose={onClose}>
      {kind === "other" ? (
        <div className="text-theme-text-muted flex h-full flex-col items-center justify-center gap-4 text-sm">
          <FileText size={38} />
          <p>Preview is unavailable for this file type.</p>
          <a href={url} download={file.filename} className="text-theme-primary underline">
            Download file
          </a>
        </div>
      ) : (
        <DocumentContents file={file} kind={kind} />
      )}
    </PreviewDialog>
  );
}

export function PreviewButton({ file, html }) {
  const [open, setOpen] = useState(false);
  if (file && previewKind(file) === "other") {
    return null;
  }
  const label = file ? `Preview ${file.filename}` : "Preview HTML";
  return (
    <>
      <button
        type="button"
        title={label}
        aria-label={label}
        onClick={() => setOpen(true)}
        className="text-theme-text-muted hover:text-theme-text hover:bg-theme-surface-strong ease-snappy cursor-pointer rounded-md p-1.5 transition-colors duration-75">
        <Eye size={15} />
      </button>
      {open &&
        (file ? (
          <FilePreview file={file} onClose={() => setOpen(false)} />
        ) : (
          <PreviewDialog filename="code.html" onClose={() => setOpen(false)}>
            <HtmlFrame html={html} />
          </PreviewDialog>
        ))}
    </>
  );
}
