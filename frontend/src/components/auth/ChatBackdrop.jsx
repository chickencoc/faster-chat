import {
  CircleDashed,
  Moon,
  PanelLeftClose,
  Plus,
  Search,
  Send,
  SquarePen,
  User,
} from "lucide-preact";
import { useAppSettingsQuery } from "@/state/useAppSettings";

const sampleChats = [
  "제주 여행 일정 짜기",
  "주말에 읽을 책 추천",
  "사진 정리하는 방법",
  "홈 카페 레시피",
];

export default function ChatBackdrop() {
  const { data: settings } = useAppSettingsQuery();

  return (
    <div
      aria-hidden="true"
      className="text-theme-text pointer-events-none fixed inset-0 flex overflow-hidden text-sm opacity-60 blur-[3px] select-none">
      <div className="bg-theme-canvas-alt border-theme-border hidden w-72 shrink-0 border-r px-6 py-5 lg:block">
        <div className="mb-6 flex items-center justify-between text-xl font-extrabold">
          {settings?.appName}
          <PanelLeftClose size={18} />
        </div>
        <div className="flex items-center gap-2">
          <div className="bg-theme-primary flex flex-1 items-center justify-center gap-2 rounded-xl py-3 font-semibold text-white">
            <SquarePen size={18} /> New Chat
          </div>
          <CircleDashed size={20} className="mx-2" />
        </div>
        <div className="text-theme-text-muted my-5 flex items-center gap-2 px-2">
          <Search size={16} /> Search chats...
        </div>
        <div className="border-theme-border text-theme-text-muted mb-3 border-t pt-6 text-xs font-bold tracking-wider">
          CHAT
        </div>
        {sampleChats.map((title, index) => (
          <div
            key={title}
            className={`rounded-lg px-3 py-2.5 ${index === 0 ? "bg-theme-primary/10 text-theme-primary" : ""}`}>
            {title}
          </div>
        ))}
      </div>
      <div className="relative flex min-w-0 flex-1 flex-col gap-8 px-6 py-5">
        <div className="flex justify-end gap-3">
          <Moon size={18} />
          <User size={18} />
        </div>
        <div className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-8 leading-7">
          <div className="bg-theme-surface max-w-[85%] self-end rounded-lg rounded-tr-none p-3">
            제주에서 바다를 보며 걷기 좋은 여행 코스를 추천해 줘.
          </div>
          <div>
            <div className="mb-3 font-bold">Assistant</div>
            <p>제주 동쪽의 해안선을 따라 걷는 하루 일정은 어떨까요?</p>
            <p>아침에는 세화 해변에서 시작해 해안길을 따라 하도리까지 걸어 보세요.</p>
          </div>
          <div className="bg-theme-surface max-w-[85%] self-end rounded-lg rounded-tr-none p-3">
            근처에서 일몰을 볼 수 있는 곳도 알려줘.
          </div>
          <p>해 질 무렵에는 서우봉에 올라 함덕 해변을 내려다보세요.</p>
        </div>
        <div className="bg-theme-surface border-theme-border text-theme-text-muted mx-auto mb-1 w-full max-w-4xl rounded-2xl border p-5 shadow-lg">
          Ask anything...
          <div className="mt-5 flex justify-between">
            <Plus size={20} />
            <Send size={18} />
          </div>
        </div>
      </div>
    </div>
  );
}
