import { useState } from "preact/hooks";
import { FILE_CONSTANTS, formatFileSize } from "@faster-chat/shared";
import { toast } from "sonner";
import { uploadFile, UPLOAD_TOO_LARGE_MESSAGE } from "@/lib/filesClient";

export function useFileUploader({ onFilesUploaded } = {}) {
  const [uploading, setUploading] = useState(false);
  const [currentFile, setCurrentFile] = useState(null);

  async function uploadFiles(fileList) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;

    const errors = [];
    const uploadable = files.filter((f) => {
      if (f.size > FILE_CONSTANTS.MAX_FILE_SIZE_BYTES) {
        errors.push(
          `${f.name}: File too large (${formatFileSize(f.size)}). Maximum size is ${formatFileSize(FILE_CONSTANTS.MAX_FILE_SIZE_BYTES)}`
        );
        return false;
      }
      return true;
    });

    if (uploadable.length === 0) {
      if (errors.length > 0) {
        toast.error("Upload failed", { description: errors[0] });
      }
      return;
    }

    setUploading(true);
    setCurrentFile(uploadable.length === 1 ? uploadable[0].name : `${uploadable.length} files`);

    const results = await Promise.allSettled(uploadable.map((file) => uploadFile(file)));
    const uploaded = [];
    let rejectedForSize = false;
    results.forEach((r, i) => {
      if (r.status === "fulfilled" && r.value) {
        uploaded.push(r.value);
      } else if (r.status === "rejected") {
        if (r.reason?.message === UPLOAD_TOO_LARGE_MESSAGE) {
          rejectedForSize = true;
        } else {
          errors.push(`${uploadable[i].name}: ${r.reason?.message ?? "Upload failed"}`);
        }
      }
    });

    setUploading(false);
    setCurrentFile(null);

    if (uploaded.length > 0) {
      onFilesUploaded?.(uploaded);
      toast.success(uploaded.length === 1 ? "File uploaded" : `${uploaded.length} files uploaded`);
    }
    if (rejectedForSize) {
      toast.error(UPLOAD_TOO_LARGE_MESSAGE);
    } else if (errors.length > 0) {
      toast.error("Upload failed", { description: errors[0] });
    }
  }

  return { uploadFiles, uploading, currentFile };
}
