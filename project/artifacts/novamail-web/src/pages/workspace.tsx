import { useMailboxSelection } from "@/hooks/use-mailbox-selection";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowUpRight,
  Bookmark,
  BookmarkPlus,
  FileText,
  MapPin,
  Plus,
  Users,
  CalendarDays,
  CheckCircle2,
  Clock3,
  Inbox,
  ListTodo,
  Loader2,
  Mail,
  Search,
  SlidersHorizontal,
  Sparkles,
  TimerReset,
  X,
} from "lucide-react";
import { Sidebar } from "@/components/sidebar";
import { ProductivityContextControls } from "@/components/productivity-context-controls";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { useI18n } from "@/hooks/use-i18n";
import {
  aiProductivityInsights,
  createFollowUp,
  createTask,
  getWorkspacePreferences,
  updateFollowUp,
  updateTask,
  updateWorkspacePreferences,
  featureRequest,
  listSmartInbox,
  listTasks,
  type FocusMode,
  type ProductivityInsight,
} from "@/lib/feature-api";

function formatDate(
  value: string | null | undefined,
  locale: string,
  options: Intl.DateTimeFormatOptions = {},
) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", ...options }).format(date);
}

function WorkspacePanelState({
  isLoading,
  isOffline,
  hasError,
  emptyText,
  loadingLabel,
  offlineLabel,
  errorLabel,
  retryLabel,
  onRetry,
}: {
  isLoading: boolean;
  isOffline: boolean;
  hasError: boolean;
  emptyText: string;
  loadingLabel: string;
  offlineLabel: string;
  errorLabel: string;
  retryLabel: string;
  onRetry: () => void;
}) {
  if (isOffline) {
    return <p className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-900 dark:text-amber-100" role="status">{offlineLabel}</p>;
  }
  if (isLoading) {
    return (
      <div className="space-y-3" aria-busy="true" aria-label={loadingLabel}>
        <div className="novamail-workspace-skeleton" />
        <div className="novamail-workspace-skeleton" />
      </div>
    );
  }
  if (hasError) {
    return (
      <div className="novamail-feedback-error flex items-center justify-between gap-3 rounded-xl border p-3 text-sm" role="alert">
        <span>{errorLabel}</span>
        <Button variant="outline" size="sm" onClick={onRetry}>{retryLabel}</Button>
      </div>
    );
  }
  return <p className="text-sm text-muted-foreground">{emptyText}</p>;
}

