import React from "react";
import { Link, useLocation } from "wouter";
import {
  Inbox,
  Send,
  Clock,
  Star,
  Trash2,
  FileText,
  Plus,
  Archive,
  AlertOctagon,
  Sparkles,
  ListTodo,
  CalendarDays,
  BarChart3,
  FileSignature,
  LayoutDashboard,
  Settings,
  ShieldCheck,
  Folder as FolderIcon,
  ShoppingBag,
} from "lucide-react";
import { useMailboxSelection } from "@/hooks/use-mailbox-selection";
import { getGetInboxStatsQueryKey, useGetInboxStats, useListFolders } from "@workspace/api-client-react";
import { cn } from "@/lib/utils";
import { useI18n } from "@/hooks/use-i18n";
import { UserMenu } from "./user-menu";
import { BrandMark } from "./brand-mark";
import { useAuth } from "../hooks/use-auth";

interface SidebarProps {
  currentFolder?: string;
  onSelectFolder?: (folder: string) => void;
  onOpenCompose?: () => void;
  onCompose?: () => void;
  className?: string;
}

export const Sidebar: React.FC<SidebarProps> = ({
  currentFolder = "inbox",
  onSelectFolder,
  onOpenCompose,
  onCompose,
  className,
}) => {
  const { t } = useI18n();
  const [location, setLocation] = useLocation();
  const [accountId] = useMailboxSelection();
  const { user, accessToken } = useAuth();
  const { data: stats } = useGetInboxStats({
    query: { queryKey: [...getGetInboxStatsQueryKey(), user?.id, accountId], enabled: Boolean(user) },
    request: { headers: { "X-Mailbox-Id": accountId } },
  });
  const { data: foldersData } = useListFolders();
  const compose = onOpenCompose ?? onCompose ?? (() => undefined);

  const navItems = [
    { id: "inbox", route: "/", labelKey: "folder.inbox", icon: Inbox, badge: stats?.inboxUnread },
    { id: "starred", route: "/folder/starred", labelKey: "folder.starred", icon: Star, badge: stats?.starredCount },
    { id: "snoozed", route: "/folder/snoozed", labelKey: "navigation.snoozed", icon: Clock },
    { id: "sent", route: "/folder/sent", labelKey: "folder.sent", icon: Send, badge: stats?.sentCount },
    { id: "drafts", route: "/folder/drafts", labelKey: "folder.drafts", icon: FileText, badge: stats?.draftsCount },
    { id: "archive", route: "/folder/archive", labelKey: "folder.archive", icon: Archive },
    { id: "trash", route: "/folder/trash", labelKey: "folder.trash", icon: Trash2, badge: stats?.trashCount },
    { id: "spam", route: "/folder/spam", labelKey: "folder.spam", icon: AlertOctagon, badge: stats?.spamCount },
    { id: "workspace", route: "/workspace", labelKey: "navigation.workspace", icon: LayoutDashboard },
    { id: "ai", route: "/ai", labelKey: "navigation.ai", icon: Sparkles },
    { id: "tasks", route: "/tasks", labelKey: "navigation.tasks", icon: ListTodo },
    { id: "calendar", route: "/calendar", labelKey: "navigation.calendar", icon: CalendarDays },
    { id: "commerce", route: "/commerce/orders", labelKey: "navigation.commerce", icon: ShoppingBag },
    { id: "analytics", route: "/analytics", labelKey: "navigation.analytics", icon: BarChart3 },
    { id: "templates", route: "/templates", labelKey: "navigation.templates", icon: FileSignature },
  ];

  const goTo = (id: string, route: string) => {
    onSelectFolder?.(id);
    setLocation(route);
  };

  return (
    <aside
      className={cn(
        "novamail-global-sidebar w-64 bg-slate-900 text-slate-300 h-full min-h-screen flex flex-col p-4 border-r border-slate-800 select-none",
        className,
      )}
    >
      <div className="mb-6">
        <button
          type="button"
          onClick={() => setLocation("/")}
          className="novamail-sidebar-brand-button mb-4 flex items-center gap-2 rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
          aria-label="Zephyx Mail"
        >
          <BrandMark />
        </button>
        <button
          type="button"
          onClick={compose}
          className="w-full bg-indigo-600 hover:bg-indigo-500 text-white font-medium py-2.5 px-4 rounded-xl shadow-lg shadow-indigo-600/30 transition-all duration-200 flex items-center justify-center gap-2 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-300"
          aria-label={t("navigation.compose")}
        >
          <Plus className="w-5 h-5" />
          <span>{t("navigation.compose")}</span>
        </button>
      </div>

      <nav className="flex-1 space-y-1 overflow-y-auto" aria-label={t("navigation.primary")}>
        <div className="mb-2 flex flex-wrap gap-2 border-b border-slate-700 pb-3">
          <Link href="/outlook" className="flex flex-1 items-center justify-center gap-1 rounded-xl bg-blue-500/15 px-2 py-2 text-sm font-medium text-blue-200">
            <span className="size-2 rounded-full bg-blue-400" />Outlook
          </Link>
          <Link href="/gmail" className="flex flex-1 items-center justify-center gap-1 rounded-xl bg-rose-500/15 px-2 py-2 text-sm font-medium text-rose-200">
            <span className="size-2 rounded-full bg-rose-400" />Gmail
          </Link>
        </div>
        <div className="flex flex-wrap gap-1 border-b border-slate-700 pb-2 text-sm">
          {([["memory","memory.title"],["folders","inbox.folders"],["contacts","provider.contacts"],["outbox","provider.outbox"]] as const).map(([path,label])=>
            <Link key={path} className="rounded-lg px-2 py-2 hover:bg-violet-500/15" href={"/"+path}>{t(label)}</Link>)}
        </div>
        {navItems.map((item) => {
          const Icon = item.icon;
          const isFolderRoute = item.id === currentFolder && location.startsWith("/folder/");
          const isActive = location === item.route || isFolderRoute;
          return (
            <button
              type="button"
              key={item.id}
              onClick={() => goTo(item.id, item.route)}
              aria-current={isActive ? "page" : undefined}
              data-nav-id={item.id}
              data-active={isActive ? "true" : "false"}
              className={cn(
                "w-full flex items-center justify-between px-3.5 py-2.5 rounded-lg text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400",
                isActive
                  ? "bg-slate-800 text-white shadow-sm"
                  : "text-slate-400 hover:text-slate-100 hover:ring-1 hover:ring-slate-700/80",
              )}
            >
              <span className="flex items-center gap-3 min-w-0">
                <Icon className={cn("w-4 h-4 shrink-0", isActive && "text-indigo-400")} />
                <span className="truncate">{t(item.labelKey)}</span>
              </span>
              {typeof item.badge === "number" ? (
                <span className="shrink-0 tabular-nums bg-indigo-500/20 text-indigo-400 text-xs px-2 py-0.5 rounded-full font-semibold">
                  {item.badge}
                </span>
              ) : null}
            </button>
          );
        })}

        {(foldersData || []).length > 0 && (
          <div className="mt-6 border-t border-slate-800 pt-4">
            <h2 className="px-3.5 mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">{t("navigation.myFolders")}</h2>
            {(foldersData || []).map((folder) => {
              const isActive = currentFolder === folder.id;
              const unread = stats?.folderCounts?.find((item) => item.folderId === folder.id)?.unread || 0;
              return (
                <button
                  type="button"
                  key={folder.id}
                  onClick={() => goTo(folder.id, `/folder/${encodeURIComponent(folder.id)}`)}
                  className={cn(
                    "w-full flex items-center justify-between px-3.5 py-2.5 rounded-lg text-sm font-medium transition-colors",
                    isActive ? "bg-slate-800 text-white" : "text-slate-400 hover:text-slate-100 hover:ring-1 hover:ring-slate-700/80",
                  )}
                >
                  <span className="flex min-w-0 items-center gap-3"><FolderIcon className="h-4 w-4 shrink-0" style={{ color: folder.color || "currentColor" }} /><span className="truncate">{folder.name}</span></span>
                  {unread > 0 && <span className="text-xs text-indigo-400">{unread}</span>}
                </button>
              );
            })}
          </div>
        )}
      </nav>

      <div className="mt-4 border-t border-slate-800 pt-4 space-y-2">
        <Link href="/settings" className={cn("flex items-center gap-3 rounded-md px-3.5 py-2 text-sm hover:bg-slate-800/50 hover:text-slate-200", location === "/settings" ? "bg-slate-800 text-white" : "text-slate-400")} aria-current={location === "/settings" ? "page" : undefined}>
          <Settings className="h-4 w-4" />
          <span>{t("settings.title")}</span>
        </Link>
        <Link href="/billing" className="block rounded-md px-3.5 py-2 text-sm hover:bg-slate-800/50">{t("billing.title")}</Link>
        <Link href="/privacy-center" className={cn("flex items-center gap-3 rounded-md px-3.5 py-2 text-sm hover:bg-slate-800/50 hover:text-slate-200", location === "/privacy-center" ? "bg-slate-800 text-white" : "text-slate-400")} aria-current={location === "/privacy-center" ? "page" : undefined}>
          <ShieldCheck className="h-4 w-4" />
          <span>{t("workspace.privacyCenter")}</span>
        </Link>
        <Link href="/enterprise-security" className={cn("flex items-center gap-3 rounded-md px-3.5 py-2 text-sm hover:bg-slate-800/50 hover:text-slate-200", location === "/enterprise-security" ? "bg-slate-800 text-white" : "text-slate-400")} aria-current={location === "/enterprise-security" ? "page" : undefined}>
          <ShieldCheck className="h-4 w-4" />
          <span>{t("navigation.enterpriseSecurity")}</span>
        </Link>
        <button
          type="button"
          onClick={() => goTo("desktop-notifications", "/desktop-notifications")}
          className="flex w-full items-center gap-3 rounded-md px-3.5 py-2 text-start text-sm text-slate-400 hover:bg-slate-800/50 hover:text-slate-200"
        >
          <span className="h-2 w-2 rounded-full bg-indigo-500" />
          <span>{t("navigation.desktopNotifications")}</span>
        </button>
        <UserMenu />
      </div>
    </aside>
  );
};

export default Sidebar;
