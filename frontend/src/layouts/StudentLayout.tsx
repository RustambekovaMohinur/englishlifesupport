import { useState, useEffect, useCallback, Suspense } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import {
  LayoutDashboard,
  BookOpen,
  CheckSquare,
  Trophy,
  Flame,
  User,
  ChevronLeft,
  LogOut,
  Clock,
  Layers,
  Users,
  MessageSquare,
  Menu,
  X,
  Star,
  BookMarked,
} from "lucide-react";
import { Logo, ThemeToggle } from "@/components/ui";
import { useAuth } from "@/hooks/useAuth";
import { useTheme } from "@/contexts/ThemeContext";
import { getMyPremiumStatus, getStudentDashboard } from "@/services/lmsService";
import { UserAvatar } from "@/components/common/UserAvatar";
import { PlatformFeedbackFloatingTrigger, PlatformFeedbackModal } from "@/components/PlatformFeedbackModal";
import { StudentSpinPracticeModal } from "@/components/StudentSpinPracticeModal";
import { SubmissionCelebrationOverlay } from "@/components/SubmissionCelebrationOverlay";
import { listPastDeadlineAssignments } from "@/services/lmsService";
import { PageLoadingFallback } from "@/components/common/PageLoadingFallback";

const sidebarNavItems = [
  { to: "/student", label: "Dashboard", icon: LayoutDashboard, end: true, hasBadge: false },
  { to: "/student/assignments", label: "My Assignments", icon: BookOpen, hasBadge: false },
  { to: "/student/vocabulary", label: "Vocabulary Decks", icon: Layers, hasBadge: false },
  { to: "/student/mistakes", label: "Mistake Bank", icon: BookMarked, hasBadge: false },
  { to: "/student/past-deadlines", label: "Past Deadlines", icon: Clock, hasBadge: true },
  { to: "/student/submissions", label: "My Submissions", icon: CheckSquare, hasBadge: false },
  { to: "/student/results", label: "My Results", icon: Trophy, hasBadge: false },
  { to: "/student/progress", label: "My Progress", icon: Flame, hasBadge: false },
  { to: "/student/chat", label: "Messages", icon: MessageSquare, hasBadge: false },
  { to: "/student/social", label: "Community & Notes", icon: Users, hasBadge: false },
  { to: "/student/profile", label: "Profile", icon: User, hasBadge: false },
];

// Clean, 4-item mobile bottom nav + 5th Menu toggle button (zero overflow or truncation)
const bottomNavItems = [
  { to: "/student", label: "Home", icon: LayoutDashboard, end: true, hasBadge: false },
  { to: "/student/assignments", label: "Tasks", icon: BookOpen, hasBadge: false },
  { to: "/student/vocabulary", label: "Cards", icon: Layers, hasBadge: false },
  { to: "/student/chat", label: "Chat", icon: MessageSquare, hasBadge: false },
];

