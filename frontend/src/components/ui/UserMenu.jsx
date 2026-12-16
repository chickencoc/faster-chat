import { useAuthState } from "@/state/useAuthState";
import { Menu, MenuButton, MenuItems, MenuItem } from "@headlessui/react";
import { useNavigate } from "@tanstack/react-router";
import { Download, FolderOpen, LayoutGrid, LogOut, Settings, Shield, User } from "lucide-preact";
import { toast } from "sonner";

const links = [
  { to: "/admin", label: "Admin Panel", icon: Shield, adminOnly: true },
  { to: "/settings", label: "Settings", icon: Settings },
  { to: "/import", label: "Import Chats", icon: Download },
  { to: "/gallery", label: "File Storage", icon: FolderOpen },
  { to: "/sites", label: "Sites", icon: LayoutGrid },
];

export const isUserMenuPath = (path) => links.some(({ to }) => to === path);

const DropdownItem = (props) => <MenuItem as="button" {...props} />;

export function UserMenuItems({ pathname, onSelect }) {
  const { user, logout, isLoading } = useAuthState();
  const navigate = useNavigate();
  const Item = pathname ? "button" : DropdownItem;
  const itemStyle =
    "ease-snappy flex w-full cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors duration-75";

  async function handleLogout() {
    try {
      await logout();
    } catch {
      toast.error("Sign out failed. Please try again.");
    }
  }

  return (
    <>
      {links
        .filter(({ adminOnly }) => !adminOnly || user?.role === "admin")
        .map(({ to, label, icon: Icon }) => (
          <Item
            key={to}
            type="button"
            aria-current={pathname === to ? "page" : undefined}
            onClick={() => {
              onSelect?.();
              navigate({ to });
            }}
            className={`${itemStyle} ${
              pathname === to
                ? "bg-theme-primary/10 text-theme-primary font-medium"
                : "text-theme-text-muted hover:bg-theme-surface-strong/50 hover:text-theme-text data-[focus]:bg-theme-surface-strong/50"
            }`}>
            <Icon size={16} />
            <span>{label}</span>
          </Item>
        ))}
      <hr className="border-theme-border mx-2 my-1" />
      <Item
        type="button"
        onClick={handleLogout}
        disabled={isLoading}
        className={`${itemStyle} text-theme-red hover:bg-theme-red/10 data-[focus]:bg-theme-red/10 disabled:opacity-50`}>
        <LogOut size={16} />
        <span>Sign Out</span>
      </Item>
    </>
  );
}

export const UserMenu = () => {
  const user = useAuthState((state) => state.user);

  if (!user) {
    return null;
  }

  return (
    <Menu as="div" className="relative">
      <MenuButton className="chat-header-action" aria-label="User Menu">
        <User size={19} />
      </MenuButton>

      <MenuItems className="bg-theme-surface border-theme-surface-strong animate-in fade-in zoom-in-95 absolute top-full right-0 z-50 mt-2 w-48 overflow-hidden rounded-xl border shadow-lg duration-100">
        <div className="border-theme-surface-strong/50 flex items-center justify-between border-b p-3">
          <span className="text-theme-text text-normal">{user.username}</span>
          {user.role === "admin" && (
            <span className="bg-theme-blue/10 text-theme-blue mt-1 inline-block rounded px-2 py-0.5 text-xs font-medium">
              Admin
            </span>
          )}
        </div>
        <div className="p-1">
          <UserMenuItems />
        </div>
      </MenuItems>
    </Menu>
  );
};
