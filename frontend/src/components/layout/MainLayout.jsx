import { useUiState } from "@/state/useUiState";
import { useKeyboardShortcuts } from "@/hooks/useKeyboardShortcuts";
import { isUserMenuPath } from "@/components/ui/UserMenu";
import Sidebar from "./Sidebar";
import UserSidebar from "./UserSidebar";
import UpdateBanner from "./UpdateBanner";

const MainLayout = ({ pathname, children }) => {
  const sidebarCollapsed = useUiState((state) => state.sidebarCollapsed);
  const showUserMenu = isUserMenuPath(pathname);
  useKeyboardShortcuts({ chatSidebar: !showUserMenu });

  return (
    <div className="bg-theme-background flex h-dvh w-full flex-col md:flex-row">
      {showUserMenu ? <UserSidebar pathname={pathname} /> : <Sidebar />}

      {/* Main Content - shifts left when sidebar collapses */}
      <main
        className={`bg-theme-background ease-snappy relative z-0 flex min-h-0 min-w-0 flex-1 flex-col md:transition-[margin] md:duration-300 ${
          !showUserMenu && sidebarCollapsed ? "ml-0" : "md:ml-72"
        }`}>
        <UpdateBanner />
        {children}
      </main>
    </div>
  );
};

export default MainLayout;
