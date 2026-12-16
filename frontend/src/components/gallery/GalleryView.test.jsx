import { describe, test, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/preact";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import GalleryView from "@/components/gallery/GalleryView";

const fetchMock = vi.fn();
const uploadMock = vi.fn();

vi.mock("@/lib/filesClient", () => ({
  uploadFile: (...args) => uploadMock(...args),
}));

vi.mock("@/lib/api", () => ({
  API_BASE: "",
  apiFetch: (endpoint, options) => fetchMock(endpoint, options),
}));

vi.mock("@/state/useAuthState", () => ({
  useAuthState: (selector) => selector({ user: { id: 1 } }),
}));

let capturedNavigate = null;
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => (options) => capturedNavigate(options),
}));

const galleryImages = [
  {
    id: "img-1",
    isGenerated: true,
    filename: "gen_1.png",
    mimeType: "image/png",
    createdAt: 3000,
    isFavorite: false,
    size: 1024,
    prompt: "a red cube on a table",
    model: "flux-1.1",
    modelDisplayName: "FLUX",
    aspectRatio: "1:1",
    source: "replicate",
    chatId: "chat-1",
    generatedAt: 3000,
  },
  {
    id: "img-2",
    isGenerated: true,
    filename: "gen_2.png",
    mimeType: "image/png",
    createdAt: 2000,
    isFavorite: true,
    size: 2048,
    prompt: "a blue sphere in space",
    model: "sdxl",
    modelDisplayName: "SDXL",
    aspectRatio: "16:9",
    source: "local",
    chatId: null,
    generatedAt: 2000,
  },
  {
    id: "img-3",
    isGenerated: true,
    filename: "gen_3.png",
    mimeType: "image/webp",
    createdAt: 1000,
    isFavorite: false,
    size: 512,
    prompt: "a green forest at dawn",
    model: "flux-1.1",
    modelDisplayName: "FLUX",
    aspectRatio: "9:16",
    source: "replicate",
    chatId: "chat-2",
    generatedAt: 1000,
  },
];

function renderWithClient(ui) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
}

