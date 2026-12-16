import { useIsMobile } from "@/hooks/useIsMobile";
import { useUiState } from "@/state/useUiState";
import { PanelLeft } from "lucide-preact";

export default function SidebarToolbar() {
  const isMobile = useIsMobile();
  const visible = useUiState((state) => (isMobile ? !state.sidebarOpen : state.sidebarCollapsed));
  const open = useUiState((state) =>
    isMobile ? state.toggleSidebar : state.toggleSidebarCollapse
  );

  if (!visible) {
    return null;
  }

  return (
    <button
      type="button"
      onClick={open}
      title="Open Sidebar"
      aria-label="Open Sidebar"
      className="chat-header-action">
      <PanelLeft size={19} />
    </button>
  );
}
