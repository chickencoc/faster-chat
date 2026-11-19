import { act, cleanup, renderHook } from "@testing-library/preact";
import { afterEach, expect, test, vi } from "vitest";
import { toast } from "sonner";
import { useFileUploader } from "./useFileUploader";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

test("shows the PDF validation error without adding a rejected attachment", async () => {
  const message =
    "PDF 파일이 손상되었거나 올바른 형식이 아닙니다. 정상적인 PDF 파일을 다시 업로드해주세요.";
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ error: message }), { status: 400 }))
  );
  const onFilesUploaded = vi.fn();
  const { result } = renderHook(() => useFileUploader({ onFilesUploaded }));

  await act(async () => {
    await result.current.uploadFiles([
      new File(["%PDF-1.4\n%EOF"], "corrupt.pdf", { type: "application/pdf" }),
    ]);
  });

  expect(toast.error).toHaveBeenCalledWith("Upload failed", {
    description: `corrupt.pdf: ${message}`,
  });
  expect(toast.success).not.toHaveBeenCalled();
  expect(onFilesUploaded).not.toHaveBeenCalled();
  expect(result.current.uploading).toBe(false);
});
