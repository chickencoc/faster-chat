import { useMutation, useQuery } from "@tanstack/react-query";
import { apiFetch } from "@/lib/api";
import { providersClient } from "@/lib/providersClient";
import { useUiState } from "@/state/useUiState";
import { CACHE_DURATIONS } from "@faster-chat/shared";

// Resolves the chat model that enhances prompts: the user's explicit
// choice if it's vision-capable, else the preferred model when it supports
// vision, else the first vision-capable text model.
export function usePromptModel(activeModel) {
  const enhanceModelId = useUiState((state) => state.enhanceModelId);
  const preferredModel = useUiState((state) => state.preferredModel);
  const { data } = useQuery({
    queryKey: ["models", "text"],
    queryFn: () => providersClient.getEnabledModelsByType("text"),
    staleTime: CACHE_DURATIONS.IMAGE_MODELS,
  });

  const visionModels = (data?.models || []).filter((m) => m.metadata?.supports_vision);
  const isVision = (id) => visionModels.some((m) => m.model_id === id);
  const fallbackModel = activeModel ?? preferredModel;
  const modelId =
    (isVision(enhanceModelId) ? enhanceModelId : null) ||
    (isVision(fallbackModel) ? fallbackModel : null) ||
    visionModels[0]?.model_id ||
    null;

  return { visionModels, modelId };
}

export function useEnhancePrompt() {
  return useMutation({
    mutationFn: ({ prompt, modelId }) =>
      apiFetch("/api/images/enhance-prompt", {
        method: "POST",
        body: JSON.stringify({ prompt, modelId }),
      }),
  });
}
