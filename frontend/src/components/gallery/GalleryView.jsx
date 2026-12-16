import { useState } from "preact/hooks";
import { useNavigate } from "@tanstack/react-router";
import fuzzysort from "fuzzysort";
import { formatFileSize } from "@faster-chat/shared";
import {
  ArrowLeft,
  ArrowUpToLine,
  Sparkle,
  Download,
  Eye,
  FileCode,
  FileText,
  FolderOpen,
  MessageSquare,
  Search,
  Star,
  Trash2,
} from "lucide-preact";
import { useFileStorage } from "@/hooks/useFileStorage";
import { fileContentUrl, previewKind } from "@/lib/filePreview";
import FilePreview from "@/components/files/FilePreview";
import Modal from "@/components/ui/Modal";
import { Button } from "@/components/ui/button";

const ACTION_BUTTON =
  "text-theme-text-muted hover:text-theme-text hover:bg-theme-surface-strong/60 cursor-pointer rounded-md p-2 transition-colors";

function FileCard({ file, onFavorite, onPreview, onDelete }) {
  const navigate = useNavigate();
  const kind = previewKind(file);
  const isImage = kind === "image";
  const DocIcon = kind === "html" ? FileCode : FileText;
  const extension = file.filename.includes(".") ? file.filename.split(".").pop() : "File";
  const favoriteLabel = file.isFavorite ? "Remove from favorites" : "Add to favorites";
  const model = file.modelDisplayName || file.model;
  const previewLabel = `Preview ${file.filename}`;

  return (
    <article className="bg-theme-canvas-alt border-theme-border hover:border-theme-surface-strong group flex min-w-0 flex-col overflow-hidden rounded-xl border transition-colors">
      <div className="bg-theme-surface/60 relative">
        <button
          type="button"
          onClick={onPreview}
          aria-label={previewLabel}
          className="flex aspect-[16/10] w-full cursor-zoom-in flex-col items-center justify-center gap-2 overflow-hidden">
          {isImage ? (
            <img
              src={fileContentUrl(file.id)}
              alt={file.prompt || file.filename}
              className="h-full w-full object-cover"
              loading="lazy"
            />
          ) : (
            <>
              <DocIcon size={38} strokeWidth={1.4} className="text-theme-primary" />
              <span className="text-theme-text-muted max-w-28 truncate text-xs font-semibold tracking-wide uppercase">
                {extension}
              </span>
            </>
          )}
        </button>
        <button
          type="button"
          onClick={onFavorite}
          aria-label={favoriteLabel}
          title={favoriteLabel}
          aria-pressed={file.isFavorite}
          className="bg-theme-canvas/90 hover:bg-theme-canvas absolute top-2 right-2 cursor-pointer rounded-full p-2 shadow-sm transition-colors">
          <Star
            size={16}
            className={file.isFavorite ? "text-theme-yellow" : "text-theme-text-muted"}
            fill={file.isFavorite ? "currentColor" : "none"}
          />
        </button>
      </div>
      <div className="flex flex-1 flex-col gap-1.5 p-3">
        <div className="flex min-w-0 items-center gap-2">
          {file.isGenerated ? (
            <span
              title="AI generated"
              role="img"
              aria-label="AI generated"
              className="shrink-0 text-red-500">
              <Sparkle size={16} fill="currentColor" />
            </span>
          ) : (
            <span
              title="Uploaded"
              role="img"
              aria-label="Uploaded"
              className="shrink-0 text-blue-500">
              <ArrowUpToLine size={16} strokeWidth={2.5} />
            </span>
          )}
          <p className="text-theme-text truncate text-sm font-semibold" title={file.filename}>
            {file.filename}
          </p>
        </div>
        {file.prompt && (
          <p
            className="text-theme-text-muted line-clamp-2 text-xs wrap-anywhere"
            title={file.prompt}>
            {file.prompt}
          </p>
        )}
        <p className="text-theme-text-muted mt-auto truncate pt-1 text-xs">
          {model && <span>{model}</span>}
          {file.aspectRatio && <span> · {file.aspectRatio}</span>}
          {!model && new Date(file.createdAt).toLocaleDateString()}
          {" · "}
          {formatFileSize(file.size)}
        </p>
        <div className="border-theme-border/60 -mx-1 mt-1 flex items-center border-t pt-1.5">
          <button
            type="button"
            onClick={onPreview}
            aria-label="Preview"
            title="Preview"
            className={ACTION_BUTTON}>
            <Eye size={16} />
          </button>
          <a
            href={fileContentUrl(file.id)}
            download={file.filename}
            aria-label="Download"
            title="Download"
            className={ACTION_BUTTON}>
            <Download size={16} />
          </a>
          {file.chatId && (
            <button
              type="button"
              onClick={() => navigate({ to: "/chat/$chatId", params: { chatId: file.chatId } })}
              aria-label="Open source chat"
              title="Open source chat"
              className={ACTION_BUTTON}>
              <MessageSquare size={16} />
            </button>
          )}
          <button
            type="button"
            onClick={onDelete}
            aria-label="Delete file"
            title="Delete file"
            className={`${ACTION_BUTTON} hover:text-theme-red ml-auto`}>
            <Trash2 size={16} />
          </button>
        </div>
      </div>
    </article>
  );
}