export default function Workspace() {
  const [, setLocation] = useLocation();
  const { t, locale } = useI18n();
  const [query, setQuery] = useState("");
  const [submittedQuery, setSubmittedQuery] = useState("");
  const [accountId, setAccountId] = useMailboxSelection();
  const [focusMode, setFocusMode] = useState<FocusMode>("focus");
  const [senderFilter, setSenderFilter] = useState("");
  const [fromDateFilter, setFromDateFilter] = useState("");
  const [toDateFilter, setToDateFilter] = useState("");
  const [attachmentsFilter, setAttachmentsFilter] = useState(false);
  const [tasksFilter, setTasksFilter] = useState(false);
  const [priorityFilter, setPriorityFilter] = useState("");
  const [folderFilter, setFolderFilter] = useState("");
  const [followUpEmailId, setFollowUpEmailId] = useState<string | null>(null);
  const [followUpAt, setFollowUpAt] = useState("");
  const [followUpMin, setFollowUpMin] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const [insightFor, setInsightFor] = useState<string | null>(null);
  const [insight, setInsight] = useState<ProductivityInsight | null>(null);
  const [insightLoading, setInsightLoading] = useState(false);
  const [workspaceInsight, setWorkspaceInsight] = useState<ProductivityInsight | null>(null);
  const [workspaceInsightLoading, setWorkspaceInsightLoading] = useState(false);
  const [taskLoadingId, setTaskLoadingId] = useState<string | null>(null);
  const [inboxLayout, setInboxLayout] = useState<"two-pane" | "list" | "split">("two-pane");
  const [accentColor, setAccentColor] = useState("indigo");
  const [theme, setTheme] = useState<"light" | "dark" | "system">("system");
  const [visibleColumns, setVisibleColumns] = useState<string[]>([
    "sender",
    "subject",
    "date",
    "priority",
  ]);
  const [preferencesHydrated, setPreferencesHydrated] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [density, setDensity] = useState<"comfortable" | "compact">(() => {
    if (typeof window === "undefined") return "comfortable";
    return window.localStorage.getItem("zephyx.workspace.density") === "compact"
      ? "compact"
      : "comfortable";
  });
  const [showTaskPanel, setShowTaskPanel] = useState(true);
  const [showDraftPanel, setShowDraftPanel] = useState(true);
  const [customizationOpen, setCustomizationOpen] = useState(false);
  const [isOffline, setIsOffline] = useState(() => typeof navigator !== "undefined" && !navigator.onLine);
  const [savedSearches, setSavedSearches] = useState<string[]>(() => {
    if (typeof window === "undefined") return [];
    try {
      const saved = JSON.parse(
        window.localStorage.getItem("zephyx.workspace.saved-searches") ?? "[]",
      );
      return Array.isArray(saved)
        ? saved.filter((item): item is string => typeof item === "string")
        : [];
    } catch {
      return [];
    }
  });
  const workspaceQuery = useQuery({
    queryKey: ["productivity-workspace", submittedQuery, accountId, focusMode],
    queryFn: async () => {
      const draftParams = new URLSearchParams({ folder: "drafts", limit: "20" });
      if (accountId && accountId !== "all") draftParams.set("accountId", accountId);
      const results = await Promise.allSettled([
        listSmartInbox(submittedQuery, accountId, focusMode),
        listTasks(),
        featureRequest<{ events: Array<{ id: string; title: string; startsAt: string; endsAt: string; location: string | null; emailId?: string | null }> }>(`/productivity/calendar/events${accountId && accountId !== "all" ? `?accountId=${encodeURIComponent(accountId)}` : ""}`),
        featureRequest<{ followUps: Array<{ id: string; accountId?: string | null; emailId: string; remindAt: string; status: "open" | "snoozed" | "completed" | "dismissed"; note: string; waitingForReply: boolean; emailSubject: string; fromEmail: string }> }>(`/productivity/follow-ups${accountId && accountId !== "all" ? `?accountId=${encodeURIComponent(accountId)}` : ""}`),
        featureRequest<{ emails: Array<{ id: string; subject: string; createdAt: string }> }>(`/emails?${draftParams.toString()}`),
      ]);

      const reason = (value: unknown) => value instanceof Error ? value.message : "Request failed";
      const smartInboxResult = results[0];
      const tasksResult = results[1];
      const eventsResult = results[2];
      const followUpsResult = results[3];
      const draftsResult = results[4];

      return {
        smartInbox: smartInboxResult.status === "fulfilled"
          ? smartInboxResult.value
          : { queryPlan: { raw: submittedQuery, terms: submittedQuery, filters: [] }, emails: [] },
        overdueTasks: tasksResult.status === "fulfilled"
          ? tasksResult.value.tasks.filter((task) => task.status === "open" && task.dueAt && new Date(task.dueAt) < new Date())
          : [],
        tasks: tasksResult.status === "fulfilled" ? tasksResult.value.tasks : [],
        upcomingEvents: eventsResult.status === "fulfilled" ? eventsResult.value.events : [],
        drafts: draftsResult.status === "fulfilled" ? draftsResult.value.emails : [],
        followUps: followUpsResult.status === "fulfilled"
          ? followUpsResult.value.followUps.filter((followUp) => followUp.status === "open" || followUp.status === "snoozed")
          : [],
        sectionErrors: {
          smartInbox: smartInboxResult.status === "rejected" ? reason(smartInboxResult.reason) : null,
          tasks: tasksResult.status === "rejected" ? reason(tasksResult.reason) : null,
          meetings: eventsResult.status === "rejected" ? reason(eventsResult.reason) : null,
          drafts: draftsResult.status === "rejected" ? reason(draftsResult.reason) : null,
          followUps: followUpsResult.status === "rejected" ? reason(followUpsResult.reason) : null,
        },
      };
    },
  });
  const { data, isLoading, isFetching, refetch } = workspaceQuery;
  const error = null;
  const preferencesQuery = useQuery({
    queryKey: ["workspace-preferences"],
    queryFn: getWorkspacePreferences,
  });
  const preferencesMutation = useMutation({
    mutationFn: updateWorkspacePreferences,
    onError: () => setActionError(t("workspace.preferencesSaveFailed")),
  });
  const savePreferences = preferencesMutation.mutate;

  const dateFormatter = useMemo(
    () => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }),
    [locale],
  );

  if (preferencesQuery.data && !preferencesHydrated) {
    setDensity(preferencesQuery.data.inboxDensity);
    setInboxLayout(preferencesQuery.data.inboxLayout);
    setFocusMode(preferencesQuery.data.focusMode ?? "focus");
    setAccentColor(preferencesQuery.data.accentColor);
    setTheme(preferencesQuery.data.theme);
    setVisibleColumns(
      preferencesQuery.data.visibleColumns.length
        ? preferencesQuery.data.visibleColumns
        : ["sender", "subject", "date", "priority"],
    );
    setSavedSearches(preferencesQuery.data.savedSearches);
    setShowTaskPanel(
      preferencesQuery.data.visibleSections.includes("tasks") ||
        !preferencesQuery.data.visibleSections.length,
    );
    setShowDraftPanel(
      preferencesQuery.data.visibleSections.includes("drafts") ||
        !preferencesQuery.data.visibleSections.length,
    );
    setPreferencesHydrated(true);
  }

  useEffect(() => {
    if (typeof window !== "undefined") {
      window.localStorage.setItem("zephyx.workspace.density", density);
      window.localStorage.setItem("zephyx.workspace.saved-searches", JSON.stringify(savedSearches));
    }
  }, [density, savedSearches]);

  useEffect(() => {
    if (!preferencesHydrated) return;
    const visibleSections = [
      showTaskPanel ? "tasks" : "",
      showDraftPanel ? "drafts" : "",
      "follow_ups",
      "smart_inbox",
    ].filter(Boolean);
    savePreferences({
      inboxDensity: density,
      inboxLayout,
      accentColor,
      theme,
      visibleColumns,
      visibleSections,
      savedSearches,
      focusMode,
      activeAccountId: accountId === "all" || accountId === "local" ? null : accountId,
    });
  }, [
    accentColor,
    density,
    inboxLayout,
    preferencesHydrated,
    savePreferences,
    savedSearches,
    focusMode,
    accountId,
    showDraftPanel,
    showTaskPanel,
    theme,
    visibleColumns,
  ]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const applyTheme = () =>
      root.classList.toggle("dark", theme === "dark" || (theme === "system" && media.matches));
    root.dataset.zephyxTheme = theme;
    root.dataset.zephyxAccent = accentColor;
    root.dataset.zephyxInboxLayout = inboxLayout;
    applyTheme();
    media.addEventListener?.("change", applyTheme);
    return () => {
      media.removeEventListener?.("change", applyTheme);
      delete root.dataset.zephyxTheme;
      delete root.dataset.zephyxAccent;
      delete root.dataset.zephyxInboxLayout;
    };
  }, [accentColor, inboxLayout, theme]);

  useEffect(() => {
    const goOnline = () => setIsOffline(false);
    const goOffline = () => setIsOffline(true);
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    return () => {
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
    };
  }, []);

  useEffect(() => {
    const onShortcut = (event: KeyboardEvent) => {
      if (
        (event.key === "/" ||
          (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey))) &&
        !(event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)
      ) {
        event.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onShortcut);
    return () => window.removeEventListener("keydown", onShortcut);
  }, []);
  const emails = data?.smartInbox.emails ?? [];
  const openFollowUps = data?.followUps.filter((followUp) => followUp.status === "open") ?? [];
  const waitingFollowUps = openFollowUps.filter((followUp) => followUp.waitingForReply);
  const importantEmails = emails.filter(({ reasons }) =>
    reasons.some((reason) => ["starred", "primary", "label"].includes(reason)),
  );
  const applyFilters = () => {
    const parts = [
      query.trim(),
      senderFilter.trim() ? `from:${senderFilter.trim()}` : "",
      fromDateFilter ? `after:${fromDateFilter}` : "",
      toDateFilter ? `before:${toDateFilter}` : "",
      attachmentsFilter ? "attachments" : "",
      tasksFilter ? "task" : "",
      priorityFilter ? `priority:${priorityFilter}` : "",
      folderFilter ? `folder:${folderFilter}` : "",
    ].filter(Boolean);
    const nextQuery = parts.join(" ");
    setQuery(nextQuery);
    setSubmittedQuery(nextQuery);
  };

  const clearFilters = () => {
    setSenderFilter("");
    setFromDateFilter("");
    setToDateFilter("");
    setAttachmentsFilter(false);
    setTasksFilter(false);
    setPriorityFilter("");
    setFolderFilter("");
    setQuery("");
    setSubmittedQuery("");
  };

  const saveSearch = () => {
    const normalized = query.trim();
    if (!normalized) return;
    if (savedSearches.includes(normalized)) {
      setActionError(t("workspace.searchAlreadySaved"));
      return;
    }
    setSavedSearches((current) => [...current, normalized].slice(-8));
    setActionError(null);
  };
  const removeSavedSearch = (search: string) =>
    setSavedSearches((current) => current.filter((item) => item !== search));
  const summaryCards = [
    { Icon: Inbox, value: importantEmails.length, label: t("workspace.importantMessages") },
    { Icon: ListTodo, value: data?.overdueTasks.length ?? 0, label: t("workspace.overdueTasks") },
    {
      Icon: CalendarDays,
      value: data?.upcomingEvents.length ?? 0,
      label: t("workspace.upcomingMeetings"),
    },
    { Icon: Mail, value: data?.drafts.length ?? 0, label: t("workspace.drafts") },
    { Icon: TimerReset, value: waitingFollowUps.length, label: t("workspace.needsReply") },
    { Icon: Clock3, value: data?.followUps.length ?? 0, label: t("workspace.followUps") },
  ];

  const reasonLabel = (reason: string) => {
    const keys: Record<string, string> = {
      unread: "workspace.reasonUnread",
      starred: "workspace.reasonStarred",
      primary: "workspace.reasonPrimary",
      deadline: "workspace.reasonDeadline",
      follow_up: "workspace.reasonFollowUp",
      meeting: "workspace.reasonMeeting",
      personal: "workspace.reasonPersonal",
      deadline_or_action: "workspace.reasonDeadlineOrAction",
      work_context: "workspace.reasonWorkContext",
      label: "workspace.reasonLabel",
    };
    const key = keys[reason];
    const translated = key ? t(key) : reason.replaceAll("_", " ");
    return translated === key ? reason.replaceAll("_", " ") : translated;
  };

  const openEmail = (id: string) => setLocation(`/?email=${encodeURIComponent(id)}`);

  const saveFollowUp = async (emailId: string) => {
    if (!followUpAt) return;
    setActionError(null);
    try {
      const remindAt = new Date(followUpAt);
      if (!Number.isFinite(remindAt.getTime()) || remindAt.getTime() <= Date.now()) {
        setActionError(t("workspace.actionFailed"));
        return;
      }
      await createFollowUp({ emailId, remindAt: remindAt.toISOString() });
      setFollowUpEmailId(null);
      setFollowUpAt("");
      await refetch();
    } catch (saveError) {
      setActionError(saveError instanceof Error ? saveError.message : t("workspace.actionFailed"));
    }
  };

  const completeTask = async (id: string) => {
    setActionError(null);
    try {
      await updateTask(id, { status: "completed" });
      await refetch();
    } catch (taskError) {
      setActionError(taskError instanceof Error ? taskError.message : t("workspace.actionFailed"));
    }
  };

  const convertToTask = async (emailId: string, subject: string, bodyText: string) => {
    setTaskLoadingId(emailId);
    setActionError(null);
    try {
      await createTask({
        title: subject || t("workspace.noSubject"),
        notes: bodyText,
        emailId,
        priority: "normal",
      });
      await refetch();
    } catch (taskError) {
      setActionError(taskError instanceof Error ? taskError.message : t("workspace.actionFailed"));
    } finally {
      setTaskLoadingId(null);
    }
  };

  const loadInsights = async (emailId: string) => {
    setInsightFor(emailId);
    setInsight(null);
    setInsightLoading(true);
    setActionError(null);
    try {
      setInsight(await aiProductivityInsights(emailId));
    } catch (insightError) {
      setActionError(
        insightError instanceof Error ? insightError.message : t("workspace.aiUnavailable"),
      );
    } finally {
      setInsightLoading(false);
    }
  };

  const loadWorkspaceInsight = async () => {
    const targetEmailId = actionEmails[0]?.email.id ?? emails[0]?.email.id;
    if (!targetEmailId) {
      setActionError(t("workspace.aiUnavailable"));
      return;
    }
    setWorkspaceInsightLoading(true);
    setActionError(null);
    try {
      setWorkspaceInsight(await aiProductivityInsights(targetEmailId));
    } catch (insightError) {
      setActionError(
        insightError instanceof Error ? insightError.message : t("workspace.aiUnavailable"),
      );
    } finally {
      setWorkspaceInsightLoading(false);
    }
  };

  const completeFollowUp = async (id: string) => {
    setActionError(null);
    try {
      await updateFollowUp(id, { status: "completed" });
      await refetch();
    } catch (followUpError) {
      setActionError(
        followUpError instanceof Error ? followUpError.message : t("workspace.actionFailed"),
      );
    }
  };

  const snoozeFollowUp = async (id: string, remindAt: string) => {
    setActionError(null);
    try {
      const nextReminder = new Date(
        Math.max(
          Date.now() + 24 * 60 * 60 * 1000,
          new Date(remindAt).getTime() + 24 * 60 * 60 * 1000,
        ),
      ).toISOString();
      await updateFollowUp(id, { status: "snoozed", remindAt: nextReminder });
      setActionError(t("workspace.followUpSnoozed"));
      await refetch();
    } catch (followUpError) {
      setActionError(
        followUpError instanceof Error ? followUpError.message : t("workspace.actionFailed"),
      );
    }
  };

  const openTasks = data?.tasks.filter((task) => task.status === "open") ?? [];
  const actionEmails = emails
    .filter(({ reasons }) =>
      reasons.some((reason) => ["deadline", "deadline_or_action", "follow_up"].includes(reason)),
    )
    .slice(0, 5);
  const now = new Date();
  const isToday = (value: string | null) => {
    if (!value) return false;
    const date = new Date(value);
    return date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
  };
  const isUpcoming = (value: string | null) => {
    if (!value) return false;
    const time = new Date(value).getTime();
    return time > now.getTime() && !isToday(value);
  };
  const todayTasks = openTasks.filter((task) => isToday(task.dueAt)).slice(0, 6);
  const upcomingTasks = openTasks.filter((task) => isUpcoming(task.dueAt)).slice(0, 6);
  const totalActionItems = actionEmails.length + (data?.overdueTasks.length ?? 0) + waitingFollowUps.length + (data?.drafts.length ?? 0);

  return (
    <div
      className={`min-h-screen bg-background novamail-workspace-density-${density} pb-20 lg:pb-0`}
      dir="auto"
    >
      <div className="hidden shrink-0 lg:block fixed inset-y-0 start-0 z-30">
        <Sidebar currentFolder="workspace" />
      </div>

      <main className="min-w-0 lg:ps-64" dir="auto">
        <div className="mx-auto max-w-[1500px] px-3 py-4 sm:px-6 sm:py-6 lg:px-8">
          {isOffline ? (
            <div className="mb-4 rounded-2xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-900 dark:text-amber-100" role="status">
              {t("workspace.offlineNotice")}
            </div>
          ) : null}

          <header className="overflow-hidden rounded-3xl border border-border/60 bg-card shadow-sm">
            <div className="p-4 sm:p-6">
              <div className="flex flex-col gap-5 xl:flex-row xl:items-center xl:justify-between">
                <div className="min-w-0">
                  <div className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.16em] text-primary">
                    <Sparkles className="h-4 w-4" />
                    {t("workspace.eyebrow")}
                  </div>
                  <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">{t("workspace.title")}</h1>
                  <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{t("workspace.subtitle")}</p>
                </div>
                <div className="w-full xl:max-w-3xl">
                  <ProductivityContextControls
                    accountId={accountId}
                    focusMode={focusMode}
                    onAccountChange={setAccountId}
                    onFocusModeChange={setFocusMode}
                  />
                  <div className="mt-3 flex gap-2">
                    <div className="relative min-w-0 flex-1">
                      <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                      <Input
                        ref={searchInputRef}
                        id="workspace-search"
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") setSubmittedQuery(query);
                        }}
                        placeholder={t("workspace.searchPlaceholder")}
                        className="h-11 ps-9"
                        aria-label={t("workspace.searchLabel")}
                      />
                    </div>
                    <Button type="button" className="h-11 shrink-0" onClick={() => setSubmittedQuery(query)} disabled={isFetching}>
                      {isFetching ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : <Search className="me-2 h-4 w-4" />}
                      <span className="hidden sm:inline">{t("workspace.search")}</span>
                    </Button>
                  </div>
                </div>
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-2">
                <Button type="button" variant={customizationOpen ? "default" : "outline"} size="sm" onClick={() => setCustomizationOpen((open) => !open)}>
                  <SlidersHorizontal className="me-2 h-4 w-4" />
                  {t("workspace.customize")}
                </Button>
                <Button type="button" variant="outline" size="sm" onClick={() => searchInputRef.current?.focus()}>
                  <Search className="me-2 h-4 w-4" />
                  {t("workspace.search")}
                </Button>
                <Button type="button" variant="outline" size="sm" onClick={() => setLocation("/tasks")}>
                  <ListTodo className="me-2 h-4 w-4" />
                  {t("navigation.tasks")}
                </Button>
                <Button type="button" variant="outline" size="sm" onClick={() => setLocation("/calendar")}>
                  <CalendarDays className="me-2 h-4 w-4" />
                  {t("navigation.calendar")}
                </Button>
              </div>
            </div>

            {customizationOpen ? (
              <div className="border-t border-border/60 bg-muted/20 p-4 sm:p-5" aria-label={t("workspace.customize")}>
                <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                  <label className="grid gap-1 text-sm font-medium">
                    <span>{t("workspace.density")}</span>
                    <select value={density} onChange={(event) => setDensity(event.target.value === "compact" ? "compact" : "comfortable")} className="h-10 rounded-md border border-input bg-background px-3">
                      <option value="comfortable">{t("workspace.densityComfortable")}</option>
                      <option value="compact">{t("workspace.densityCompact")}</option>
                    </select>
                  </label>
                  <label className="grid gap-1 text-sm font-medium">
                    <span>{t("workspace.layout")}</span>
                    <select value={inboxLayout} onChange={(event) => setInboxLayout(event.target.value as "two-pane" | "list" | "split")} className="h-10 rounded-md border border-input bg-background px-3">
                      <option value="two-pane">{t("workspace.layoutTwoPane")}</option>
                      <option value="list">{t("workspace.layoutList")}</option>
                      <option value="split">{t("workspace.layoutSplit")}</option>
                    </select>
                  </label>
                  <label className="grid gap-1 text-sm font-medium">
                    <span>{t("workspace.theme")}</span>
                    <select value={theme} onChange={(event) => setTheme(event.target.value as "light" | "dark" | "system")} className="h-10 rounded-md border border-input bg-background px-3">
                      <option value="system">{t("workspace.themeSystem")}</option>
                      <option value="light">{t("workspace.themeLight")}</option>
                      <option value="dark">{t("workspace.themeDark")}</option>
                    </select>
                  </label>
                  <label className="grid gap-1 text-sm font-medium">
                    <span>{t("workspace.accentColor")}</span>
                    <select value={accentColor} onChange={(event) => setAccentColor(event.target.value)} className="h-10 rounded-md border border-input bg-background px-3">
                      <option value="indigo">{t("workspace.accentIndigo")}</option>
                      <option value="violet">{t("workspace.accentViolet")}</option>
                      <option value="emerald">{t("workspace.accentEmerald")}</option>
                      <option value="amber">{t("workspace.accentAmber")}</option>
                      <option value="rose">{t("workspace.accentRose")}</option>
                    </select>
                  </label>
                  <label className="flex items-center gap-2 text-sm font-medium">
                    <input type="checkbox" checked={showTaskPanel} onChange={(event) => setShowTaskPanel(event.target.checked)} />
                    {t("workspace.showTaskPanel")}
                  </label>
                  <label className="flex items-center gap-2 text-sm font-medium">
                    <input type="checkbox" checked={showDraftPanel} onChange={(event) => setShowDraftPanel(event.target.checked)} />
                    {t("workspace.showDraftPanel")}
                  </label>
                  <fieldset className="grid gap-2 text-sm font-medium sm:col-span-2">
                    <legend>{t("workspace.columns")}</legend>
                    <div className="flex flex-wrap gap-3">
                      {["sender", "subject", "date", "priority"].map((column) => (
                        <label key={column} className="flex items-center gap-2 text-xs">
                          <input type="checkbox" checked={visibleColumns.includes(column)} onChange={(event) => setVisibleColumns((current) => event.target.checked ? Array.from(new Set([...current, column])) : current.filter((item) => item !== column))} />
                          {t(`workspace.column${column.charAt(0).toUpperCase()}${column.slice(1)}`)}
                        </label>
                      ))}
                    </div>
                  </fieldset>
                </div>
                <details className="mt-4 rounded-xl border border-border/60 bg-background">
                  <summary className="cursor-pointer px-3 py-2 text-sm font-semibold">{t("workspace.filters")}</summary>
                  <div className="grid gap-3 border-t border-border/60 p-3 sm:grid-cols-2 xl:grid-cols-4">
                    <label className="grid gap-1 text-xs font-semibold" htmlFor="workspace-sender"><span>{t("workspace.sender")}</span><Input id="workspace-sender" value={senderFilter} onChange={(event) => setSenderFilter(event.target.value)} placeholder={t("workspace.senderPlaceholder")} dir="ltr" /></label>
                    <label className="grid gap-1 text-xs font-semibold" htmlFor="workspace-from-date"><span>{t("workspace.fromDate")}</span><Input id="workspace-from-date" type="date" value={fromDateFilter} onChange={(event) => setFromDateFilter(event.target.value)} /></label>
                    <label className="grid gap-1 text-xs font-semibold" htmlFor="workspace-to-date"><span>{t("workspace.toDate")}</span><Input id="workspace-to-date" type="date" value={toDateFilter} onChange={(event) => setToDateFilter(event.target.value)} /></label>
                    <label className="grid gap-1 text-xs font-semibold" htmlFor="workspace-priority"><span>{t("workspace.priority")}</span><select id="workspace-priority" value={priorityFilter} onChange={(event) => setPriorityFilter(event.target.value)} className="h-10 rounded-md border border-input bg-background px-3"><option value="">{t("workspace.anyPriority")}</option><option value="high">{t("workspace.priorityHigh")}</option><option value="normal">{t("workspace.priorityNormal")}</option><option value="low">{t("workspace.priorityLow")}</option></select></label>
                    <label className="grid gap-1 text-xs font-semibold" htmlFor="workspace-folder"><span>{t("workspace.folder")}</span><select id="workspace-folder" value={folderFilter} onChange={(event) => setFolderFilter(event.target.value)} className="h-10 rounded-md border border-input bg-background px-3"><option value="">{t("workspace.anyFolder")}</option><option value="inbox">{t("workspace.folderInbox")}</option><option value="sent">{t("workspace.folderSent")}</option><option value="archive">{t("workspace.folderArchive")}</option><option value="trash">{t("workspace.folderTrash")}</option><option value="drafts">{t("workspace.folderDrafts")}</option><option value="spam">{t("workspace.folderSpam")}</option></select></label>
                    <div className="flex flex-wrap items-center gap-4 sm:col-span-2 xl:col-span-3">
                      <label className="flex items-center gap-2 text-xs font-semibold"><input type="checkbox" checked={attachmentsFilter} onChange={(event) => setAttachmentsFilter(event.target.checked)} />{t("workspace.attachmentsOnly")}</label>
                      <label className="flex items-center gap-2 text-xs font-semibold"><input type="checkbox" checked={tasksFilter} onChange={(event) => setTasksFilter(event.target.checked)} />{t("workspace.tasksOnly")}</label>
                    </div>
                    <div className="flex flex-wrap justify-end gap-2"><Button type="button" size="sm" onClick={applyFilters}>{t("workspace.applyFilters")}</Button><Button type="button" size="sm" variant="ghost" onClick={clearFilters}>{t("workspace.clearFilters")}</Button></div>
                  </div>
                </details>
              </div>
            ) : null}
          </header>

          <section className="mt-4 rounded-2xl border border-border/60 bg-card/70 p-3 sm:p-4" aria-label={t("workspace.quickActions")}>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="text-sm font-semibold">{t("workspace.quickActions")}</h2>
                <p className="mt-1 text-xs text-muted-foreground">{t("workspace.quickActionsHint")}</p>
              </div>
              <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:justify-end">
                <Button type="button" size="sm" onClick={() => setLocation("/")}>
                  <Plus className="me-2 h-4 w-4" />{t("workspace.createMessage")}
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={() => setLocation("/tasks")}>
                  <ListTodo className="me-2 h-4 w-4" />{t("workspace.createTaskQuick")}
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={() => setLocation("/calendar")}>
                  <CalendarDays className="me-2 h-4 w-4" />{t("workspace.createEvent")}
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={() => searchInputRef.current?.focus()}>
                  <Search className="me-2 h-4 w-4" />{t("workspace.searchMail")}
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => setLocation("/folder/drafts")}>
                  <FileText className="me-2 h-4 w-4" />{t("workspace.openDrafts")}
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => setLocation("/folder/starred")}>
                  <Bookmark className="me-2 h-4 w-4" />{t("workspace.openImportant")}
                </Button>
              </div>
            </div>
          </section>

          <section className="mt-4 rounded-2xl border border-border/60 bg-card/70 p-3 sm:p-4" aria-label={t("workspace.savedSearches")}>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-sm font-semibold">
                  <Bookmark className="h-4 w-4 text-primary" />
                  {t("workspace.savedSearches")}
                </div>
                <p className="mt-1 text-xs text-muted-foreground">{t("workspace.savedSearchesHint")}</p>
              </div>
              <Button type="button" size="sm" variant="outline" onClick={saveSearch} disabled={!query.trim()}>
                <BookmarkPlus className="me-2 h-4 w-4" />{t("workspace.saveCurrentSearch")}
              </Button>
            </div>
            {savedSearches.length ? (
              <div className="mt-3 flex flex-wrap gap-2">
                {savedSearches.map((saved) => (
                  <span key={saved} className="inline-flex max-w-full items-center gap-1 rounded-full border bg-background px-3 py-1.5 text-xs">
                    <button type="button" className="max-w-[18rem] truncate text-start hover:text-primary" onClick={() => { setQuery(saved); setSubmittedQuery(saved); }}>{saved}</button>
                    <button type="button" className="rounded-full p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground" aria-label={`${t("workspace.removeSavedSearch")}: ${saved}`} onClick={() => removeSavedSearch(saved)}><X className="h-3 w-3" /></button>
                  </span>
                ))}
              </div>
            ) : (
              <p className="mt-3 rounded-xl border border-dashed p-3 text-xs text-muted-foreground">{t("workspace.noSavedSearches")}</p>
            )}
          </section>

          {data?.smartInbox.queryPlan.filters.length ? (
            <div className="mt-3 flex flex-wrap gap-2" aria-label={t("workspace.interpretedFilters")}>
              {data.smartInbox.queryPlan.filters.map((filter) => <Badge key={filter} variant="secondary">{filter}</Badge>)}
            </div>
          ) : null}

          {actionError ? (
            <div role="alert" className="mt-4 flex items-center gap-2 rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
              <AlertCircle className="h-4 w-4" />
              {actionError}
            </div>
          ) : null}
          {error ? (
            <div role="alert" className="mt-4 flex items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
              <span className="flex items-center gap-2"><AlertCircle className="h-4 w-4" />{t("workspace.loadError")}</span>
              <Button variant="outline" size="sm" onClick={() => void refetch()}>{t("workspace.retry")}</Button>
            </div>
          ) : null}

          <section className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6" aria-label={t("workspace.overview")}>
            {summaryCards.map(({ Icon, value, label }) => (
              <Card key={label} className="border-border/60 bg-card/80">
                <CardContent className="flex min-h-[92px] items-center gap-3 p-4">
                  <span className="rounded-xl bg-primary/10 p-2.5 text-primary"><Icon className="h-5 w-5" /></span>
                  <span className="min-w-0"><strong className="block text-xl font-bold sm:text-2xl">{isLoading ? "…" : value}</strong><span className="block truncate text-xs text-muted-foreground sm:text-sm">{label}</span></span>
                </CardContent>
              </Card>
            ))}
          </section>

          <section className="mt-5" aria-label={t("workspace.messagesNeedingReply")}>
            <Card className="overflow-hidden border-primary/20 shadow-sm">
              <CardHeader className="border-b border-border/60 bg-primary/[0.035] pb-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <CardTitle className="flex items-center gap-2 text-lg"><AlertCircle className="h-5 w-5 text-primary" />{t("workspace.messagesNeedingReply")}</CardTitle>
                    <p className="mt-1 text-sm text-muted-foreground">{t("workspace.signalsNote")}</p>
                  </div>
                  <Badge variant="secondary">{isLoading ? "…" : totalActionItems}</Badge>
                </div>
              </CardHeader>
              <CardContent className="p-3 sm:p-4">
                {!data || data.sectionErrors.smartInbox ? (
                  <WorkspacePanelState isLoading={isLoading} isOffline={isOffline} hasError={Boolean(data?.sectionErrors.smartInbox)} emptyText={t("workspace.noWorkspaceData")} loadingLabel={t("workspace.loading")} offlineLabel={t("workspace.offlineNotice")} errorLabel={t("workspace.cardLoadError")} retryLabel={t("workspace.retry")} onRetry={() => void refetch()} />
                ) : totalActionItems === 0 ? (
                  <div className="rounded-2xl border border-dashed p-6 text-center text-sm text-muted-foreground">{t("workspace.noWorkspaceData")}</div>
                ) : (
                  <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                    {data.overdueTasks.slice(0, 3).map((task) => (
                      <div key={`action-task-${task.id}`} className="rounded-2xl border p-4">
                        <div className="flex items-start gap-3">
                          <span className="rounded-xl bg-amber-500/10 p-2 text-amber-500"><ListTodo className="h-4 w-4" /></span>
                          <div className="min-w-0 flex-1">
                            <p className="font-semibold">{task.title}</p>
                            <p className="mt-1 text-xs text-destructive">{formatDate(task.dueAt, locale)}</p>
                            <div className="mt-3 flex gap-2"><Button size="sm" onClick={() => void completeTask(task.id)}>{t("workspace.completeTask")}</Button>{task.emailId ? <Button size="sm" variant="ghost" onClick={() => openEmail(task.emailId!)}>{t("workspace.openInbox")}</Button> : null}</div>
                          </div>
                        </div>
                      </div>
                    ))}
                    {waitingFollowUps.slice(0, 3).map((followUp) => (
                      <div key={`action-follow-${followUp.id}`} className="rounded-2xl border p-4">
                        <div className="flex items-start gap-3">
                          <span className="rounded-xl bg-violet-500/10 p-2 text-violet-500"><TimerReset className="h-4 w-4" /></span>
                          <div className="min-w-0 flex-1">
                            <button type="button" className="block max-w-full truncate text-start font-semibold hover:text-primary" onClick={() => openEmail(followUp.emailId)}>{followUp.emailSubject || t("workspace.noSubject")}</button>
                            <p className="mt-1 truncate text-xs text-muted-foreground">{followUp.fromEmail} · {formatDate(followUp.remindAt, locale)}</p>
                            <div className="mt-3 flex gap-2"><Button size="sm" onClick={() => void completeFollowUp(followUp.id)}>{t("workspace.completeFollowUp")}</Button><Button size="sm" variant="ghost" onClick={() => void snoozeFollowUp(followUp.id, followUp.remindAt)}>{t("workspace.snoozeFollowUp")}</Button></div>
                          </div>
                        </div>
                      </div>
                    ))}
                    {data.drafts.slice(0, 2).map((draft) => (
                      <button key={`action-draft-${draft.id}`} type="button" className="rounded-2xl border p-4 text-start hover:bg-muted/40" onClick={() => openEmail(draft.id)}>
                        <div className="flex items-start gap-3"><span className="rounded-xl bg-sky-500/10 p-2 text-sky-500"><Mail className="h-4 w-4" /></span><span className="min-w-0"><span className="block font-semibold">{draft.subject || t("workspace.noSubject")}</span><span className="mt-1 block text-xs text-muted-foreground">{formatDate(draft.createdAt, locale)}</span><span className="mt-3 block text-xs text-primary">{t("workspace.openDraft")}</span></span></div>
                      </button>
                    ))}
                    {actionEmails.slice(0, 4).map(({ email, reasons }) => (
                      <button key={`action-email-${email.id}`} type="button" className="rounded-2xl border p-4 text-start hover:bg-muted/40" onClick={() => openEmail(email.id)}>
                        <div className="flex items-start gap-3"><span className="rounded-xl bg-primary/10 p-2 text-primary"><Inbox className="h-4 w-4" /></span><span className="min-w-0"><span className="block truncate font-semibold">{email.subject || t("workspace.noSubject")}</span><span className="mt-1 block truncate text-xs text-muted-foreground">{email.fromEmail} · {formatDate(email.createdAt, locale)}</span><span className="mt-2 flex flex-wrap gap-1">{reasons.slice(0, 2).map((reason) => <Badge key={reason} variant="outline" className="text-[10px]">{reasonLabel(reason)}</Badge>)}</span></span></div>
                      </button>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </section>

          <div className="mt-5 grid gap-5 xl:grid-cols-[minmax(0,1.55fr)_minmax(320px,0.85fr)]">
            <Card className="overflow-hidden border-border/60 shadow-sm">
              <CardHeader className="border-b border-border/60 pb-4">
                <div className="flex items-center justify-between gap-3">
                  <div><CardTitle className="flex items-center gap-2"><Sparkles className="h-5 w-5 text-primary" />{t("workspace.smartInbox")}</CardTitle><p className="mt-1 text-sm text-muted-foreground">{t("workspace.smartInboxHint")}</p></div>
                  {isFetching ? <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label={t("workspace.loading")} /> : null}
                </div>
              </CardHeader>
              <CardContent className={density === "compact" ? "space-y-2 p-3" : "space-y-3 p-3 sm:p-4"}>
                {!data || data.sectionErrors.smartInbox ? (
                  <WorkspacePanelState isLoading={isLoading} isOffline={isOffline} hasError={Boolean(data?.sectionErrors.smartInbox)} emptyText={t("workspace.noImportantMessages")} loadingLabel={t("workspace.loading")} offlineLabel={t("workspace.offlineNotice")} errorLabel={t("workspace.cardLoadError")} retryLabel={t("workspace.retry")} onRetry={() => void refetch()} />
                ) : emails.length === 0 ? (
                  <div className="rounded-2xl border border-dashed p-8 text-center text-sm text-muted-foreground">{t("workspace.noImportantMessages")}</div>
                ) : (
                  emails.slice(0, 10).map(({ email, score, reasons }) => (
                    <article key={email.id} className="rounded-2xl border border-border/60 p-3.5 transition-colors hover:bg-muted/30 sm:p-4">
                      <div className="flex items-start gap-3">
                        <button type="button" onClick={() => openEmail(email.id)} className="min-w-0 flex-1 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
                          <div className="flex items-center gap-2"><span className={`h-2 w-2 shrink-0 rounded-full ${email.isRead ? "bg-muted" : "bg-primary"}`} /><span className="truncate font-semibold">{email.subject || t("workspace.noSubject")}</span><Badge variant="outline" className="shrink-0">{score}</Badge></div>
                          <span className="mt-1 block truncate text-sm text-muted-foreground" dir="auto">{email.fromEmail}</span>
                          <span className="mt-1 line-clamp-2 text-sm text-muted-foreground" dir="auto">{email.bodyText}</span>
                        </button>
                        <time className="hidden shrink-0 text-xs text-muted-foreground sm:block" dateTime={email.createdAt}>{formatDate(email.createdAt, locale)}</time>
                      </div>
                      <div className="mt-3 flex flex-wrap items-center gap-1.5">
                        {reasons.slice(0, 3).map((reason) => <Badge key={reason} variant="secondary" className="text-[10px]">{reasonLabel(reason)}</Badge>)}
                        <div className="ms-auto flex flex-wrap gap-1.5">
                          <Button size="sm" variant="ghost" onClick={() => void loadInsights(email.id)} disabled={insightLoading && insightFor === email.id}><Sparkles className="me-1 h-3.5 w-3.5" />{t("workspace.aiAction")}</Button>
                          <Button size="sm" variant="ghost" onClick={() => void convertToTask(email.id, email.subject, email.bodyText)} disabled={taskLoadingId === email.id}>{taskLoadingId === email.id ? <Loader2 className="me-1 h-3.5 w-3.5 animate-spin" /> : <ListTodo className="me-1 h-3.5 w-3.5" />}{t("workspace.createTask")}</Button>
                          <Button size="sm" variant="outline" onClick={() => {
                            if (followUpEmailId === email.id) { setFollowUpEmailId(null); return; }
                            const nextMinute = new Date(Date.now() + 60_000);
                            setFollowUpMin(new Date(nextMinute.getTime() - nextMinute.getTimezoneOffset() * 60_000).toISOString().slice(0, 16));
                            setFollowUpEmailId(email.id);
                          }}><TimerReset className="me-1 h-3.5 w-3.5" />{t("workspace.followUp")}</Button>
                        </div>
                      </div>
                      {followUpEmailId === email.id ? (
                        <div className="mt-3 flex flex-col gap-2 rounded-xl bg-muted/50 p-3 sm:flex-row sm:items-end">
                          <label className="flex-1 text-xs font-semibold">{t("workspace.remindAt")}<Input type="datetime-local" value={followUpAt} min={followUpMin} onChange={(event) => setFollowUpAt(event.target.value)} className="mt-1" /></label>
                          <Button size="sm" onClick={() => void saveFollowUp(email.id)} disabled={!followUpAt}>{t("workspace.saveReminder")}</Button>
                        </div>
                      ) : null}
                    </article>
                  ))
                )}
              </CardContent>
            </Card>

            <div className="space-y-5">
              {insightFor ? (
                <Card className="border-primary/20 bg-primary/[0.03] shadow-sm">
                  <CardHeader className="flex flex-row items-start justify-between gap-4 pb-3"><div><CardTitle className="flex items-center gap-2"><Sparkles className="h-5 w-5 text-primary" />{t("workspace.aiInsights")}</CardTitle><p className="mt-1 text-sm text-muted-foreground">{t("workspace.aiInsightsHint")}</p></div>{insightLoading ? <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /> : null}</CardHeader>
                  <CardContent>
                    {insightLoading ? <p className="text-sm text-muted-foreground">{t("workspace.loading")}</p> : insight ? <div className="space-y-4"><div><p className="text-sm font-semibold">{t("workspace.summary")}</p><p className="mt-1 text-sm text-muted-foreground" dir="auto">{insight.summary || t("workspace.noSummary")}</p></div><div><p className="text-sm font-semibold">{t("workspace.suggestedReply")}</p><p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground" dir="auto">{insight.suggestedReply || t("workspace.noSuggestedReply")}</p></div><div className="flex flex-wrap gap-2"><Badge variant="secondary">{insight.priority === "low" ? t("workspace.priorityLow") : insight.priority === "high" ? t("workspace.priorityHigh") : t("workspace.priorityNormal")}</Badge>{insight.needsFollowUp ? <Badge variant="outline">{t("workspace.followUpRecommended")}</Badge> : null}<Badge variant="outline">{Math.round(insight.confidence * 100)}%</Badge></div></div> : <p className="text-sm text-muted-foreground">{t("workspace.aiUnavailable")}</p>}
                  </CardContent>
                </Card>
              ) : null}

              <Card className="border-primary/20 bg-primary/[0.025] shadow-sm">
                <CardHeader className="pb-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <CardTitle className="flex items-center gap-2"><Sparkles className="h-5 w-5 text-primary" />{t("workspace.aiWorkspaceSummary")}</CardTitle>
                      <p className="mt-1 text-sm text-muted-foreground">{t("workspace.aiWorkspaceSummaryHint")}</p>
                    </div>
                    <Button size="sm" variant="outline" onClick={() => void loadWorkspaceInsight()} disabled={workspaceInsightLoading || (!actionEmails.length && !emails.length)}>
                      {workspaceInsightLoading ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : <Sparkles className="me-2 h-4 w-4" />}
                      {t("workspace.generateSummary")}
                    </Button>
                  </div>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <div className="rounded-xl border bg-background/60 p-3"><strong className="block text-lg">{actionEmails.length + (data?.overdueTasks.length ?? 0) + waitingFollowUps.length}</strong><span className="text-xs text-muted-foreground">{t("workspace.actionItems")}</span></div>
                    <div className="rounded-xl border bg-background/60 p-3"><strong className="block text-lg">{data?.overdueTasks.length ?? 0}</strong><span className="text-xs text-muted-foreground">{t("workspace.overdueTasks")}</span></div>
                    <div className="rounded-xl border bg-background/60 p-3"><strong className="block text-lg">{todayTasks.length}</strong><span className="text-xs text-muted-foreground">{t("workspace.todayTasks")}</span></div>
                    <div className="rounded-xl border bg-background/60 p-3"><strong className="block text-lg">{data?.upcomingEvents.length ?? 0}</strong><span className="text-xs text-muted-foreground">{t("workspace.upcomingMeetings")}</span></div>
                  </div>
                  {workspaceInsight ? (
                    <div className="rounded-xl border border-primary/15 bg-background/60 p-3">
                      <p className="text-xs font-semibold uppercase tracking-wide text-primary">{t("workspace.aiFocusInsight")}</p>
                      <p className="mt-1 text-sm" dir="auto">{workspaceInsight.summary || t("workspace.noSummary")}</p>
                      {workspaceInsight.tasks.length ? <p className="mt-2 text-xs text-muted-foreground">{t("workspace.aiTasksDetected")}: {workspaceInsight.tasks.length}</p> : null}
                      {workspaceInsight.events.length ? <p className="mt-1 text-xs text-muted-foreground">{t("workspace.aiEventsDetected")}: {workspaceInsight.events.length}</p> : null}
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">{t("workspace.aiWorkspaceSummaryUnavailable")}</p>
                  )}
                </CardContent>
              </Card>

              {showTaskPanel ? (
                <Card className="border-border/60">
                  <CardHeader className="pb-3">
                    <div className="flex items-center justify-between gap-3">
                      <CardTitle className="flex items-center gap-2"><ListTodo className="h-5 w-5 text-amber-500" />{t("navigation.tasks")}</CardTitle>
                      <Badge variant="secondary">{openTasks.length}</Badge>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    {!data || data.sectionErrors.tasks ? (
                      <WorkspacePanelState isLoading={isLoading} isOffline={isOffline} hasError={Boolean(data?.sectionErrors.tasks)} emptyText={t("workspace.noOverdueTasks")} loadingLabel={t("workspace.loading")} offlineLabel={t("workspace.offlineNotice")} errorLabel={t("workspace.cardLoadError")} retryLabel={t("workspace.retry")} onRetry={() => void refetch()} />
                    ) : (
                      <>
                        <div>
                          <div className="mb-2 flex items-center justify-between gap-2"><p className="text-xs font-semibold uppercase tracking-wide text-destructive">{t("workspace.overdueTasks")}</p><span className="text-xs text-muted-foreground">{data.overdueTasks.length}</span></div>
                          {data.overdueTasks.length ? data.overdueTasks.slice(0, 4).map((task) => (
                            <div key={`overdue-${task.id}`} className="mb-2 flex items-center gap-3 rounded-xl border border-destructive/20 bg-destructive/[0.03] p-3">
                              <button type="button" className="min-w-0 flex-1 text-start" onClick={() => task.emailId ? openEmail(task.emailId) : setLocation("/tasks")}><span className="block truncate font-medium">{task.title}</span><span className="text-xs text-destructive">{task.dueAt ? formatDate(task.dueAt, locale) : "—"}</span>{task.emailId ? <span className="mt-1 block text-[11px] text-muted-foreground">{t("workspace.linkedToEmail")}</span> : null}</button>
                              <Button size="icon" variant="ghost" aria-label={t("workspace.completeTask")} onClick={() => void completeTask(task.id)}><CheckCircle2 className="h-4 w-4" /></Button>
                            </div>
                          )) : <p className="text-sm text-muted-foreground">{t("workspace.noOverdueTasks")}</p>}
                        </div>
                        <div>
                          <div className="mb-2 flex items-center justify-between gap-2"><p className="text-xs font-semibold uppercase tracking-wide text-foreground">{t("workspace.todayTasks")}</p><span className="text-xs text-muted-foreground">{todayTasks.length}</span></div>
                          {todayTasks.length ? todayTasks.map((task) => (
                            <div key={`today-${task.id}`} className="mb-2 flex items-center gap-3 rounded-xl border p-3">
                              <button type="button" className="min-w-0 flex-1 text-start" onClick={() => task.emailId ? openEmail(task.emailId) : setLocation("/tasks")}><span className="block truncate font-medium">{task.title}</span><span className="text-xs text-muted-foreground">{task.dueAt ? formatDate(task.dueAt, locale) : "—"}</span>{task.emailId ? <span className="mt-1 block text-[11px] text-muted-foreground">{t("workspace.linkedToEmail")}</span> : null}</button>
                              <Button size="icon" variant="ghost" aria-label={t("workspace.completeTask")} onClick={() => void completeTask(task.id)}><CheckCircle2 className="h-4 w-4" /></Button>
                            </div>
                          )) : <p className="text-sm text-muted-foreground">{t("workspace.noTodayTasks")}</p>}
                        </div>
                        <div>
                          <div className="mb-2 flex items-center justify-between gap-2"><p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("workspace.upcomingTasks")}</p><span className="text-xs text-muted-foreground">{upcomingTasks.length}</span></div>
                          {upcomingTasks.length ? upcomingTasks.map((task) => (
                            <button type="button" key={`upcoming-${task.id}`} className="mb-2 flex w-full items-center justify-between gap-3 rounded-xl border p-3 text-start hover:bg-muted/40" onClick={() => task.emailId ? openEmail(task.emailId) : setLocation("/tasks")}><span className="min-w-0"><span className="block truncate font-medium">{task.title}</span><span className="text-xs text-muted-foreground">{task.dueAt ? formatDate(task.dueAt, locale) : "—"}</span></span><ArrowUpRight className="h-4 w-4 shrink-0 text-muted-foreground" /></button>
                          )) : <p className="text-sm text-muted-foreground">{t("workspace.noUpcomingTasks")}</p>}
                        </div>
                      </>
                    )}
                    <Button variant="outline" size="sm" className="w-full" onClick={() => setLocation("/tasks")}><ListTodo className="me-2 h-4 w-4" />{t("workspace.openTasks")}</Button>
                  </CardContent>
                </Card>
              ) : null}

              <Card className="border-border/60">
                <CardHeader className="pb-3"><div className="flex items-center justify-between gap-3"><CardTitle className="flex items-center gap-2"><CalendarDays className="h-5 w-5 text-emerald-500" />{t("workspace.upcomingMeetings")}</CardTitle><Badge variant="secondary">{data?.upcomingEvents.length ?? 0}</Badge></div></CardHeader>
                <CardContent className="space-y-2.5">
                  {!data || data.sectionErrors.meetings ? <WorkspacePanelState isLoading={isLoading} isOffline={isOffline} hasError={Boolean(data?.sectionErrors.meetings)} emptyText={t("workspace.noUpcomingMeetings")} loadingLabel={t("workspace.loading")} offlineLabel={t("workspace.offlineNotice")} errorLabel={t("workspace.cardLoadError")} retryLabel={t("workspace.retry")} onRetry={() => void refetch()} /> : data.upcomingEvents.length ? data.upcomingEvents.slice(0, 5).map((event) => <div key={event.id} className="rounded-xl border p-3">
                    <button type="button" className="flex w-full items-start justify-between gap-3 text-start hover:bg-muted/20" onClick={() => event.emailId ? openEmail(event.emailId) : setLocation("/calendar")}>
                      <span className="min-w-0"><span className="block truncate font-medium">{event.title}</span><span className="mt-1 block text-xs text-muted-foreground">{dateFormatter.format(new Date(event.startsAt))}</span>{event.location ? <span className="mt-1 flex items-center gap-1 truncate text-xs text-muted-foreground"><MapPin className="h-3 w-3 shrink-0" />{event.location}</span> : null}<span className="mt-1 flex items-center gap-1 text-[11px] text-muted-foreground"><Users className="h-3 w-3 shrink-0" />{t("workspace.attendeesUnavailable")}</span></span><ArrowUpRight className="h-4 w-4 shrink-0 text-muted-foreground" /></button>
                    <div className="mt-2 flex justify-end"><Button size="sm" variant="ghost" onClick={() => setLocation("/calendar")}><CalendarDays className="me-1 h-3.5 w-3.5" />{t("workspace.openCalendar")}</Button></div>
                  </div>) : <p className="text-sm text-muted-foreground">{t("workspace.noUpcomingMeetings")}</p>}
                  <Button variant="outline" size="sm" className="w-full" onClick={() => setLocation("/calendar")}><CalendarDays className="me-2 h-4 w-4" />{t("workspace.openCalendar")}</Button>
                </CardContent>
              </Card>

              {showDraftPanel ? (
                <Card className="border-border/60">
                  <CardHeader className="pb-3"><CardTitle className="flex items-center gap-2"><Mail className="h-5 w-5 text-sky-500" />{t("workspace.draftsPanel")}</CardTitle></CardHeader>
                  <CardContent className="space-y-2.5">{!data || data.sectionErrors.drafts ? <WorkspacePanelState isLoading={isLoading} isOffline={isOffline} hasError={Boolean(data?.sectionErrors.drafts)} emptyText={t("workspace.noDrafts")} loadingLabel={t("workspace.loading")} offlineLabel={t("workspace.offlineNotice")} errorLabel={t("workspace.cardLoadError")} retryLabel={t("workspace.retry")} onRetry={() => void refetch()} /> : data.drafts.length ? data.drafts.slice(0, 5).map((draft) => <button type="button" key={draft.id} className="flex w-full items-center justify-between gap-3 rounded-xl border p-3 text-start hover:bg-muted/40" onClick={() => openEmail(draft.id)}><span className="min-w-0"><span className="block truncate font-medium">{draft.subject || t("workspace.noSubject")}</span><span className="mt-1 block text-xs text-muted-foreground">{formatDate(draft.createdAt, locale)}</span></span><ArrowUpRight className="h-4 w-4 shrink-0 text-muted-foreground" /></button>) : <p className="text-sm text-muted-foreground">{t("workspace.noDrafts")}</p>}<Button variant="outline" size="sm" className="w-full" onClick={() => setLocation("/folder/drafts")}><Mail className="me-2 h-4 w-4" />{t("workspace.openDraft")}</Button></CardContent>
                </Card>
              ) : null}

              <Card className="border-border/60">
                <CardHeader className="pb-3"><CardTitle className="flex items-center gap-2"><Clock3 className="h-5 w-5 text-violet-500" />{t("workspace.followUpCenter")}</CardTitle></CardHeader>
                <CardContent className="space-y-2.5">{!data || data.sectionErrors.followUps ? <WorkspacePanelState isLoading={isLoading} isOffline={isOffline} hasError={Boolean(data?.sectionErrors.followUps)} emptyText={t("workspace.noFollowUps")} loadingLabel={t("workspace.loading")} offlineLabel={t("workspace.offlineNotice")} errorLabel={t("workspace.cardLoadError")} retryLabel={t("workspace.retry")} onRetry={() => void refetch()} /> : data.followUps.length ? data.followUps.slice(0, 6).map((followUp) => <div key={followUp.id} className="rounded-xl border p-3"><div className="flex items-start justify-between gap-3"><button type="button" className="min-w-0 text-start" onClick={() => openEmail(followUp.emailId)}><span className="block truncate font-medium">{followUp.emailSubject || t("workspace.noSubject")}</span><span className="mt-1 block truncate text-xs text-muted-foreground">{followUp.fromEmail} · {formatDate(followUp.remindAt, locale)}</span></button><Badge variant={followUp.status === "open" ? "default" : "secondary"}>{followUp.waitingForReply ? t("workspace.waitingForReply") : followUp.status}</Badge></div><div className="mt-2 flex flex-wrap justify-end gap-2"><Button size="sm" variant="ghost" onClick={() => void snoozeFollowUp(followUp.id, followUp.remindAt)}><Clock3 className="me-1 h-3.5 w-3.5" />{t("workspace.snoozeFollowUp")}</Button><Button size="sm" variant="outline" onClick={() => void completeFollowUp(followUp.id)}><CheckCircle2 className="me-1 h-3.5 w-3.5" />{t("workspace.completeFollowUp")}</Button></div></div>) : <p className="text-sm text-muted-foreground">{t("workspace.noFollowUps")}</p>}</CardContent>
              </Card>

              <Card className="border-primary/15 bg-primary/[0.025]">
                <CardHeader className="pb-3"><CardTitle className="flex items-center gap-2"><Sparkles className="h-5 w-5 text-primary" />{t("workspace.aiInsights")}</CardTitle></CardHeader>
                <CardContent className="space-y-3"><p className="text-sm text-muted-foreground">{t("workspace.aiInsightsHint")}</p><Button variant="outline" size="sm" className="w-full" onClick={() => setLocation("/ai")}><Sparkles className="me-2 h-4 w-4" />{t("navigation.ai")}</Button></CardContent>
              </Card>
            </div>
          </div>

          <footer className="mt-5 flex flex-col gap-3 rounded-2xl border border-border/60 bg-muted/20 p-4 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
            <span>{t("workspace.dataNote")}</span>
            <Button variant="ghost" size="sm" onClick={() => setLocation("/")}><ArrowUpRight className="me-1 h-4 w-4" />{t("workspace.openInbox")}</Button>
          </footer>
        </div>
      </main>

      <nav className="fixed inset-x-0 bottom-0 z-40 border-t border-border/70 bg-background/95 p-2 backdrop-blur lg:hidden" aria-label={t("navigation.primary")}>
        <div className="mx-auto grid max-w-lg grid-cols-4 gap-1">
          <button type="button" onClick={() => setLocation("/")} className="flex min-h-12 flex-col items-center justify-center rounded-xl text-xs text-muted-foreground hover:bg-muted/60"><Inbox className="mb-1 h-4 w-4" />{t("navigation.inbox")}</button>
          <button type="button" onClick={() => setLocation("/workspace")} className="flex min-h-12 flex-col items-center justify-center rounded-xl bg-primary/10 text-xs font-semibold text-primary"><Sparkles className="mb-1 h-4 w-4" />{t("navigation.workspace")}</button>
          <button type="button" onClick={() => setLocation("/tasks")} className="flex min-h-12 flex-col items-center justify-center rounded-xl text-xs text-muted-foreground hover:bg-muted/60"><ListTodo className="mb-1 h-4 w-4" />{t("navigation.tasks")}</button>
          <button type="button" onClick={() => setLocation("/calendar")} className="flex min-h-12 flex-col items-center justify-center rounded-xl text-xs text-muted-foreground hover:bg-muted/60"><CalendarDays className="mb-1 h-4 w-4" />{t("navigation.calendar")}</button>
        </div>
      </nav>
    </div>
  );
}
