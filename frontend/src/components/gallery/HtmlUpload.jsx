import { useRef, useState } from "preact/hooks";
import { Upload } from "lucide-preact";
import { toast } from "sonner";
import { HTML_FILENAME_STEM } from "@faster-chat/shared";
import Modal from "@/components/ui/Modal";
import { Button } from "@/components/ui/button";

export default function HtmlUpload({ files, upload, onUploaded }) {
  const picker = useRef(null);
  const [rename, setRename] = useState(null);
  const [stem, setStem] = useState("");
  const extension = rename?.name.slice(rename.name.lastIndexOf("."));
  const valid = HTML_FILENAME_STEM.test(stem);
  const duplicate = valid && nameTaken(stem + extension);

  function nameTaken(name) {
    const key = name.normalize().toLowerCase();
    return files.some((file) => file.filename.normalize().toLowerCase() === key);
  }

  function close() {
    if (!upload.isPending) {
      setRename(null);
      setStem("");
      upload.reset();
    }
  }

  function submit(file, name) {
    upload.mutate(
      { file, stem: name },
      {
        onSuccess: ({ siteCheck }) => {
          setRename(null);
          setStem("");
          onUploaded();
          if (siteCheck?.passed) {
            toast.success("HTML 업로드 완료 · 보안 검사를 통과했습니다.");
          } else {
            toast.error("파일을 저장했습니다. 보안 검사를 통과하지 못해 게시할 수 없습니다.");
          }
        },
        onError: (error) => {
          if (error.status === 409) {
            setRename(file);
          } else {
            toast.error(error.message);
          }
        },
      }
    );
  }

  function selectFile(event) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) {
      return;
    }
    if (!/\.html?$/i.test(file.name)) {
      toast.error("HTML 파일(.html, .htm)을 선택해주세요.");
    } else if (nameTaken(file.name)) {
      setRename(file);
    } else {
      submit(file);
    }
  }

  return (
    <>
      <input
        ref={picker}
        type="file"
        hidden
        accept=".html,.htm,text/html"
        aria-label="Select HTML file"
        onInput={selectFile}
      />
      <Button
        color="theme"
        className="shrink-0 whitespace-nowrap sm:order-last"
        disabled={upload.isPending}
        onClick={() => picker.current.click()}>
        <Upload size={16} />
        {upload.isPending ? "검사 중..." : "Upload HTML"}
      </Button>
      {rename && (
        <Modal title="새 파일명을 입력해주세요" onClose={close}>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (valid && !duplicate && !upload.isPending) {
                submit(rename, stem);
              }
            }}>
            <p className="text-theme-text text-sm wrap-anywhere">
              <strong>{rename.name}</strong> 파일이 이미 있습니다.
            </p>
            <label className="border-theme-border focus-within:border-theme-primary mt-4 flex items-center gap-1 rounded-lg border px-3 py-2">
              <input
                aria-label="파일명"
                placeholder="새 파일명"
                maxLength={250}
                value={stem}
                onInput={(event) => setStem(event.currentTarget.value)}
                className="text-theme-text min-w-0 flex-1 bg-transparent text-sm outline-none"
                disabled={upload.isPending}
              />
              <span className="text-theme-text-muted text-sm">{extension}</span>
            </label>
            <p
              className={`mt-2 text-xs ${stem && (!valid || duplicate) ? "text-theme-red" : "text-theme-text-muted"}`}>
              {duplicate
                ? "이미 사용 중인 이름입니다."
                : "영문, 숫자, 하이픈(-), 밑줄(_), 마침표(.)만 사용할 수 있습니다."}
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <Button type="button" plain onClick={close} disabled={upload.isPending}>
                취소
              </Button>
              <Button
                type="submit"
                color="theme"
                disabled={!valid || duplicate || upload.isPending}>
                {upload.isPending ? "검사 중..." : "업로드"}
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
