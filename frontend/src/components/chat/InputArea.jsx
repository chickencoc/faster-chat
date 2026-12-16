import { useRef, useEffect, useLayoutEffect, useState } from "preact/hooks";
import { Menu, MenuButton, MenuItem, MenuItems } from "@headlessui/react";
import { UI_CONSTANTS, IMAGE_GENERATION } from "@faster-chat/shared";
import {
  Plus,
  Paperclip,
  Image,
  Send,
  Square,
  Mic,
  MicOff,
  WandSparkles,
  Lightbulb,
  MessageSquare,
  X,
} from "lucide-preact";
import { toast } from "sonner";
import InspirationPanel from "@/components/imagegen/InspirationPanel";
import Chip from "@/components/ui/Chip";
import { useFileUploader } from "@/hooks/useFileUploader";
import { useFileDragDrop } from "@/hooks/useFileDragDrop";
import { usePromptModel, useEnhancePrompt } from "@/hooks/usePromptTools";
import { FilePreviewList } from "./FilePreviewList";
import { useUiState } from "@/state/useUiState";
import { useChatQuote } from "@/state/useChatQuote";

const FILE_INPUT_ID = "chat-input-file-upload";
const toolClass =
  "text-theme-text data-[focus]:bg-theme-surface-strong flex w-full cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-left text-sm disabled:cursor-not-allowed disabled:opacity-50";
const IMAGE_COUNTS = Array.from({ length: IMAGE_GENERATION.MAX_IMAGES }, (_, i) => i + 1);

