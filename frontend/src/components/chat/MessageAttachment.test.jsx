import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/preact";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import MessageAttachment from "./MessageAttachment";
import AssistantMessageBody from "./AssistantMessageBody";
import { MarkdownContent } from "@/components/markdown/MarkdownRenderer";
import { apiFetch, sessionFetch } from "@/lib/api";

vi.mock("@/lib/api", () => ({
  API_BASE: "",
  apiFetch: vi.fn(),
  sessionFetch: vi.fn(),
}));

function renderWithClient(ui) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
}

describe("file previews", () => {
  beforeEach(() => {
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
    };
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    delete HTMLDialogElement.prototype.showModal;
    delete HTMLDialogElement.prototype.close;
  });

  test("opens an image with download and close controls only", async () => {
    apiFetch.mockResolvedValueOnce({
      filename: "gen_1.png",
      mimeType: "image/png",
      meta: { type: "generated" },
    });
    renderWithClient(<MessageAttachment fileId="img-1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview image: gen_1.png" }));
    expect(await screen.findByRole("dialog", { name: "Image preview" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Generate image prompt" })).toBeNull();
    const download = screen.getByRole("link", { name: "Download image" });
    expect(download.getAttribute("download")).toBe("gen_1.png");
    expect(download.getAttribute("href")).toBe("/api/files/img-1/content");
    fireEvent.click(screen.getByRole("button", { name: "Close image preview" }));
    expect(screen.queryByRole("dialog", { name: "Image preview" })).toBeNull();
  });

  test("HTML code is only previewed on demand in the isolated frame", async () => {
    const view = render(<MarkdownContent content={"```html\n<h1>Test</h1>\n```"} />);
    expect(view.container.querySelector("h1")).toBeNull();
    expect(screen.queryByTitle("HTML preview")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Preview HTML" }));
    const frame = await screen.findByTitle("HTML preview");
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("src")).toBe("/api/files/preview/html");
    expect(sessionFetch).not.toHaveBeenCalled();
  });

  test("recognizes an unlabelled HTML document but leaves inline examples alone", () => {
    render(<MarkdownContent content={"`<html>`\n\n```\n<!doctype html><html></html>\n```"} />);
    expect(screen.getAllByRole("button", { name: "Preview HTML" })).toHaveLength(1);
  });

  test.each(["page.html", "notes.md", "notes.txt"])(
    "previews saved %s from a reply without injecting markup",
    async (filename) => {
      const text = "<strong>Preview</strong>";
      apiFetch.mockResolvedValueOnce({ filename, meta: { type: "generated-document" } });
      sessionFetch.mockResolvedValueOnce(new Response(text));
      renderWithClient(<AssistantMessageBody content="Done" fileIds={["doc"]} />);
      const button = await screen.findByRole("button", { name: "Preview " + filename });
      expect(sessionFetch).not.toHaveBeenCalled();
      fireEvent.click(button);
      if (filename.endsWith(".html")) {
        expect(await screen.findByTitle("HTML preview")).toBeTruthy();
      } else {
        expect((await screen.findByText(text)).tagName).toBe("PRE");
        expect(screen.queryByTitle("HTML preview")).toBeNull();
      }
      expect(sessionFetch).toHaveBeenCalledWith(
        "/api/files/doc/content",
        expect.objectContaining({ credentials: "include" })
      );
      fireEvent.click(screen.getByRole("button", { name: "Close preview" }));
      expect(screen.queryByRole("dialog")).toBeNull();
    }
  );
});
