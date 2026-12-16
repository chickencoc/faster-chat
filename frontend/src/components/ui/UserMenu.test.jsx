import { fireEvent, render, screen } from "@testing-library/preact";
import { expect, test, vi } from "vitest";
import { isUserMenuPath, UserMenuItems } from "./UserMenu";

const auth = { user: { role: "member" }, logout: vi.fn() };
const navigate = vi.fn();
vi.mock("@/state/useAuthState", () => ({ useAuthState: () => auth }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));

test("the account sidebar highlights the current page and separates sign out", () => {
  const close = vi.fn();
  auth.user.role = "member";
  render(<UserMenuItems pathname="/sites" onSelect={close} />);
  expect(screen.getAllByRole("button").map((item) => item.textContent)).toEqual([
    "File Storage",
    "Sites",
    "Settings",
    "Import Chats",
    "Sign Out",
  ]);
  expect(screen.getByRole("button", { current: "page" }).textContent).toBe("Sites");
  fireEvent.click(screen.getByRole("button", { name: "File Storage" }));
  expect(close).toHaveBeenCalledOnce();
  expect(navigate).toHaveBeenCalledWith({ to: "/gallery" });
  const signOut = screen.getByRole("button", { name: "Sign Out" });
  expect(signOut.previousElementSibling).toBe(screen.getByRole("separator"));
  fireEvent.click(signOut);
  expect(auth.logout).toHaveBeenCalledOnce();
});

test("admin navigation covers all user menu pages and excludes chat and projects", () => {
  auth.user.role = "admin";
  render(<UserMenuItems pathname="/admin" />);
  expect(screen.getByRole("button", { current: "page" }).textContent).toBe("Admin Panel");
  for (const path of ["/admin", "/settings", "/import", "/gallery", "/sites"]) {
    expect(isUserMenuPath(path)).toBe(true);
  }
  expect(isUserMenuPath("/chat/new")).toBe(false);
  expect(isUserMenuPath("/folder/1")).toBe(false);
});
