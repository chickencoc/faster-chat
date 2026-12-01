import { describe, test, expect, vi, beforeEach } from "vitest";
import { render, waitFor, act, fireEvent } from "@testing-library/preact";
import ChatInterface from "@/components/chat/ChatInterface";
import { toast } from "sonner";

const mockCreateMessage = vi.fn(async () => ({}));
const mockSubmitMessage = vi.fn(async ({ generateImage }) => {
  generateImage?.({ id: "image-request", createdAt: 123 });
  return true;
});
const mockGenerate = vi.fn((vars) => {
  mockGenerate.lastVars = vars;
});
let imageGenHookOptions = null;
let inputAreaProps = null;
let chatOptions = null;
let textModels = [];
let imageModels = [];
let imageMode;
let lastUsedModels;
let modelSelectorProps;
let autoScroll;
let messages;
let before;
const loadOlderMessages = vi.fn();
const rememberModel = vi.fn();

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
  Toaster: () => null,
}));

vi.mock("@/state/useUiState", () => ({
  useUiState: (selector) =>
    selector({
      setPreferredModel: vi.fn(),
      imageMode,
      lastUsedModels,
      rememberModel,
      imageAspectRatio: "1:1",
      setImageAspectRatio: vi.fn(),
      imageCount: 3,
      setImageCount: vi.fn(),
      autoScroll,
      webSearchEnabled: false,
      toggleWebSearch: vi.fn(),
      setWebSearchEnabled: vi.fn(),
    }),
}));

vi.mock("@/state/useAuthState", () => ({
  useAuthState: (selector) => selector({ user: { id: 7 } }),
}));

vi.mock("@/hooks/useChat", () => ({
  useChat: (options) => {
    chatOptions = options;
    return {
      messages,
      before,
      loadOlderMessages,
      input: "",
      inputFiles: [],
      appendFiles: vi.fn(),
      removeFile: vi.fn(),
      clearFiles: vi.fn(),
      handleInputChange: vi.fn(),
      handleSubmit: vi.fn(),
      submitMessage: mockSubmitMessage,
      error: null,
      clearError: vi.fn(),
      isLoading: false,
      status: "ready",
      stop: vi.fn(),
      regenerate: vi.fn(),
      setInput: vi.fn(),
    };
  },
}));

vi.mock("@/hooks/useChatVoice", () => ({
  useChatVoice: () => ({
    voice: { isSupported: false, isActive: false, toggleConversation: vi.fn() },
  }),
}));

vi.mock("@/hooks/useMemoryStatus", () => ({
  useChatMemoryEnabled: () => false,
}));

vi.mock("@/hooks/useChatNavigation", () => ({
  useChatNavigation: () => ({ navigateToChat: vi.fn() }),
}));

vi.mock("@/hooks/useChatsQuery", () => ({
  useCreateChatMutation: () => ({ mutateAsync: vi.fn() }),
  useCreateMessageMutation: () => ({ mutateAsync: mockCreateMessage }),
}));

vi.mock("@/hooks/useImageGeneration", () => ({
  useImageGeneration: (options) => {
    imageGenHookOptions = options;
    return { generate: mockGenerate, isGenerating: false };
  },
}));

vi.mock("@/lib/providersClient", () => ({
  providersClient: { getEnabledModelsByType: vi.fn() },
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: ({ queryKey }) => ({
    data: {
      models: queryKey[1] === "text" ? textModels : imageModels,
    },
  }),
}));

vi.mock("@/components/layout/SidebarToolbar", () => ({
  default: () => <div data-testid="sidebar-toolbar" />,
}));
vi.mock("@/components/ui/ErrorBanner", () => ({
  default: () => null,
}));
vi.mock("@/components/ui/ThemeToggle", () => ({
  ThemeToggle: () => null,
}));
vi.mock("@/components/ui/UserMenu", () => ({
  UserMenu: () => null,
}));
vi.mock("@/components/chat/MessageList", () => ({
  default: ({ messages }) => (
    <div data-testid="message-list">
      {messages.map((m) => (
        <div key={m.id} data-message-id={m.id} />
      ))}
    </div>
  ),
}));
vi.mock("@/components/chat/ModelSelector", async (importOriginal) => ({
  ...(await importOriginal()),
  default: (props) => {
    modelSelectorProps = props;
    return <div data-testid="model-selector" />;
  },
}));
vi.mock("@/components/chat/EffortSelector", () => ({
  default: () => null,
}));
vi.mock("@/components/chat/VoiceSettings", () => ({
  default: () => null,
}));
vi.mock("@/components/chat/VoiceStatusIndicator", () => ({
  default: () => null,
}));
vi.mock("@/components/chat/InputArea", () => ({
  default: (props) => {
    inputAreaProps = props;
    return <div data-testid="input-area">{props.modelSelector}</div>;
  },
}));