export default function StudentLayout() {
  const { user, logout } = useAuth();
  const { setPlan } = useTheme();
  const [starBalance, setStarBalance] = useState<number>(0);
  const [starPulse, setStarPulse] = useState(false);
  const [isMobileDrawerOpen, setIsMobileDrawerOpen] = useState(false);
  const [isFeedbackModalOpen, setIsFeedbackModalOpen] = useState(false);
  const [isSpinPracticeOpen, setIsSpinPracticeOpen] = useState(false);
  const location = useLocation();

  const isSubmitPage = location.pathname.includes("/submit");

  const [isCollapsed, setIsCollapsed] = useState(() => {
    return localStorage.getItem("sidebar_collapsed") === "true";
  });

  const toggleSidebar = useCallback(() => {
    setIsCollapsed((prev) => {
      const next = !prev;
      localStorage.setItem("sidebar_collapsed", String(next));
      return next;
    });
  }, []);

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

  // Load plan and current star balance
  useEffect(() => {
    getMyPremiumStatus()
      .then((s) => { setPlan(s.premium_plan); })
      .catch(() => {});
    getStudentDashboard()
      .then((d) => {
        if (typeof d?.total_stars === "number") setStarBalance(d.total_stars);
      })
      .catch(() => {});
  }, [user?.id, setPlan]);

  const handleStarsAwarded = useCallback((earned: number) => {
    setStarBalance((prev) => prev + earned);
    setStarPulse(true);
    window.setTimeout(() => setStarPulse(false), 1600);
  }, []);

  // Dynamic Overdue Count for "Past Deadlines" nav badge
  const [overdueCount, setOverdueCount] = useState<number>(0);

  useEffect(() => {
    listPastDeadlineAssignments()
      .then((tasks) => {
        const pending = tasks.filter((t) => {
          const isMissing = !t.submission_status && !t.submission_id;
          return isMissing || t.detailed_status === "OVERDUE / PENDING_LATE";
        }).length;
        setOverdueCount(pending);
      })
      .catch(() => {});
  }, [user?.id]);

  // Close mobile drawer on navigation
  useEffect(() => {
    setIsMobileDrawerOpen(false);
  }, [location.pathname]);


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
                  {user?.full_name || user?.username || "Student"}
                </p>
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">Student Portal</p>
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

        {/* Quick Spin Practice Launcher */}
        <div className="mb-3">
          <button
            type="button"
            onClick={() => setIsSpinPracticeOpen(true)}
            className={`group relative w-full min-h-[44px] flex items-center rounded-xl py-2.5 text-sm font-semibold transition-all active:scale-[0.98] cursor-pointer ${
              isCollapsed ? "justify-center px-0" : "justify-start px-3 gap-3"
            } bg-white hover:bg-[#FFF8F2] dark:bg-zinc-800/80 dark:hover:bg-zinc-700 text-[#1F2937] dark:text-white border border-[#E8DFD3] dark:border-zinc-700 shadow-xs`}
            title="Open Speaking & Writing Spin Practice"
          >
            <span className="text-base shrink-0">🎡</span>
            {!isCollapsed && (
              <div className="flex items-center justify-between flex-1 min-w-0">
                <span className="truncate">Spin Practice</span>
                <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[#FFF8F2] text-[#D96518] border border-[#FED7AA]">
                  IELTS
                </span>
              </div>
            )}
            {isCollapsed && (
              <span className="fixed ml-14 px-2.5 py-1 bg-[#1F2937] text-white text-xs font-medium rounded-md shadow-xl opacity-0 group-hover:opacity-100 pointer-events-none transition-opacity duration-150 z-50 whitespace-nowrap">
                Spin Practice
              </span>
            )}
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
                <div className="relative flex items-center shrink-0">
                  <Icon className="w-5 h-5" />
                  {isCollapsed && item.hasBadge && overdueCount > 0 && (
                    <span className="absolute -top-1 -right-1 flex h-2.5 w-2.5">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-75"></span>
                      <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-rose-500"></span>
                    </span>
                  )}
                </div>
                {!isCollapsed && (
                  <div className="flex items-center justify-between flex-1 min-w-0">
                    <span className="truncate">{item.label}</span>
                    {item.hasBadge && overdueCount > 0 && (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold font-mono bg-rose-500 text-white shadow-xs">
                        {overdueCount}
                      </span>
                    )}
                  </div>
                )}

                {/* Floating Tooltip on Hover when Collapsed */}
                {isCollapsed && (
                  <span className="fixed ml-14 px-2.5 py-1 bg-slate-900 text-white text-xs font-medium rounded-md shadow-xl opacity-0 group-hover:opacity-100 pointer-events-none transition-opacity duration-150 z-50 whitespace-nowrap">
                    {item.label} {item.hasBadge && overdueCount > 0 ? `(${overdueCount} missing)` : ""}
                  </span>
                )}
              </NavLink>
            );
          })}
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
              <button
                onClick={() => logout()}
                className="rounded-xl px-3 py-2 text-left text-sm font-medium text-zinc-500 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-white transition active:scale-95 flex items-center gap-2"
              >
                <LogOut className="w-4 h-4" />
                <span>Logout</span>
              </button>
              <ThemeToggle />
            </>
          )}
        </div>
      </aside>

      {/* Main Content Area: Viewport-Confined Container */}
      <div className="flex min-w-0 flex-1 flex-col h-full overflow-hidden">
        {/* Tablet & Mobile Header (lg:hidden) */}
        {!isSubmitPage && (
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
                <span className="font-bold text-[#1F2937] dark:text-white block leading-tight text-sm tracking-tight truncate max-w-[100px] sm:max-w-xs">
                  {user?.full_name || user?.username || "Student"}
                </span>
                <span className="text-[10px] text-[#6B7280] dark:text-zinc-400 block truncate">Student Portal</span>
              </div>
            </div>
            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
              <div
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white dark:bg-zinc-800 border border-[#E8DFD3] dark:border-zinc-700 text-xs font-bold text-[#D96518] dark:text-amber-300 transition-transform ${
                  starPulse ? "scale-110 ring-2 ring-[#FF8C42]/50" : ""
                }`}
                title="Your Star Balance"
              >
                <Star className="w-3.5 h-3.5 fill-[#FF8C42] text-[#FF8C42]" />
                <span>{starBalance}</span>
              </div>
              <ThemeToggle />
              <NavLink
                to="/student/profile"
                className="flex items-center active:scale-95 transition-transform"
                title="Profile"
              >
                <UserAvatar
                  src={user?.avatar_url}
                  name={user?.full_name || user?.username || user?.email}
                  size="sm"
                />
              </NavLink>
            </div>
          </header>
        )}

        {/* Desktop Header (lg:flex) */}
        <header className="hidden items-center justify-between border-b border-[#E8DFD3] dark:border-white/[0.08] bg-[#F5EFE6]/95 dark:bg-[#111827]/90 backdrop-blur-md px-8 py-3.5 lg:flex shrink-0 sticky top-0 z-30">
          <div className="flex items-center gap-3">
            <span className="text-xs font-semibold uppercase tracking-wider text-[#6B7280] dark:text-zinc-400">
              Student Portal
            </span>
          </div>
          <div className="flex items-center gap-3.5">
            <div
              id="student-star-counter"
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white dark:bg-zinc-800 border border-[#E8DFD3] dark:border-zinc-700 text-xs font-bold text-[#D96518] dark:text-amber-300 shadow-2xs transition-transform ${
                starPulse ? "scale-110 ring-2 ring-[#FF8C42]/50" : ""
              }`}
              title="Your Star Balance"
            >
              <Star className="w-3.5 h-3.5 fill-[#FF8C42] text-[#FF8C42]" />
              <span>{starBalance} Stars</span>
            </div>
            <NavLink
              to="/student/profile"
              className="flex items-center gap-2.5 group active:scale-95 transition-transform"
              title="View your profile"
            >
              <UserAvatar
                src={user?.avatar_url}
                name={user?.full_name || user?.username || user?.email}
                size="sm"
              />
              <div className="text-left hidden xl:block">
                <p className="text-xs font-semibold text-[#1F2937] dark:text-white leading-tight group-hover:text-[#FF8C42] transition">
                  {user?.full_name || user?.username || "Student"}
                </p>
                <p className="text-[10px] text-[#6B7280] font-mono">
                  {user?.email}
                </p>
              </div>
            </NavLink>
            <button
              type="button"
              onClick={() => setIsSpinPracticeOpen(true)}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[#FF8C42] hover:bg-[#F07828] active:scale-95 text-white px-3.5 py-1.5 text-xs font-semibold transition shadow-xs cursor-pointer"
              title="Open Speaking & Writing Spin Practice Wheel"
            >
              <span>🎡</span>
              <span>Spin Practice</span>
            </button>
            <ThemeToggle />
            <button
              onClick={() => logout()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-black/[0.08] dark:border-white/[0.1] px-3 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-white transition shadow-xs active:scale-95"
              title="Sign out of your account"
            >
              <LogOut className="h-3.5 w-3.5 text-zinc-500" />
              <span>Logout</span>
            </button>
          </div>
        </header>

        {/* Content Container: ONLY this element scrolls vertically! */}
        <main
          className={`flex-1 overflow-y-auto overflow-x-hidden ${
            isSubmitPage ? "p-0 pb-0" : "p-3 sm:p-6 lg:p-8 pb-28 sm:pb-24 lg:pb-8"
          } scrollbar-none`}
        >
          <Suspense fallback={<PageLoadingFallback />}>
            <Outlet />
          </Suspense>
        </main>
      </div>

      {/* Fixed Mobile Bottom App Bar (Native App Navigation) */}
      {!isSubmitPage && (
        <nav
          aria-label="Mobile Navigation"
          className="fixed bottom-0 left-0 right-0 z-40 block lg:hidden bg-[#F5EFE6]/95 dark:bg-[#111827]/95 backdrop-blur-xl border-t border-[#E8DFD3] dark:border-zinc-800/80 px-2 py-1.5 shadow-[0_-4px_20px_rgba(31,41,55,0.06)] pb-[max(0.5rem,env(safe-area-inset-bottom))]"
        >
          <div className="flex items-center justify-around w-full max-w-md mx-auto">
            {bottomNavItems.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  `flex flex-col min-h-[44px] items-center justify-center flex-1 py-1 px-1 transition-all duration-150 active:scale-95 select-none ${
                    isActive
                      ? "text-[#FF8C42] font-semibold"
                      : "text-[#6B7280] dark:text-zinc-500 hover:text-[#1F2937] dark:hover:text-zinc-300"
                  }`
                }
              >
                {({ isActive }) => (
                  <>
                    <div
                      className={`relative p-1 rounded-xl transition ${
                        isActive ? "bg-indigo-50 dark:bg-indigo-950/50" : ""
                      }`}
                    >
                      <item.icon className="h-[18px] w-[18px]" strokeWidth={isActive ? 2.5 : 1.75} />
                      {item.hasBadge && overdueCount > 0 && (
                        <span className="absolute -top-0.5 -right-0.5 flex h-2 w-2">
                          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-75"></span>
                          <span className="relative inline-flex rounded-full h-2 w-2 bg-rose-500"></span>
                        </span>
                      )}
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

            {/* 5th Mobile Bottom Bar Item: Standard Hamburger Menu Trigger */}
            <button
              type="button"
              onClick={() => setIsMobileDrawerOpen(true)}
              className={`flex flex-col items-center justify-center flex-1 py-1 px-1 transition-all duration-150 active:scale-95 select-none ${
                isMobileDrawerOpen
                  ? "text-indigo-600 dark:text-indigo-400 font-semibold"
                  : "text-zinc-400 dark:text-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-300"
              }`}
              aria-label="Open Navigation Menu"
            >
              <div className="relative p-1 rounded-xl">
                <Menu className="h-[18px] w-[18px]" strokeWidth={isMobileDrawerOpen ? 2.5 : 1.75} />
                {overdueCount > 0 && (
                  <span className="absolute -top-0.5 -right-0.5 flex h-2 w-2">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-75"></span>
                    <span className="relative inline-flex rounded-full h-2 w-2 bg-rose-500"></span>
                  </span>
                )}
              </div>
              <span className="text-[10px] leading-tight mt-0.5 tracking-tight truncate max-w-full">
                Menu
              </span>
            </button>
          </div>
        </nav>
      )}

      {/* Slide-out Mobile Navigation Drawer (Full Menu Collapse) */}
      {isMobileDrawerOpen && (
        <div className="fixed inset-0 z-50 lg:hidden">
          {/* Backdrop overlay */}
          <div
            className="fixed inset-0 bg-black/60 backdrop-blur-xs transition-opacity animate-in fade-in duration-200"
            onClick={() => setIsMobileDrawerOpen(false)}
          />

          {/* Drawer container */}
          <div className="fixed inset-y-0 left-0 w-full max-w-xs bg-white dark:bg-[#111827] shadow-2xl flex flex-col border-r border-zinc-200/80 dark:border-zinc-800 animate-in slide-in-from-left duration-200 z-10">
            {/* Drawer Header */}
            <div className="p-4 border-b border-zinc-100 dark:border-zinc-800/80 flex items-center justify-between">
              <div className="flex items-center gap-3 min-w-0">
                <UserAvatar
                  src={user?.avatar_url}
                  name={user?.full_name || user?.username || user?.email}
                  size="md"
                />
                <div className="min-w-0">
                  <p className="text-sm font-bold text-[#1F2937] dark:text-white truncate flex items-center gap-1.5">
                    <span>{user?.full_name || user?.username || "Student"}</span>
                  </p>
                  <p className="text-[11px] text-zinc-400 truncate font-mono">{user?.email}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsMobileDrawerOpen(false)}
                className="p-1.5 rounded-xl text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition active:scale-95"
                aria-label="Close Menu"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Drawer Nav Items */}
            <nav className="flex-1 overflow-y-auto p-3 space-y-1">
              {/* Spin Practice Highlight in Drawer */}
              <button
                type="button"
                onClick={() => {
                  setIsMobileDrawerOpen(false);
                  setIsSpinPracticeOpen(true);
                }}
                className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-bold bg-purple-600 text-white shadow-md shadow-purple-600/20 hover:bg-purple-700 transition active:scale-[0.98] cursor-pointer mb-2"
              >
                <span className="text-base shrink-0">🎡</span>
                <span className="flex-1 text-left truncate">Spin Practice (Speaking &amp; Writing)</span>
                <span className="text-[10px] uppercase font-bold px-2 py-0.5 rounded-full bg-white/20 text-white">
                  IELTS
                </span>
              </button>

              {sidebarNavItems.map((item) => {
                const Icon = item.icon;
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.end}
                    onClick={() => setIsMobileDrawerOpen(false)}
                    className={({ isActive }) =>
                      `flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition active:scale-[0.98] ${
                        isActive
                          ? "bg-indigo-600 text-white font-semibold shadow-md shadow-indigo-600/20"
                          : "text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800/60 hover:text-zinc-900 dark:hover:text-white"
                      }`
                    }
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="flex-1 truncate">{item.label}</span>
                    {item.hasBadge && overdueCount > 0 && (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold font-mono bg-rose-500 text-white">
                        {overdueCount}
                      </span>
                    )}
                  </NavLink>
                );
              })}

              {/* Student Feedback & Reviews Trigger inside Drawer */}
              <button
                type="button"
                onClick={() => {
                  setIsMobileDrawerOpen(false);
                  setIsFeedbackModalOpen(true);
                }}
                className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium text-amber-600 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/30 transition active:scale-[0.98]"
              >
                <Star className="w-4 h-4 shrink-0 fill-amber-500" />
                <span className="flex-1 text-left truncate">Student Reviews & Feedback</span>
              </button>
            </nav>

            {/* Drawer Footer */}
            <div className="p-4 border-t border-zinc-100 dark:border-zinc-800/80 flex items-center justify-between bg-zinc-50/50 dark:bg-zinc-900/30">
              <ThemeToggle />
              <button
                type="button"
                onClick={() => {
                  setIsMobileDrawerOpen(false);
                  logout();
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition active:scale-95"
              >
                <LogOut className="w-4 h-4" />
                <span>Sign Out</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Community Platform Feedback Floating Widget */}
      {!isSubmitPage && <PlatformFeedbackFloatingTrigger />}

      {/* Mobile Drawer Feedback Modal Instance */}
      <PlatformFeedbackModal
        isOpen={isFeedbackModalOpen}
        onClose={() => setIsFeedbackModalOpen(false)}
      />

      {/* Student Speaking & Writing Spin Practice Modal */}
      <StudentSpinPracticeModal
        open={isSpinPracticeOpen}
        onClose={() => setIsSpinPracticeOpen(false)}
      />

      {/* Global Non-Blocking Submission Celebration Overlay (Snowflakes + Star Reward) */}
      <SubmissionCelebrationOverlay onStarsAwarded={handleStarsAwarded} />
    </div>
  );
}

