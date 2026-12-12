import { useState, useEffect } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import {
  LayoutDashboard,
  Users,
  Grid3X3,
  FileText,
  CheckSquare,
  User,
  ChevronLeft,
  LogOut,
  BookOpen,
  Calendar,
  Menu,
  X,
} from "lucide-react";
import { Logo, ThemeToggle } from "@/components/ui";
import { useAuth } from "@/hooks/useAuth";
import { UserAvatar } from "@/components/common/UserAvatar";
import { PlatformFeedbackFloatingTrigger } from "@/components/PlatformFeedbackModal";
import { SpinPromptsManagerModal } from "@/components/SpinPromptsManagerModal";

const sidebarNavItems = [
  { to: "/teacher", label: "Dashboard", icon: LayoutDashboard, end: true },
  { to: "/teacher/students", label: "Students", icon: Users },
  { to: "/teacher/groups", label: "Groups", icon: Grid3X3 },
  { to: "/teacher/assignments", label: "Assignments", icon: FileText },
  { to: "/teacher/curriculum", label: "Curriculum", icon: Calendar },
  { to: "/teacher/wordlists", label: "Wordlists", icon: BookOpen },
  { to: "/teacher/submissions", label: "Submissions", icon: CheckSquare },
  { to: "/teacher/profile", label: "Profile", icon: User },
];

const bottomNavItems = [
  { to: "/teacher", label: "Dashboard", icon: LayoutDashboard, end: true },
  { to: "/teacher/groups", label: "Groups", icon: Grid3X3 },
  { to: "/teacher/assignments", label: "Tasks", icon: FileText },
  { to: "/teacher/submissions", label: "Review", icon: CheckSquare },
  { to: "/teacher/profile", label: "Profile", icon: User },
];