export default function GalleryView() {
  const { files, isLoading, error, toggleFavorite, deletion } = useFileStorage();
  const navigate = useNavigate();
  const [search, setSearch] = useState("");
  const [tab, setTab] = useState("ALL");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [previewId, setPreviewId] = useState(null);
  const [deleteId, setDeleteId] = useState(null);
  const preview = files.find((file) => file.id === previewId);
  const target = files.find((file) => file.id === deleteId);
  const filtered = files.filter((file) => {
    if (favoritesOnly && !file.isFavorite) {
      return false;
    }
    return tab === "ALL" || (tab === "Image") === (previewKind(file) === "image");
  });
  const visibleFiles = search.trim()
    ? fuzzysort
        .go(search.trim(), filtered, { keys: ["filename", "prompt"] })
        .map((result) => result.obj)
    : filtered;

  function closeDelete() {
    setDeleteId(null);
    deletion.reset();
  }

  return (
    <div className="flex h-full flex-col">
      <header className="border-theme-border border-b px-4 pt-5 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <button
              type="button"
              title="Return to chat"
              aria-label="Return to chat"
              className={ACTION_BUTTON}
              onClick={() => navigate({ to: "/" })}>
              <ArrowLeft size={19} />
            </button>
            <h1 className="text-theme-text text-2xl font-semibold">File Storage</h1>
          </div>
          <div className="flex w-full items-center gap-2 sm:w-auto">
            <div className="relative min-w-0 flex-1">
              <Search
                size={15}
                className="text-theme-text-muted pointer-events-none absolute top-1/2 left-3 -translate-y-1/2"
              />
              <input
                type="search"
                value={search}
                onInput={(event) => setSearch(event.currentTarget.value)}
                placeholder="Search files or prompts"
                aria-label="Search files or prompts"
                className="border-theme-border bg-theme-canvas-alt focus:border-theme-primary focus:ring-theme-primary/30 text-theme-text placeholder:text-theme-text-muted w-full rounded-lg border py-2 pr-3 pl-9 text-sm outline-none focus:ring-2 sm:w-60"
              />
            </div>
            <button
              type="button"
              onClick={() => setFavoritesOnly(!favoritesOnly)}
              aria-pressed={favoritesOnly}
              className={`flex cursor-pointer items-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-medium transition-colors ${
                favoritesOnly
                  ? "border-theme-yellow/40 bg-theme-yellow/10 text-theme-yellow"
                  : "border-theme-border text-theme-text-muted hover:text-theme-text"
              }`}>
              <Star size={15} fill={favoritesOnly ? "currentColor" : "none"} />
              Favorites
            </button>
          </div>
        </div>
        <div role="group" aria-label="File type" className="mt-3 flex gap-2">
          {["ALL", "File", "Image"].map((type) => (
            <button
              key={type}
              type="button"
              aria-pressed={tab === type}
              onClick={() => setTab(type)}
              className={`cursor-pointer border-b-2 px-4 py-3 text-sm font-medium transition-colors ${tab === type ? "border-theme-primary text-theme-primary" : "text-theme-text-muted hover:text-theme-text border-transparent"}`}>
              {type}
            </button>
          ))}
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-scroll p-4 [scrollbar-gutter:stable_both-edges] sm:p-6">
        {isLoading ? (
          <p className="text-theme-text-muted py-20 text-center text-sm">Loading files...</p>
        ) : error ? (
          <p className="text-theme-red py-20 text-center text-sm">Failed to load files</p>
        ) : !visibleFiles.length ? (
          <div className="text-theme-text-muted flex flex-col items-center gap-3 py-20 text-center text-sm">
            <FolderOpen size={36} strokeWidth={1.5} />
            {files.length
              ? "No matching files"
              : "Files you upload or generate in chat will show up here."}
          </div>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,210px),1fr))] gap-4">
            {visibleFiles.map((file) => (
              <FileCard
                key={file.id}
                file={file}
                onFavorite={() => toggleFavorite(file.id)}
                onPreview={() => setPreviewId(file.id)}
                onDelete={() => setDeleteId(file.id)}
              />
            ))}
          </div>
        )}
      </div>
      {preview && <FilePreview file={preview} onClose={() => setPreviewId(null)} />}
      {target && (
        <Modal title="Delete file?" onClose={closeDelete}>
          <p className="text-theme-text text-sm leading-relaxed wrap-anywhere">
            <strong>{target.filename}</strong> will be permanently deleted from storage and removed
            from chats. Your messages will be kept.
          </p>
          {target.isLongMessage && (
            <p className="text-theme-red mt-3 text-sm">
              This attachment contains the full text of a long message. Deleting it also removes
              that text.
            </p>
          )}
          {deletion.isError && (
            <p role="alert" className="text-theme-red mt-3 text-sm">
              Could not delete the file. Please try again.
            </p>
          )}
          <div className="mt-5 flex justify-end gap-2">
            <Button plain onClick={closeDelete} disabled={deletion.isPending}>
              Cancel
            </Button>
            <Button
              color="red"
              disabled={deletion.isPending}
              onClick={() => deletion.mutate(target.id, { onSuccess: closeDelete })}>
              {deletion.isPending ? "Deleting..." : "Delete"}
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}