describe("GalleryView", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    uploadMock.mockReset();
    capturedNavigate = null;
    fetchMock.mockImplementation(async (endpoint) => {
      if (endpoint === "/api/files") {
        return { files: galleryImages };
      }
      throw new Error(`Unexpected endpoint: ${endpoint}`);
    });
  });

  test("renders a grid of generated images with prompt and model captions", async () => {
    renderWithClient(<GalleryView />);

    expect(await screen.findByText("a red cube on a table")).toBeTruthy();
    expect(await screen.findByText("a blue sphere in space")).toBeTruthy();
    expect(screen.getByText("a green forest at dawn")).toBeTruthy();
    expect(screen.getAllByRole("img", { name: "AI generated" })).toHaveLength(3);
    expect(screen.getAllByText("FLUX")).toHaveLength(2);
    expect(screen.getByText("SDXL")).toBeTruthy();
  });

  test("typing in the search box filters images by prompt", async () => {
    renderWithClient(<GalleryView />);
    await screen.findByText("a red cube on a table");

    fireEvent.input(screen.getByLabelText("Search files or prompts"), {
      target: { value: "sphere" },
    });

    expect(await screen.findByText("a blue sphere in space")).toBeTruthy();
    expect(await waitFor(() => screen.queryByText("a red cube on a table"))).toBeNull();
    expect(screen.queryByText("a green forest at dawn")).toBeNull();
  });

  test("favorites-only toggle hides non-favorites", async () => {
    renderWithClient(<GalleryView />);
    await screen.findByText("a red cube on a table");

    fireEvent.click(screen.getByRole("button", { name: "Favorites" }));

    expect(await screen.findByText("a blue sphere in space")).toBeTruthy();
    expect(await waitFor(() => screen.queryByText("a red cube on a table"))).toBeNull();
    expect(screen.queryByText("a green forest at dawn")).toBeNull();
  });

  test("clicking the star toggles favorite optimistically and posts the change", async () => {
    let resolveFavorite;
    fetchMock.mockImplementation(async (endpoint, options) => {
      if (endpoint === "/api/files") {
        return { files: galleryImages };
      }
      if (endpoint === "/api/images/gallery/img-1/favorite" && options?.method === "POST") {
        return new Promise((resolve) => {
          resolveFavorite = resolve;
        });
      }
      throw new Error(`Unexpected endpoint: ${endpoint}`);
    });

    renderWithClient(<GalleryView />);
    // Scope to img-1's card via its prompt, so we never confuse it with other stars
    const card = await screen
      .findByText("a red cube on a table")
      .then((el) => el.closest(".group"));
    const star = within(card).getByRole("button", { name: "Add to favorites" });
    expect(star.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(star);

    // Optimistic: the star flips before the request resolves
    await waitFor(() => {
      const updatedStar = within(card).getByRole("button", { name: "Remove from favorites" });
      expect(updatedStar.getAttribute("aria-pressed")).toBe("true");
    });

    resolveFavorite({ id: "img-1", isFavorite: true });
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/images/gallery/img-1/favorite", {
        method: "POST",
      })
    );
  });

  test("filters files and images, searches filenames and keeps downloads and source chat", async () => {
    const doc = {
      id: "web-1",
      filename: "보고서.HTML",
      mimeType: "text/html",
      size: 120,
      createdAt: 1500,
      chatId: "room",
    };
    fetchMock.mockResolvedValue({ files: [...galleryImages, doc] });
    capturedNavigate = vi.fn();
    renderWithClient(<GalleryView />);
    expect(await screen.findByText("보고서.HTML")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "File Storage" })).toBeTruthy();
    expect(screen.getAllByRole("article")).toHaveLength(4);
    expect(screen.getByRole("img", { name: "Uploaded" })).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /Copy prompt|Use as reference|Reverse prompt/ })
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "File" }));
    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Download" }).getAttribute("href")).toBe(
      "/api/files/web-1/content"
    );
    fireEvent.click(screen.getByRole("button", { name: "Open source chat" }));
    expect(capturedNavigate).toHaveBeenCalledWith({
      to: "/chat/$chatId",
      params: { chatId: "room" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Image" }));
    expect(screen.getAllByRole("article")).toHaveLength(3);
    expect(screen.queryByText(doc.filename)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "ALL" }));
    fireEvent.input(screen.getByRole("searchbox"), { target: { value: "보고서" } });
    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(screen.getByText(doc.filename)).toBeTruthy();
  });

  test("creates a site only for HTML and locks the linked file until site removal", async () => {
    const doc = {
      id: "html-1",
      filename: "page.html",
      mimeType: "text/html",
      size: 20,
      siteCheck: { passed: true },
    };
    const site = { slug: "page", isPublic: false };
    let linked = false;
    fetchMock.mockImplementation(async (url) => {
      if (url === "/api/sites") {
        linked = true;
        return site;
      }
      return { files: [...galleryImages, { ...doc, siteSlug: linked ? site.slug : null }] };
    });
    capturedNavigate = vi.fn();
    renderWithClient(<GalleryView />);
    const card = (await screen.findByText(doc.filename)).closest("article");
    fireEvent.click(screen.getByRole("button", { name: "Sites로 website 만들기" }));
    const dialog = screen.getByRole("dialog", { name: "Sites에 게시할까요?" });
    expect(within(dialog).getByText(doc.filename)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "취소" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/sites")).toBe(false);
    expect(capturedNavigate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Sites로 website 만들기" }));
    fireEvent.click(screen.getByRole("button", { name: "비공개로 게시" }));
    await waitFor(() => expect(capturedNavigate).toHaveBeenCalledWith({ to: "/sites" }));
    expect(fetchMock).toHaveBeenCalledWith("/api/sites", {
      method: "POST",
      body: JSON.stringify({ fileId: doc.id }),
    });
    const manage = await within(card).findByRole("button", { name: "Sites에서 관리" });
    expect(within(card).getByRole("button", { name: "Delete file" }).disabled).toBe(true);
    fireEvent.click(manage);
    expect(capturedNavigate).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.filter(([url]) => url === "/api/sites")).toHaveLength(1);
  });

  test("HTML tab only shows HTML, and unverified or blocked files cannot be published", async () => {
    const html = { mimeType: "text/html", size: 24 };
    fetchMock.mockResolvedValue({
      files: [
        ...galleryImages,
        { ...html, id: "old", filename: "old.htm" },
        {
          ...html,
          id: "blocked",
          filename: "blocked.html",
          siteCheck: { passed: false, reason: "위험한 코드" },
        },
        { id: "txt", filename: "text.txt", mimeType: "text/plain", size: 3 },
      ],
    });
    renderWithClient(<GalleryView />);
    await screen.findByText("text.txt");
    fireEvent.click(screen.getByRole("button", { name: "HTML" }));
    expect(screen.getAllByRole("article")).toHaveLength(2);
    expect(screen.getByText(/위험한 코드/)).toBeTruthy();
    for (const action of screen.getAllByRole("button", { name: "Sites로 website 만들기" })) {
      expect(action.disabled).toBe(true);
    }
  });

  test("prompts for a new name before uploading duplicates and keeps the original extension", async () => {
    const doc = { id: "html-1", filename: "report.HTML", mimeType: "text/html", size: 13 };
    fetchMock.mockResolvedValue({ files: [...galleryImages, doc] });
    uploadMock.mockResolvedValue({ id: "html-2", siteCheck: { passed: true } });
    renderWithClient(<GalleryView />);
    await screen.findByText(doc.filename);
    const file = new File(["<h1>Hi</h1>"], "report.html", { type: "text/html" });
    const el = screen.getByLabelText("Select HTML file");
    fireEvent.input(el, { target: { files: [file] } });
    const input = await screen.findByLabelText("파일명");
    const submit = screen.getByRole("button", { name: "업로드" });
    for (const value of ["report", "이름", "name!", "test/file"]) {
      fireEvent.input(input, { target: { value } });
      expect(submit.disabled).toBe(true);
    }
    expect(uploadMock).not.toHaveBeenCalled();
    fireEvent.input(input, { target: { value: "Report.v2_a-3" } });
    fireEvent.click(submit);
    await waitFor(() =>
      expect(uploadMock).toHaveBeenCalledWith(file, {
        source: "file-storage",
        stem: "Report.v2_a-3",
      })
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("button", { name: "HTML" }).getAttribute("aria-pressed")).toBe("true");
  });

  test("confirms deletion, keeps the file after a failed delete and removes it on success", async () => {
    renderWithClient(<GalleryView />);
    const card = (await screen.findByText("gen_1.png")).closest("article");
    fireEvent.click(within(card).getByRole("button", { name: "Delete file" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(fetchMock).not.toHaveBeenCalledWith("/api/files/img-1", { method: "DELETE" });
    fireEvent.click(within(card).getByRole("button", { name: "Delete file" }));
    fetchMock.mockRejectedValueOnce(new Error("file unavailable"));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    fetchMock.mockResolvedValueOnce({ message: "Deleted" });
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(screen.queryByText("gen_1.png")).toBeNull());
    expect(fetchMock).toHaveBeenCalledWith("/api/files/img-1", { method: "DELETE" });
    expect(screen.getAllByRole("article")).toHaveLength(2);
  });

  test("a failed favorite toggle rolls back the optimistic update", async () => {
    fetchMock.mockImplementation(async (endpoint) => {
      if (endpoint === "/api/files") {
        return { files: galleryImages };
      }
      if (endpoint === "/api/images/gallery/img-3/favorite") {
        // Delay the failure so the optimistic flip renders before the rollback
        return new Promise((_resolve, reject) => {
          setTimeout(() => {
            const error = new Error("Server error");
            error.status = 500;
            reject(error);
          }, 50);
        });
      }
      throw new Error(`Unexpected endpoint: ${endpoint}`);
    });

    renderWithClient(<GalleryView />);
    const card = await screen
      .findByText("a green forest at dawn")
      .then((el) => el.closest(".group"));
    const star = within(card).getByRole("button", { name: "Add to favorites" });

    fireEvent.click(star);

    await waitFor(() => within(card).getByRole("button", { name: "Remove from favorites" }));
    // The failed request rolls the star back
    await waitFor(() => within(card).getByRole("button", { name: "Add to favorites" }));
  });
});