export default function TeacherLayout() {
  const { user, logout } = useAuth();
  const location = useLocation();
  const [isCollapsed, setIsCollapsed] = useState(() => {
    return localStorage.getItem("sidebar_collapsed") === "true";
  });
  const [isMobileDrawerOpen, setIsMobileDrawerOpen] = useState(false);
  const [spinPromptsOpen, setSpinPromptsOpen] = useState(false);

  useEffect(() => {
    setIsMobileDrawerOpen(false);
  }, [location.pathname]);

  const toggleSidebar = () => {
    setIsCollapsed((prev) => {
      const next = !prev;
      localStorage.setItem("sidebar_collapsed", String(next));
      return next;
    });
  };

  // Keyboard shortcut: Ctrl + B to toggle sidebar
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") {
        e.preventDefault();
        toggleSidebar();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  return (
    <div className="flex h-dvh max-h-dvh w-full max-w-full overflow-hidden bg-[#FAF7F2] dark:bg-[#0B0F19] font-sans antialiased text-[#1F2937] dark:text-zinc-100 transition-colors">
      {/* Desktop Sidebar (lg:flex, hidden on tablet and mobile) */}
      <aside
        className={`hidden flex-col border-r border-[#E8DFD3] dark:border-white/[0.08] bg-[#F5EFE6] dark:bg-[#111827] py-5 lg:flex shrink-0 transition-all duration-300 ease-[cubic-bezier(0.4,0,0.2,1)] relative z-40 ${
          isCollapsed ? "w-16 px-2" : "w-64 px-4"
        }`}
      >
        {/* Sidebar Header */}
        <div className={`mb-6 flex items-center ${isCollapsed ? "flex-col gap-3 justify-center" : "justify-between px-2"}`}>
          {!isCollapsed ? (
            <div className="flex items-center gap-3 min-w-0">
              <Logo className="h-8 w-8 text-xs shrink-0" />
              <div className="min-w-0">
                <p className="text-sm font-bold leading-tight text-zinc-900 dark:text-white tracking-tight truncate">
                  {user?.full_name || user?.username || "Teacher"}
                </p>
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">Examiner Desk</p>
              </div>
            </div>
          ) : (
            <Logo className="h-8 w-8 text-xs shrink-0 mx-auto" />
          )}

          <button
            type="button"
            onClick={toggleSidebar}
            title={isCollapsed ? "Expand Sidebar (Ctrl + B)" : "Collapse Sidebar (Ctrl + B)"}
            className={`p-1.5 rounded-xl text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition active:scale-95 ${
              isCollapsed ? "mx-auto block" : "shrink-0 ml-1"
            }`}
          >
            <ChevronLeft
              className={`w-4 h-4 transition-transform duration-300 ${isCollapsed ? "rotate-180" : ""}`}
            />
          </button>
        </div>

        {/* Navigation Items */}
        <nav className="flex-1 space-y-1 overflow-y-auto pr-0.5">
          {sidebarNavItems.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  `group relative flex min-h-[44px] items-center rounded-xl py-2.5 text-sm font-medium transition-all active:scale-[0.98] ${
                    isCollapsed ? "justify-center px-0" : "justify-start px-3 gap-3"
                  } ${
                    isActive
                      ? "bg-[#FF8C42] text-white shadow-sm shadow-[#FF8C42]/25 font-semibold"
                      : "text-[#4B5563] dark:text-zinc-400 hover:bg-white/80 dark:hover:bg-zinc-800 hover:text-[#1F2937] dark:hover:text-white"
                  }`
                }
              >
                <Icon className="w-5 h-5 shrink-0" />
                {!isCollapsed && <span className="truncate">{item.label}</span>}

                {/* Floating Tooltip on Hover when Collapsed */}
                {isCollapsed && (
                  <span className="fixed ml-14 px-2.5 py-1 bg-slate-900 text-white text-xs font-medium rounded-md shadow-xl opacity-0 group-hover:opacity-100 pointer-events-none transition-opacity duration-150 z-50 whitespace-nowrap">
                    {item.label}
                  </span>
                )}
              </NavLink>
            );
          })}

          {/* Dedicated Spin Prompts Launcher */}
          <div className="pt-2">
            <button
              type="button"
              onClick={() => setSpinPromptsOpen(true)}
              className={`w-full group relative flex items-center rounded-xl py-2.5 text-sm font-semibold transition-all active:scale-[0.98] cursor-pointer ${
                isCollapsed
                  ? "justify-center px-0 text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/40"
                  : "justify-start px-3 gap-3 text-indigo-700 dark:text-indigo-300 bg-indigo-50/80 hover:bg-indigo-100 dark:bg-indigo-950/40 dark:hover:bg-indigo-900/50 border border-indigo-200/80 dark:border-indigo-800/60 shadow-2xs"
              }`}
              title="Speaking & Writing Spin Prompts Manager"
            >
              <span className="text-base shrink-0">🎡</span>
              {!isCollapsed && <span className="truncate">Spin Prompts</span>}
              {isCollapsed && (
                <span className="fixed ml-14 px-2.5 py-1 bg-slate-900 text-white text-xs font-medium rounded-md shadow-xl opacity-0 group-hover:opacity-100 pointer-events-none transition-opacity duration-150 z-50 whitespace-nowrap">
                  Spin Prompts Manager
                </span>
              )}
            </button>
          </div>
        </nav>

        {/* Sidebar Footer */}
        <div
          className={`mt-4 pt-4 border-t border-zinc-200/80 dark:border-zinc-800 flex items-center ${
            isCollapsed ? "flex-col gap-3 justify-center" : "justify-between"
          }`}
        >
          {isCollapsed ? (
            <>
              <button
                type="button"
                onClick={() => logout()}
                title="Logout"
                className="p-2 rounded-xl text-zinc-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition active:scale-95 group relative"
              >
                <LogOut className="w-4 h-4" />
                <span className="fixed ml-12 px-2.5 py-1 bg-slate-900 text-white text-xs font-medium rounded-md shadow-xl opacity-0 group-hover:opacity-100 pointer-events-none transition-opacity duration-150 z-50 whitespace-nowrap">
                  Logout
                </span>
              </button>
              <ThemeToggle />
            </>
          ) : (
            <>
              <div className="flex flex-col gap-1">
                <span className="text-[10px] font-semibold uppercase tracking-widest text-zinc-400 dark:text-zinc-600 px-1">English Life LMS</span>
                <button
                  onClick={() => logout()}
                  className="rounded-xl px-3 py-2 text-left text-sm font-medium text-zinc-500 dark:text-zinc-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 hover:text-rose-600 dark:hover:text-rose-400 transition active:scale-95 flex items-center gap-2"
                >
                  <LogOut className="w-4 h-4" />
                  <span>Sign Out</span>
                </button>
              </div>
              <ThemeToggle />
            </>
          )}
        </div>
      </aside>

      {/* Main Content Area: Viewport-Confined Container */}
      <div className="flex min-w-0 flex-1 flex-col h-full overflow-hidden">
        {/* Tablet & Mobile Header (lg:hidden) */}
        <header className="flex h-16 items-center justify-between gap-2 border-b border-[#E8DFD3] dark:border-white/[0.08] bg-[#F5EFE6]/95 dark:bg-[#111827]/90 backdrop-blur-md px-3 sm:px-6 lg:hidden shrink-0 sticky top-0 z-30">
          <div className="flex items-center gap-2 min-w-0 flex-1 overflow-hidden">
            <button
              type="button"
              onClick={() => setIsMobileDrawerOpen(true)}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center -ml-1 rounded-xl text-[#4B5563] dark:text-zinc-300 hover:bg-white/70 dark:hover:bg-zinc-800 transition active:scale-95 shrink-0"
              title="Open Navigation Menu"
              aria-label="Open Navigation Menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <Logo className="h-7 w-7 text-xs shrink-0" />
            <div className="min-w-0">
              <span className="font-bold text-[#1F2937] dark:text-white block leading-tight text-sm tracking-tight truncate max-w-[110px] sm:max-w-xs">
                {user?.full_name || user?.username || "Teacher"}
              </span>
              <span className="text-[10px] text-[#6B7280] dark:text-zinc-400 block truncate">Examiner Desk</span>
            </div>
          </div>
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setSpinPromptsOpen(true)}
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-[#D96518] dark:text-amber-300 hover:bg-white/80 dark:hover:bg-zinc-800 transition active:scale-95 cursor-pointer"
              title="Spin Prompts Manager"
              aria-label="Spin Prompts Manager"
            >
              <span className="text-base">🎡</span>
            </button>
            <ThemeToggle />
            <NavLink
              to="/teacher/profile"
              className="flex items-center active:scale-95 transition-transform"
              title="Teacher Profile"
            >
              <UserAvatar
                src={user?.avatar_url}
                name={user?.full_name || user?.username || user?.email}
                size="sm"
              />
            </NavLink>
            <button
              type="button"
              onClick={() => logout()}
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-[#6B7280] hover:text-rose-600 dark:text-zinc-400 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition active:scale-95"
              title="Sign Out (Logout)"
              aria-label="Logout"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* Desktop Header (lg:flex) */}
        <header className="hidden items-center justify-between border-b border-[#E8DFD3] dark:border-white/[0.08] bg-[#F5EFE6]/95 dark:bg-[#111827]/90 backdrop-blur-md px-8 py-3.5 lg:flex shrink-0 sticky top-0 z-30">
          <div className="flex items-center gap-3">
            <span className="text-xs font-semibold uppercase tracking-wider text-[#6B7280] dark:text-zinc-400">
              Examiner Desk / Teacher Portal
            </span>
            <button
              type="button"
              onClick={() => setSpinPromptsOpen(true)}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-white hover:bg-[#FFF8F2] dark:bg-zinc-800 dark:hover:bg-zinc-700 active:scale-95 text-[#1F2937] dark:text-white border border-[#E8DFD3] dark:border-zinc-700 px-3.5 py-1.5 text-xs font-semibold transition shadow-2xs cursor-pointer"
              title="Open Speaking & Writing Spin Prompts Manager"
            >
              <span>🎡</span>
              <span>Spin Prompts</span>
            </button>
          </div>
          <div className="flex items-center gap-4">
            <NavLink
              to="/teacher/profile"
              className="flex items-center gap-2.5 group active:scale-95 transition-transform"
              title="View Teacher Profile"
            >
              <UserAvatar
                src={user?.avatar_url}
                name={user?.full_name || user?.username || user?.email}
                size="sm"
              />
              <div className="text-left hidden xl:block">
                <p className="text-xs font-semibold text-[#1F2937] dark:text-white leading-tight group-hover:text-[#FF8C42] transition">
                  {user?.full_name || user?.username || "Instructor"}
                </p>
                <p className="text-[10px] text-[#6B7280] font-mono">
                  {user?.email}
                </p>
              </div>
            </NavLink>
            <ThemeToggle />
            <button
              onClick={() => logout()}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[#E8DFD3] dark:border-white/[0.1] bg-white dark:bg-zinc-800 px-3 py-1.5 text-xs font-medium text-[#1F2937] dark:text-zinc-200 hover:bg-[#FFF8F2] dark:hover:bg-zinc-700 transition shadow-2xs active:scale-95"
              title="Sign out of your account"
            >
              <LogOut className="h-3.5 w-3.5 text-[#6B7280]" />
              <span>Logout</span>
            </button>
          </div>
        </header>

        {/* Content Container: Right-aligned ultra-slim stealth scrollbar */}
        <main className="flex-1 overflow-y-auto overflow-x-hidden scroll-container-right p-3 sm:p-6 lg:p-8 pb-28 sm:pb-24 lg:pb-8">
          <div className="max-w-7xl mx-auto w-full">
            <Outlet />
          </div>
        </main>
      </div>

      {/* Mobile Slide-Over Navigation Drawer (exposes all 8 Teacher pages + Spin Prompts) */}
      {isMobileDrawerOpen && (
        <div
          className="fixed inset-0 z-[60] lg:hidden flex"
          role="dialog"
          aria-modal="true"
          aria-label="Teacher Navigation Drawer"
        >
          <div
            className="fixed inset-0 bg-black/50 backdrop-blur-sm"
            onClick={() => setIsMobileDrawerOpen(false)}
          />
          <aside className="relative z-10 w-72 max-w-[85vw] h-full bg-white dark:bg-[#111827] border-r border-zinc-200 dark:border-zinc-800 flex flex-col py-5 px-4 shadow-2xl">
            <div className="flex items-center justify-between mb-5 px-1">
              <div className="flex items-center gap-2.5 min-w-0">
                <Logo className="h-8 w-8 text-xs shrink-0" />
                <div className="min-w-0">
                  <p className="text-sm font-bold text-zinc-900 dark:text-white truncate">
                    {user?.full_name || user?.username || "Teacher"}
                  </p>
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400">Examiner Desk</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsMobileDrawerOpen(false)}
                className="p-2 rounded-xl text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                aria-label="Close navigation menu"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <nav className="flex-1 overflow-y-auto space-y-1">
              {sidebarNavItems.map((item) => {
                const Icon = item.icon;
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.end}
                    onClick={() => setIsMobileDrawerOpen(false)}
                    className={({ isActive }) =>
                      `flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition ${
                        isActive
                          ? "bg-indigo-600 text-white shadow-md shadow-indigo-600/25 font-semibold"
                          : "text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-white"
                      }`
                    }
                  >
                    <Icon className="w-5 h-5 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </NavLink>
                );
              })}

              <div className="pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setIsMobileDrawerOpen(false);
                    setSpinPromptsOpen(true);
                  }}
                  className="w-full flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold text-indigo-700 dark:text-indigo-300 bg-indigo-50/80 hover:bg-indigo-100 dark:bg-indigo-950/40 dark:hover:bg-indigo-900/50 border border-indigo-200/80 dark:border-indigo-800/60"
                >
                  <span className="text-base shrink-0">🎡</span>
                  <span>Spin Prompts Manager</span>
                </button>
              </div>
            </nav>

            <div className="mt-4 pt-4 border-t border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
              <button
                type="button"
                onClick={() => {
                  setIsMobileDrawerOpen(false);
                  logout();
                }}
                className="rounded-xl px-3 py-2 text-sm font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 flex items-center gap-2"
              >
                <LogOut className="w-4 h-4" />
                <span>Sign Out</span>
              </button>
              <ThemeToggle />
            </div>
          </aside>
        </div>
      )}

      {/* Fixed Mobile Bottom App Bar (Native App Navigation) */}
      <nav
        aria-label="Mobile Navigation"
        className="fixed bottom-0 left-0 right-0 z-40 flex lg:hidden bg-white/95 dark:bg-[#111827]/95 backdrop-blur-xl border-t border-zinc-200/80 dark:border-zinc-800/80 px-2 py-1.5 justify-around items-center shadow-[0_-4px_20px_rgba(0,0,0,0.06)] pb-[max(0.5rem,env(safe-area-inset-bottom))]"
      >
        <div className="flex items-center justify-around w-full max-w-md mx-auto">
          {bottomNavItems.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) =>
                `flex flex-col items-center justify-center min-w-[56px] py-1 px-1 transition-all duration-150 active:scale-95 select-none ${
                  isActive
                    ? "text-indigo-600 dark:text-indigo-400 font-semibold"
                    : "text-zinc-400 dark:text-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-300"
                }`
              }
            >
              {({ isActive }) => (
                <>
                  <div
                    className={`p-1 rounded-xl transition ${
                      isActive ? "bg-indigo-50 dark:bg-indigo-950/50" : ""
                    }`}
                  >
                    <item.icon className="h-[18px] w-[18px]" strokeWidth={isActive ? 2.5 : 1.75} />
                  </div>
                  <span className="text-[10px] leading-tight mt-0.5 tracking-tight truncate max-w-full">
                    {item.label}
                  </span>
                  {isActive && (
                    <span className="h-1 w-1 rounded-full bg-indigo-600 dark:bg-indigo-400 mt-0.5 animate-in zoom-in duration-150" />
                  )}
                </>
              )}
            </NavLink>
          ))}
        </div>
      </nav>

      {/* Platform Feedback Floating Trigger */}
      <PlatformFeedbackFloatingTrigger />

      {/* Global Teacher Spin Prompts Manager Modal */}
      <SpinPromptsManagerModal
        open={spinPromptsOpen}
        onClose={() => setSpinPromptsOpen(false)}
      />
    </div>
  );
}