const InputArea = ({
  modelSelector,
  activeModel,
  input,
  handleInputChange,
  handleSubmit,
  onStop,
  disabled,
  voiceControls,
  onImageSubmit,
  webSearchEnabled,
  chatId,
  selectedFiles,
  onFilesUploaded,
  onRemoveFile,
  isLoading,
  isGenerating,
  aspectRatios,
  aspectRatio,
  onAspectRatioChange,
  imageCount,
  onImageCountChange,
  supportsImageToImage = false,
  onClearFiles,
  onSetInput,
}) => {
  const textareaRef = useRef(null);
  const fileInputRef = useRef(null);
  const { uploadFiles, uploading, currentFile } = useFileUploader({
    onFilesUploaded,
  });
  const imageMode = useUiState((state) => state.imageMode);
  const toggleImageMode = useUiState((state) => state.toggleImageMode);
  const setImageMode = useUiState((state) => state.setImageMode);
  const setWebSearchEnabled = useUiState((state) => state.setWebSearchEnabled);
  const imageEnhance = useUiState((state) => state.imageEnhance);
  const toggleImageEnhance = useUiState((state) => state.toggleImageEnhance);
  const setEnhanceModelId = useUiState((state) => state.setEnhanceModelId);
  const pendingPrompt = useUiState((state) => state.pendingPrompt);
  const clearPendingPrompt = useUiState((state) => state.clearPendingPrompt);
  const quotes = useChatQuote((state) =>
    state.quote?.chatId === chatId ? state.quote?.items : undefined
  );
  const { visionModels, modelId: promptModelId } = usePromptModel(activeModel);
  const { mutateAsync: enhancePrompt } = useEnhancePrompt();
  const [showInspirationPanel, setShowInspirationPanel] = useState(false);
  const [isEnhancing, setIsEnhancing] = useState(false);
  const [justEnhanced, setJustEnhanced] = useState(false);

  const atReferenceCap = imageMode && selectedFiles.length >= IMAGE_GENERATION.MAX_REFERENCE_IMAGES;
  const fileInputDisabled = disabled || uploading || atReferenceCap;

  const handleFiles = (files) => {
    const list = Array.from(files || []);
    if (!imageMode) {
      uploadFiles(list);
      return;
    }

    const images = list.filter((file) => file.type.startsWith("image/"));
    if (images.length < list.length) {
      toast.warning("Only image files can be attached as references");
    }

    const room = IMAGE_GENERATION.MAX_REFERENCE_IMAGES - selectedFiles.length;
    const accepted = images.slice(0, Math.max(0, room));
    if (accepted.length < images.length) {
      toast.warning(
        `You can attach up to ${IMAGE_GENERATION.MAX_REFERENCE_IMAGES} reference images`
      );
    }

    if (accepted.length > 0) {
      uploadFiles(accepted);
    }
  };

  const { dragActive, handleDrag, handleDrop } = useFileDragDrop(handleFiles);

  // Window-level drop guard: prevent browser from opening files dropped outside the input
  useEffect(() => {
    const preventFileDrop = (e) => {
      if (e.dataTransfer?.types?.includes("Files")) {
        e.preventDefault();
      }
    };
    window.addEventListener("dragover", preventFileDrop);
    window.addEventListener("drop", preventFileDrop);
    return () => {
      window.removeEventListener("dragover", preventFileDrop);
      window.removeEventListener("drop", preventFileDrop);
    };
  }, []);

  const insertPrompt = (text) => {
    onSetInput((prev) => (prev.trim() ? `${prev.trimEnd()} ${text}` : text));
  };

  // Consume a prompt handed off from suggestions
  useEffect(() => {
    if (!pendingPrompt) return;
    insertPrompt(pendingPrompt);
    clearPendingPrompt();
    textareaRef.current?.focus();
  }, [pendingPrompt, clearPendingPrompt]);

  useEffect(() => {
    if (quotes?.length) {
      textareaRef.current?.focus();
    }
  }, [quotes]);

  const handleToggleImageMode = () => {
    if (webSearchEnabled) {
      setWebSearchEnabled(false);
    }
    setJustEnhanced(false);
    toggleImageMode();
  };

  useLayoutEffect(() => {
    const element = textareaRef.current;
    element.style.height = "auto";
    if (input) {
      element.style.height = `${Math.min(element.scrollHeight, UI_CONSTANTS.INPUT_MAX_HEIGHT)}px`;
    }
  }, [input]);

  const handleChange = (e) => {
    if (!e.target.value) {
      setJustEnhanced(false);
    }
    handleInputChange(e);
  };

  const hasContent = input.trim() || quotes?.length || selectedFiles.length > 0;

  const handleKeyDown = (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (!disabled && hasContent && !isEnhancing) {
        handleFormSubmit(e);
      }
    }
  };

  const handleFormSubmit = async (e) => {
    e.preventDefault();
    if (disabled) {
      return;
    }

    const quotedText = (quotes ?? []).map(({ text }) =>
      text
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n")
    );
    const content = [...quotedText, input.trim()].filter(Boolean).join("\n\n");

    // Image mode: call onImageSubmit instead of normal handleSubmit
    if (imageMode && onImageSubmit) {
      // Transparent two-step: enhance first, put the expanded text in the
      // composer, and let the user confirm it with one more submit. Reference
      // files with no text skip enhancement — there is nothing to expand.
      if (imageEnhance && !justEnhanced && promptModelId && input.trim()) {
        setIsEnhancing(true);
        try {
          const result = await enhancePrompt({ prompt: input.trim(), modelId: promptModelId });
          onSetInput(result.prompt);
          setJustEnhanced(true);
        } catch (err) {
          toast.error(err.message || "Could not enhance prompt");
        } finally {
          setIsEnhancing(false);
        }
        return;
      }

      setJustEnhanced(false);
      onImageSubmit(content, selectedFiles);
      useChatQuote.getState().clearQuote(chatId);
      onClearFiles?.(); // references are consumed; don't leak them into the next message
      setImageMode(false); // Auto-reset after send
      return;
    }

    handleSubmit(e, content);
  };

  const handleFileChange = (e) => {
    handleFiles(e.target.files);
    e.target.value = "";
  };

  const isSubmitDisabled = !hasContent || disabled || isEnhancing;
  const loadingBorder = isLoading || isGenerating;

  return (
    <div
      className={`bg-theme-surface relative rounded-2xl border p-2 shadow-lg transition-colors duration-150 ${
        dragActive
          ? "border-theme-primary bg-theme-primary/5"
          : loadingBorder
            ? "border-theme-primary/30"
            : "border-theme-border hover:border-theme-primary/50"
      }`}
      onDragEnter={handleDrag}
      onDragLeave={handleDrag}
      onDragOver={handleDrag}
      onDrop={disabled || uploading ? undefined : handleDrop}>
      {dragActive && (
        <div className="bg-theme-surface/80 backdrop-blur-xxs pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-2xl">
          <div className="text-theme-primary flex items-center gap-2">
            <Paperclip size={20} />
            <span className="text-sm font-medium">Drop files to attach</span>
          </div>
        </div>
      )}
      {showInspirationPanel && imageMode && (
        <div className="absolute bottom-full left-0 z-30 w-[420px] max-w-full pb-2">
          <InspirationPanel
            onInsert={insertPrompt}
            onClose={() => setShowInspirationPanel(false)}
          />
        </div>
      )}

      <div className="flex w-full flex-col">
        <input
          ref={fileInputRef}
          id={FILE_INPUT_ID}
          type="file"
          multiple
          onChange={handleFileChange}
          disabled={fileInputDisabled}
          hidden
          accept={imageMode ? "image/*" : undefined}
        />

        {uploading && currentFile && (
          <div className="text-theme-text-muted mb-2 text-xs">Uploading {currentFile}...</div>
        )}

        <FilePreviewList files={selectedFiles} onRemove={onRemoveFile} />

        {quotes?.length > 0 && (
          <div className="mx-2 mt-2 flex gap-2 overflow-x-auto">
            {quotes.map(({ id, text }, index) => (
              <div
                key={id}
                className="bg-theme-surface-strong border-theme-border flex w-60 max-w-full shrink-0 items-start gap-2 rounded-xl border px-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="text-theme-text-muted line-clamp-2 text-sm break-words whitespace-pre-wrap">
                    {text}
                  </p>
                  <span className="text-theme-text mt-2 flex items-center gap-1.5 text-xs">
                    <MessageSquare size={13} />
                    선택한 텍스트 {index + 1}
                  </span>
                </div>
                <button
                  type="button"
                  aria-label={`선택한 텍스트 ${index + 1} 제거`}
                  onClick={() => useChatQuote.getState().removeQuote(chatId, id)}
                  className="text-theme-text-muted hover:text-theme-text hover:bg-theme-surface rounded-full p-1 transition-colors duration-75">
                  <X size={15} />
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Textarea - Top */}
        <textarea
          ref={textareaRef}
          value={input}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          placeholder={imageMode ? "Describe the image you want to generate..." : "Ask anything..."}
          aria-label="Message input"
          disabled={disabled}
          rows={1}
          className="text-theme-text placeholder-theme-muted max-h-[200px] w-full resize-none border-none bg-transparent px-4 py-3 text-base focus:ring-0 focus:outline-none"
        />

        {imageMode && (
          <div className="flex flex-wrap items-center gap-1.5 px-4 pb-2">
            <span className="text-theme-text-muted mr-1 text-xs">Aspect ratio</span>
            {aspectRatios.map((ratio) => (
              <Chip
                key={ratio}
                onClick={() => onAspectRatioChange(ratio)}
                active={ratio === aspectRatio}>
                {ratio}
              </Chip>
            ))}
            <span className="text-theme-text-muted mr-1 ml-3 text-xs">Count</span>
            {IMAGE_COUNTS.map((count) => (
              <Chip
                key={count}
                onClick={() => onImageCountChange(count)}
                active={count === imageCount}>
                {count}
              </Chip>
            ))}
            <span className="text-theme-text-muted mr-1 ml-3 text-xs">Prompt</span>
            <Chip
              onClick={toggleImageEnhance}
              active={imageEnhance}
              disabled={disabled || !promptModelId}
              title={
                !promptModelId
                  ? "No vision-capable chat model available"
                  : "Enhance your prompt before generating"
              }
              className="flex items-center gap-1">
              <WandSparkles size={13} />
              Enhance
            </Chip>
            {imageEnhance && visionModels.length > 0 && (
              <label className="flex items-center gap-1">
                <span className="text-theme-text-muted text-xs">with</span>
                <select
                  value={promptModelId}
                  onChange={(event) => setEnhanceModelId(event.target.value)}
                  aria-label="Enhancement model"
                  className="border-theme-surface bg-theme-surface-strong focus:border-theme-primary focus:ring-theme-primary/30 text-theme-text rounded-lg border px-1.5 py-1 text-xs outline-none focus:ring-2">
                  {visionModels.map((model) => (
                    <option key={model.model_id} value={model.model_id}>
                      {model.display_name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        )}

        {/* Bottom Row - Tool Buttons + Send */}
        <div className="flex items-center justify-between gap-1 pb-1 sm:gap-2 sm:px-2">
          <Menu as="div" className="relative shrink-0">
            <MenuButton
              type="button"
              aria-label="Chat tools"
              title="Chat tools"
              className="text-theme-text hover:bg-theme-surface-strong data-[open]:bg-theme-surface-strong flex size-9 cursor-pointer items-center justify-center rounded-lg transition-colors duration-75">
              <Plus size={21} />
            </MenuButton>
            <MenuItems className="bg-theme-canvas border-theme-border absolute bottom-full left-0 z-50 mb-2 w-max max-w-[75vw] rounded-xl border p-1 shadow-lg">
              {(!imageMode || supportsImageToImage) && (
                <MenuItem
                  as="button"
                  type="button"
                  className={toolClass}
                  disabled={fileInputDisabled}
                  onClick={() => fileInputRef.current?.click()}>
                  <Paperclip size={17} />
                  {imageMode ? "Attach reference images" : "Attach files"}
                </MenuItem>
              )}
              <MenuItem
                as="button"
                type="button"
                className={toolClass}
                disabled={!imageMode && disabled}
                onClick={handleToggleImageMode}>
                <Image size={17} />
                {imageMode ? "Exit image mode" : "Generate image"}
              </MenuItem>
              {imageMode && (
                <MenuItem
                  as="button"
                  type="button"
                  className={toolClass}
                  onClick={() => setShowInspirationPanel(!showInspirationPanel)}>
                  <Lightbulb size={17} />
                  Inspiration library
                </MenuItem>
              )}
              {voiceControls && (
                <MenuItem
                  as="button"
                  type="button"
                  className={toolClass}
                  disabled={!voiceControls.isSupported || (disabled && !voiceControls.isActive)}
                  title={
                    !voiceControls.isSupported ? "Voice not supported in this browser" : undefined
                  }
                  onClick={voiceControls.toggleConversation}>
                  {voiceControls.isActive ? <MicOff size={17} /> : <Mic size={17} />}
                  {voiceControls.isActive ? "Stop voice chat" : "Start voice chat"}
                </MenuItem>
              )}
            </MenuItems>
          </Menu>

          <div className="ml-auto flex min-w-0 items-center gap-1 sm:gap-2">
            {modelSelector}
            {onStop ? (
              <button
                onClick={onStop}
                type="button"
                aria-label="Stop response"
                title="Stop response"
                className="bg-theme-primary hover:bg-theme-accent rounded-xl p-2 text-white shadow-sm transition-colors">
                <Square size={18} fill="currentColor" />
              </button>
            ) : (
              <button
                onClick={handleFormSubmit}
                disabled={isSubmitDisabled}
                type="button"
                aria-label="Send message"
                className={`rounded-xl p-2 transition-all duration-200 ${
                  isSubmitDisabled
                    ? "bg-theme-surface-strong text-theme-muted cursor-not-allowed"
                    : "bg-theme-primary hover:bg-theme-accent text-white shadow-sm hover:scale-105 active:scale-95"
                }`}>
                <Send size={18} />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default InputArea;
