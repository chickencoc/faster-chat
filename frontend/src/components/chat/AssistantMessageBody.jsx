import { useQueries } from "@tanstack/react-query";
import { Download, Files } from "lucide-preact";
import { MarkdownContent } from "@/components/markdown/MarkdownRenderer";
import { PreviewButton } from "@/components/files/FilePreview";
import { fileContentUrl } from "@/lib/filePreview";
import { AttachmentContent, messageFileQuery } from "./MessageAttachment";
import CitationLink from "./CitationLink";

export default function AssistantMessageBody({ content, fileIds }) {
  const queries = useQueries({ queries: fileIds.map(messageFileQuery) });
  const downloads = [];
  const previews = [];
  queries.forEach((query, index) => {
    const file = query.data;
    const id = fileIds[index];
    if (
      file &&
      (file.meta?.type === "generated-document" || !file.mimeType?.startsWith("image/"))
    ) {
      downloads.push({ ...file, id, href: fileContentUrl(id) });
    } else {
      previews.push(<AttachmentContent key={id} fileId={id} query={query} />);
    }
  });

  return (
    <>
      {previews.length > 0 && <div className="mb-3 flex flex-wrap gap-2">{previews}</div>}
      <div data-chat-message-text>
        <MarkdownContent content={content} downloads={downloads} />
      </div>
      {downloads.length > 0 && (
        <section aria-label="Files" className="border-theme-border/30 mt-4 border-t pt-3">
          <div className="text-theme-text-muted mb-2 flex items-center gap-1.5 text-xs font-medium">
            <Files size={12} /> Files
          </div>
          <div className="flex flex-wrap gap-2">
            {downloads.map((file) => (
              <div key={file.id} className="inline-flex max-w-full min-w-0 items-center gap-0.5">
                <CitationLink
                  href={file.href}
                  download={file.filename}
                  label={file.filename}
                  aria-label={`Download ${file.filename}`}>
                  <Download size={14} className="shrink-0" />
                </CitationLink>
                <PreviewButton file={file} />
              </div>
            ))}
          </div>
        </section>
      )}
    </>
  );
}
