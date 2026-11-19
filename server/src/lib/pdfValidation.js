import { EncryptedPDFError, PDFDocument } from "pdf-lib";

export async function validatePdf(buffer) {
  try {
    if (
      !/startxref\s+\d+\s+%%EOF[\x00\t\n\f\r ]*$/.test(buffer.subarray(-1024).toString("latin1"))
    ) {
      throw new Error("PDF trailer is missing or incomplete");
    }
    const document = await PDFDocument.load(buffer, {
      throwOnInvalidObject: true,
      updateMetadata: false,
    });
    if (document.getPageCount() === 0) throw new Error("PDF has no pages");
  } catch (error) {
    throw new Error(
      error instanceof EncryptedPDFError
        ? "암호로 보호된 PDF 파일입니다. 암호를 해제한 후 다시 업로드해주세요."
        : "PDF 파일이 손상되었거나 올바른 형식이 아닙니다. 정상적인 PDF 파일을 다시 업로드해주세요."
    );
  }
}
