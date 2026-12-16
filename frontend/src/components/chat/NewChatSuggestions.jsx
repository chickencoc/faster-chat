import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight } from "lucide-preact";
import { chatsClient } from "@/lib/chatsClient";
import { useAuthState } from "@/state/useAuthState";
import { useUiState } from "@/state/useUiState";

export default function NewChatSuggestions({ chatId }) {
  const userId = useAuthState((state) => state.user?.id);
  const isDraft = useUiState((state) => state.draftChat?.id === chatId);
  const { data: personal, isFetchedAfterMount: personalReady } = useQuery({
    queryKey: ["personalSuggestion", userId, chatId],
    queryFn: chatsClient.getPersonalSuggestion,
    enabled: isDraft && !!userId,
    retry: false,
    refetchOnWindowFocus: false,
    staleTime: 0,
  });
  const { data: issues, isFetchedAfterMount: issuesReady } = useQuery({
    queryKey: ["issueSuggestions"],
    queryFn: chatsClient.getIssueSuggestions,
    enabled: isDraft && !!userId,
    refetchInterval: (query) => query.state.data?.refreshInMs ?? false,
    staleTime: 0,
  });
  const topics = [personal?.suggestion, ...(issues?.topics ?? [])].filter(Boolean);

  function chooseTopic(prompt) {
    const ui = useUiState.getState();
    ui.setImageMode(false);
    ui.setPendingPrompt(prompt);
  }

  return (
    <div className="mx-auto flex max-w-xl flex-col items-center pt-[12dvh] pb-8">
      <h2 className="text-theme-text text-center text-xl font-semibold tracking-tight sm:text-2xl">
        오늘은 무슨 이야기를 나눠볼까요?
      </h2>
      {personalReady && issuesReady && topics.length > 0 && (
        <ul className="divide-theme-border motion-safe:animate-in motion-safe:fade-in mt-6 w-full divide-y duration-500 ease-out motion-safe:transform-gpu">
          {topics.map(({ question, prompt }) => (
            <li key={question}>
              <button
                type="button"
                onClick={() => chooseTopic(prompt)}
                className="text-theme-text-muted hover:text-theme-text hover:bg-theme-surface flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg px-3 py-3.5 text-left text-sm leading-relaxed break-keep transition-colors duration-150">
                {question}
                <ArrowUpRight className="shrink-0" size={16} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
