import { useState } from "preact/hooks";
import { Dialog, DialogBackdrop, DialogPanel } from "@headlessui/react";
import { ArrowLeft, PanelLeft, X } from "lucide-preact";
import { UserMenuItems } from "@/components/ui/UserMenu";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useReturnToChat } from "@/hooks/useReturnToChat";

export default function UserSidebar({ pathname }) {
  const { returnToChat, isReturning } = useReturnToChat();
  const isMobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const back = (
    <button
      type="button"
      onClick={returnToChat}
      disabled={isReturning}
      className="text-theme-text hover:text-theme-primary ease-snappy flex cursor-pointer items-center gap-2 rounded-lg py-1.5 font-semibold transition-colors duration-75">
      <ArrowLeft size={19} />
      앱으로 돌아가기
    </button>
  );
  const menu = (
    <nav
      aria-label="User Menu"
      className="flex h-full flex-col gap-1 overflow-y-scroll px-3 py-4 select-none [scrollbar-gutter:stable_both-edges]">
      <div className="mb-3 flex items-center justify-between px-3">
        {back}
        {isMobile && (
          <button
            type="button"
            onClick={close}
            className="text-theme-text-muted p-2"
            aria-label="Close Sidebar">
            <X size={19} />
          </button>
        )}
      </div>
      <UserMenuItems pathname={pathname} onSelect={close} />
    </nav>
  );

  if (!isMobile) {
    return (
      <aside className="bg-theme-canvas-alt border-theme-surface-strong fixed inset-y-0 left-0 z-40 w-72 border-r">
        {menu}
      </aside>
    );
  }

  return (
    <>
      <div className="border-theme-border bg-theme-canvas-alt flex shrink-0 items-center gap-4 border-b px-4 py-2">
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="chat-header-action"
          aria-label="Open Sidebar">
          <PanelLeft size={19} />
        </button>
        {back}
      </div>
      <Dialog open={open} onClose={close} aria-label="User Menu" className="relative z-50">
        <DialogBackdrop className="bg-theme-overlay/40 backdrop-blur-xxs fixed inset-0" />
        <DialogPanel className="bg-theme-canvas-alt fixed inset-y-0 left-0 w-72 max-w-full shadow-xl">
          {menu}
        </DialogPanel>
      </Dialog>
    </>
  );
}