describe("ChatInterface image generation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    imageGenHookOptions = null;
    inputAreaProps = null;
    textModels = [{ model_id: "gpt-default", is_default: true }];
    imageModels = [{ model_id: "flux", is_default: true }];
    imageMode = true;
    modelSelectorProps = null;
    lastUsedModels = {};
    mockGenerate.lastVars = null;
    autoScroll = false;
    messages = [];
    before = null;
  });

  test("prepends one page on upward scrolling and keeps the previous first message in place", async () => {
    autoScroll = true;
    before = "question-5";
    messages = [{ id: before, role: "user" }];
    loadOlderMessages.mockResolvedValue({});
    const { getByTestId, rerender } = render(<ChatInterface chatId="existing-chat" />);
    const scroller = getByTestId("message-list").closest(".overflow-y-scroll");
    Object.defineProperty(scroller, "scrollHeight", { value: 1000 });
    Object.defineProperty(scroller, "clientHeight", { value: 400 });
    const first = scroller.querySelector("[data-message-id]");
    let position = 90;
    first.getBoundingClientRect = () => ({ top: position - scroller.scrollTop });
    expect(loadOlderMessages).not.toHaveBeenCalled();
    scroller.scrollTop = 10;
    fireEvent.scroll(scroller);
    fireEvent.wheel(scroller, { deltaY: -80 });
    expect(loadOlderMessages.mock.calls).toEqual([["question-5"]]);
    before = "question-3";
    messages = [{ id: before, role: "user" }, ...messages];
    position += 500;
    rerender(<ChatInterface chatId="existing-chat" />);
    expect(scroller.scrollTop).toBe(510);
    expect(first.getBoundingClientRect().top).toBe(80);
  });

  test("uses the enabled default model for requests when the stored model is unavailable", () => {
    lastUsedModels = { 7: { text: "claude" } };
    render(<ChatInterface chatId="new-chat" />);
    expect(chatOptions.model).toBe("gpt-default");
  });

  test("anchors the toast above the composer and clears the offset on unmount", () => {
    const bounds = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
    bounds.mockReturnValue({ top: 620, left: 300, width: 600 });
    const root = document.documentElement.style;
    const { unmount } = render(<ChatInterface chatId="new-chat" />);
    try {
      expect(root.getPropertyValue("--chat-toast-bottom")).toBe(`${window.innerHeight - 610}px`);
      expect(root.getPropertyValue("--chat-toast-center")).toBe("600px");
      bounds.mockReturnValue({ top: 540, left: 150, width: 600 });
      window.dispatchEvent(new Event("resize"));
      expect(root.getPropertyValue("--chat-toast-bottom")).toBe(`${window.innerHeight - 530}px`);
      expect(root.getPropertyValue("--chat-toast-center")).toBe("450px");
    } finally {
      unmount();
      bounds.mockRestore();
    }
    expect(root.getPropertyValue("--chat-toast-bottom")).toBe("");
  });

  test("keeps the reader's scroll position until they return to the bottom", () => {
    autoScroll = true;
    const { getByTestId, rerender } = render(<ChatInterface chatId="existing-chat" />);
    const scroller = getByTestId("message-list").closest(".overflow-y-scroll");
    let scrollHeight = 1000;
    let scrollTop = 0;
    Object.defineProperties(scroller, {
      clientHeight: { value: 400 },
      scrollHeight: { get: () => scrollHeight },
      scrollTop: {
        get: () => scrollTop,
        set: (value) => {
          scrollTop = Math.min(value, scrollHeight - scroller.clientHeight);
        },
      },
    });

    function stream(text, height) {
      scrollHeight = height;
      messages = [{ id: "answer", role: "assistant", parts: [{ type: "text", text }] }];
      rerender(<ChatInterface chatId="existing-chat" />);
    }

    stream("First part", 1000);
    expect(scroller.scrollTop).toBe(600);

    scroller.scrollTop = 300;
    fireEvent.scroll(scroller);
    stream("First part, with more text", 1050);
    expect(scroller.scrollTop).toBe(300);

    scroller.scrollTop = 650;
    fireEvent.scroll(scroller);
    stream("First part, with more text and another line", 1100);
    expect(scroller.scrollTop).toBe(700);
  });

  test("uses the current user's last model ahead of the administrator default", () => {
    textModels.push({ model_id: "claude", is_default: false });
    lastUsedModels = { 7: { text: "claude" }, 8: { text: "gpt-default" } };
    render(<ChatInterface chatId="new-chat" />);
    expect(chatOptions.model).toBe("claude");
  });

  test("uses the room's model and reasoning effort ahead of browser settings", () => {
    textModels.push({ model_id: "gpt-6.1-terra", provider: "openai", is_default: false });
    lastUsedModels = { 7: { text: "gpt-default" } };
    render(
      <ChatInterface
        chatId="existing-chat"
        chat={{ lastModel: "gpt-6.1-terra", reasoningEffort: "xhigh" }}
      />
    );
    expect(chatOptions.model).toBe("gpt-6.1-terra");
    expect(chatOptions.reasoningEffort).toBe("xhigh");
  });

  test("falls back to the browser model if the room model is disabled", () => {
    textModels.push({ model_id: "claude", is_default: false });
    lastUsedModels = { 7: { text: "claude" } };
    render(<ChatInterface chatId="existing-chat" chat={{ lastModel: "disabled" }} />);
    expect(chatOptions.model).toBe("claude");
  });

  test("an unsent model change affects only the current chat", () => {
    imageMode = false;
    textModels.push({ model_id: "claude", is_default: false });
    const { rerender } = render(<ChatInterface key="first" chatId="first" />);
    act(() => modelSelectorProps.onModelChange("claude"));
    expect(chatOptions.model).toBe("claude");
    rerender(<ChatInterface key="second" chatId="second" />);
    expect(chatOptions.model).toBe("gpt-default");
  });

  test("uses the room's last image model and complexity on image submission", async () => {
    imageModels.push({ model_id: "gpt-image-2.6-flare", provider: "openai" });
    render(
      <ChatInterface
        chatId="existing-chat"
        chat={{ lastImageModel: "gpt-image-2.6-flare", imageComplexity: "low" }}
      />
    );
    inputAreaProps.onImageSubmit("a cube");
    await waitFor(() => expect(mockGenerate).toHaveBeenCalled());
    expect(mockGenerate.lastVars).toMatchObject({
      model: "gpt-image-2.6-flare",
      complexity: "low",
    });
  });

  const submitImage = async (prompt = "a cube", referenceFiles = undefined) => {
    render(<ChatInterface chatId="chat-1" />);
    inputAreaProps.onImageSubmit(prompt, referenceFiles);
    await waitFor(() => expect(mockGenerate).toHaveBeenCalled());
  };

  test("sends the selected image count and attaches every returned image to one message", async () => {
    await submitImage();

    expect(mockGenerate.lastVars).toEqual({
      prompt: "a cube",
      chatId: "chat-1",
      model: "flux",
      aspectRatio: "1:1",
      numImages: 3,
      replyTo: { id: "image-request", createdAt: 123 },
    });
    expect(rememberModel).toHaveBeenCalledWith(7, "image", "flux");

    await imageGenHookOptions.onSuccess(
      {
        images: [
          { id: "f1", model: "flux" },
          { id: "f2", model: "flux" },
          { id: "f3", model: "flux" },
        ],
        failures: [],
      },
      mockGenerate.lastVars
    );

    await waitFor(() => expect(mockCreateMessage).toHaveBeenCalledTimes(1));
    const assistantCall = mockCreateMessage.mock.calls[0][0];
    expect(assistantCall.chatId).toBe("chat-1");
    expect(assistantCall.message.role).toBe("assistant");
    expect(assistantCall.message.replyTo).toEqual(mockGenerate.lastVars.replyTo);
    expect(assistantCall.message.fileIds).toEqual(["f1", "f2", "f3"]);
    expect(toast.success).toHaveBeenCalled();
  });

  test("posts the successful images and reports partial failures", async () => {
    await submitImage();

    await imageGenHookOptions.onSuccess(
      {
        images: [{ id: "f1", model: "flux" }],
        failures: [{ index: 1, error: "Rate limit exceeded. Please try again later." }],
      },
      mockGenerate.lastVars
    );

    await waitFor(() => expect(mockCreateMessage).toHaveBeenCalledTimes(1));
    const assistantCall = mockCreateMessage.mock.calls[0][0];
    expect(assistantCall.message.fileIds).toEqual(["f1"]);
    expect(toast.warning).toHaveBeenCalledWith("1 of 2 images generated");
  });

  test("total failure posts no assistant message and surfaces the error", async () => {
    await submitImage();

    imageGenHookOptions.onError(new Error("All image generations failed"));

    expect(mockSubmitMessage).toHaveBeenCalledTimes(1);
    expect(mockCreateMessage).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith("All image generations failed");
  });

  test("total failure surfaces the provider reason from the response body", async () => {
    await submitImage();

    const error = new Error("All image generations failed");
    error.body = { failures: [{ index: 0, error: "Invalid API key" }] };
    imageGenHookOptions.onError(error);

    expect(toast.error).toHaveBeenCalledWith("Invalid API key");
  });

  test("sends referenceFileIds and tags the user message as an edit when references exist", async () => {
    await submitImage("make it a watercolor", [{ id: "ref-1" }, { id: "ref-2" }]);

    expect(mockGenerate.lastVars.referenceFileIds).toEqual(["ref-1", "ref-2"]);
    expect(mockSubmitMessage.mock.calls[0][0]).toMatchObject({
      content: "[Image Edit] make it a watercolor",
      fileIds: ["ref-1", "ref-2"],
      metadata: { imageRequest: { model: "flux", numImages: 3 } },
    });
    expect(typeof inputAreaProps.onClearFiles).toBe("function");
  });

  test("omits referenceFileIds and tags the user message as generation when there are none", async () => {
    await submitImage("a cube");

    expect(mockGenerate.lastVars.referenceFileIds).toBeUndefined();
    expect(mockSubmitMessage.mock.calls[0][0].content).toBe("[Image Generation] a cube");
  });
});
