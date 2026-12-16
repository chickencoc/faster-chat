import { API_BASE, sessionFetch } from "./api";

export const UPLOAD_TOO_LARGE_MESSAGE =
  "파일 업로드 중 오류가 발생했습니다. 잠시 후 다시 시도해주세요.";

export async function uploadFile(file, { source, stem } = {}) {
  const formData = new FormData();
  formData.append("file", file);
  if (source) {
    formData.append("source", source);
  }
  if (stem !== undefined) {
    formData.append("stem", stem);
  }
  const response = await sessionFetch(`${API_BASE}/api/files`, {
    method: "POST",
    credentials: "include",
    body: formData,
  });
  if (response.status === 413) throw new Error(UPLOAD_TOO_LARGE_MESSAGE);
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(data?.error || `Upload failed (HTTP ${response.status})`);
    error.status = response.status;
    throw error;
  }
  if (!data?.id) throw new Error(`Invalid upload response (HTTP ${response.status})`);
  return data;
}
