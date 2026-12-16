import { useState } from "preact/hooks";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowLeft,
  Copy,
  ExternalLink,
  FolderOpen,
  Globe,
  LockKeyhole,
  Trash2,
} from "lucide-preact";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import Modal from "@/components/ui/Modal";
import { Switch } from "@/components/ui/Switch";
import { galleryKeys, siteKeys } from "@/hooks/queryKeys";
import { apiFetch } from "@/lib/api";
import { useAuthState } from "@/state/useAuthState";

const iconStyle =
  "text-theme-text-muted hover:bg-theme-surface-strong hover:text-theme-text cursor-pointer rounded-md p-2 transition-colors";

function SiteRow({ site, onChange, pending }) {
  const url = "/_/sites/" + site.slug;
  const Icon = site.isPublic ? Globe : LockKeyhole;

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(window.location.origin + url);
      toast.success("주소를 복사했습니다.");
    } catch {
      toast.error("주소를 복사할 수 없습니다.");
    }
  }

  return (
    <article className="border-theme-border bg-theme-canvas-alt flex min-w-0 flex-col gap-5 rounded-xl border p-5 @4xl:flex-row @4xl:items-center @4xl:gap-8">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <div className="bg-theme-primary/10 text-theme-primary flex size-11 shrink-0 items-center justify-center rounded-xl">
          <Icon size={21} />
        </div>
        <div className="min-w-0">
          <h2 title={site.filename} className="truncate font-semibold">
            {site.filename}
          </h2>
          <div className="text-theme-text-muted flex items-center text-sm">
            <span className="truncate" title={url}>
              {url}
            </span>
            <button
              type="button"
              className={`${iconStyle} shrink-0 p-1.5`}
              onClick={copyLink}
              aria-label="주소 복사"
              title="주소 복사">
              <Copy size={14} />
            </button>
          </div>
        </div>
      </div>
      <dl className="divide-theme-border grid shrink-0 grid-cols-2 divide-x text-center">
        <div className="px-4" title="한 브라우저의 첫 방문만 집계합니다.">
          <dt className="text-theme-text-muted text-xs">순 방문 수</dt>
          <dd className="mt-1 font-semibold tabular-nums">
            {site.uniqueVisitors.toLocaleString()}
          </dd>
        </div>
        <div className="px-4" title="새로고침을 포함해 페이지를 연 횟수입니다.">
          <dt className="text-theme-text-muted text-xs">개별 방문 수</dt>
          <dd className="mt-1 font-semibold tabular-nums">{site.totalVisits.toLocaleString()}</dd>
        </div>
      </dl>
      <div className="border-theme-border flex shrink-0 flex-wrap items-center justify-between gap-3 border-t pt-4 @4xl:border-0 @4xl:pt-0">
        <div className="flex items-center gap-2 text-sm">
          <span className="w-10">{site.isPublic ? "공개" : "비공개"}</span>
          <Switch
            color="theme"
            value={site.isPublic}
            aria-label="사이트 공개"
            disabled={pending}
            onChange={(value) => onChange(value ? "publish" : "private")}
          />
        </div>
        <div className="flex items-center gap-1">
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="border-theme-border hover:bg-theme-surface flex items-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium transition-colors">
            <ExternalLink size={15} /> 브라우저에서 열기
          </a>
          <button
            type="button"
            className={`${iconStyle} hover:text-theme-red`}
            onClick={() => onChange("delete")}
            aria-label="사이트 삭제"
            title="사이트 삭제"
            disabled={pending}>
            <Trash2 size={16} />
          </button>
        </div>
      </div>
    </article>
  );
}

export default function Sites() {
  const userId = useAuthState((state) => state.user?.id);
  const queryClient = useQueryClient();
  const queryKey = siteKeys.list(userId);
  const { data, isLoading, error } = useQuery({
    queryKey,
    queryFn: () => apiFetch("/api/sites"),
    enabled: Boolean(userId),
    staleTime: 0,
  });
  const navigate = useNavigate();
  const [dialog, setDialog] = useState(null);
  const change = useMutation({
    mutationFn: ({ id, action }) =>
      apiFetch(
        "/api/sites/" + id,
        action === "delete"
          ? { method: "DELETE" }
          : { method: "PATCH", body: JSON.stringify({ isPublic: action === "publish" }) }
      ),
    onSuccess: async (_result, { action }) => {
      setDialog(null);
      if (action === "delete") {
        queryClient.invalidateQueries({ queryKey: galleryKeys.list(userId) });
      }
      await queryClient.invalidateQueries({ queryKey });
    },
    onError: (error) => toast.error(error.message || "변경할 수 없습니다."),
  });
  const target = data?.sites.find((site) => site.id === dialog?.id);
  const deleting = dialog?.action === "delete";

  function changeSite(id, action) {
    if (action === "private") {
      change.mutate({ id, action });
    } else {
      setDialog({ id, action });
    }
  }

  function closeDialog() {
    if (!change.isPending) {
      setDialog(null);
    }
  }

  return (
    <div className="bg-theme-canvas text-theme-text flex h-full min-w-0 flex-col">
      <header className="border-theme-border flex items-center gap-3 border-b px-4 py-5 sm:px-6">
        <button
          type="button"
          className={`${iconStyle} hidden md:block`}
          onClick={() => navigate({ to: "/" })}
          aria-label="Return to chat"
          title="Return to chat">
          <ArrowLeft size={19} />
        </button>
        <h1 className="mr-auto text-2xl font-semibold">Sites</h1>
        <Button outline onClick={() => navigate({ to: "/gallery" })}>
          <FolderOpen size={16} /> File Storage
        </Button>
      </header>
      <div className="@container flex-1 overflow-y-scroll p-4 [scrollbar-gutter:stable_both-edges] sm:p-6">
        {!userId || isLoading ? (
          <p role="status" className="text-theme-text-muted py-20 text-center text-sm">
            Loading sites...
          </p>
        ) : error ? (
          <p role="alert" className="text-theme-red py-20 text-center text-sm">
            사이트 목록을 불러오지 못했습니다.
          </p>
        ) : !data.sites.length ? (
          <div className="text-theme-text-muted flex flex-col items-center gap-3 py-20 text-center text-sm">
            <Globe size={36} strokeWidth={1.5} />
            <p>File Storage에서 HTML 파일의 지구본 아이콘을 눌러 사이트를 만들어보세요.</p>
          </div>
        ) : (
          <div className="mx-auto max-w-6xl space-y-4">
            {data.sites.map((site) => (
              <SiteRow
                key={site.id}
                site={site}
                pending={change.isPending}
                onChange={(action) => changeSite(site.id, action)}
              />
            ))}
          </div>
        )}
      </div>
      {target && (
        <Modal
          title={deleting ? "사이트를 삭제할까요?" : "사이트를 공개할까요?"}
          onClose={closeDialog}>
          <p className="mb-2 font-medium wrap-anywhere">{target.filename}</p>
          <p className="text-theme-text-muted text-sm leading-relaxed">
            {deleting
              ? "사이트와 방문 통계가 삭제됩니다. 원본 HTML 파일은 File Storage에 남습니다."
              : "주소를 아는 누구나 로그인 없이 페이지와 HTML 내용을 볼 수 있습니다."}
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <Button plain onClick={closeDialog} disabled={change.isPending}>
              취소
            </Button>
            <Button
              color={deleting ? "red" : "theme"}
              disabled={change.isPending}
              onClick={() => change.mutate(dialog)}>
              {deleting ? "삭제" : "공개"}
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}
