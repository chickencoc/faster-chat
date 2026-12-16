import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "@/lib/api";
import { uploadFile } from "@/lib/filesClient";
import { useAuthState } from "@/state/useAuthState";
import { chatKeys, galleryKeys, siteKeys } from "./queryKeys";

export function useFileStorage() {
  const queryClient = useQueryClient();
  const userId = useAuthState((state) => state.user?.id ?? null);
  const queryKey = galleryKeys.list(userId);
  const { data, isLoading, error } = useQuery({
    queryKey,
    queryFn: () => apiFetch("/api/files"),
    enabled: userId !== null,
    staleTime: 0,
  });

  function toggleCachedFavorite(id) {
    queryClient.setQueryData(
      queryKey,
      (old) =>
        old && {
          ...old,
          files: old.files.map((file) =>
            file.id === id ? { ...file, isFavorite: !file.isFavorite } : file
          ),
        }
    );
  }

  const favorite = useMutation({
    mutationFn: (id) =>
      apiFetch(`/api/images/gallery/${encodeURIComponent(id)}/favorite`, { method: "POST" }),
    onMutate: async (id) => {
      await queryClient.cancelQueries({ queryKey });
      toggleCachedFavorite(id);
    },
    onError: (_error, id) => toggleCachedFavorite(id),
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
  });

  const uploadHtml = useMutation({
    mutationFn: ({ file, stem }) => uploadFile(file, { source: "file-storage", stem }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey }),
    onError: (error) => {
      if (error.status === 409) {
        queryClient.invalidateQueries({ queryKey });
      }
    },
  });

  const createSite = useMutation({
    mutationFn: (fileId) =>
      apiFetch("/api/sites", { method: "POST", body: JSON.stringify({ fileId }) }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey });
      queryClient.invalidateQueries({ queryKey: siteKeys.list(userId) });
    },
    onError: () => queryClient.invalidateQueries({ queryKey }),
  });

  const deletion = useMutation({
    mutationFn: (id) => apiFetch(`/api/files/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onError: (error) => {
      if (error.status === 409) {
        queryClient.invalidateQueries({ queryKey });
      }
    },
    onSuccess: async (_result, id) => {
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData(
        queryKey,
        (old) =>
          old && { ...old, files: old.files.filter((file) => file.id !== id), total: old.total - 1 }
      );
      queryClient.removeQueries({ queryKey: ["file", id] });
      queryClient.invalidateQueries({ queryKey: chatKeys.details(userId) });
    },
  });

  return {
    files: data?.files ?? [],
    isLoading,
    error,
    toggleFavorite: favorite.mutate,
    deletion,
    uploadHtml,
    createSite,
  };
}
