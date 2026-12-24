import { MuteConversation } from "@/components/mail-alert-options";
import { featureRequest } from "@/lib/feature-api";
import { useMailboxSelection } from "@/hooks/use-mailbox-selection";
import { useEffect, useRef, useState } from "react";
import React from "react";
import { useLocation, useParams } from "wouter";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { CalendarDays, Folder, Users, Menu, Mail, MailOpen, Paperclip, SquarePen, UserRound } from "lucide-react";
import { Sidebar } from "@/components/sidebar";
import { EmailList } from "@/components/email-list";
import { EmailDetail } from "@/components/email-detail";
import { ComposeModal, type ComposeAttachment } from "@/components/compose-modal";
import {
  useListFolders,
  useListEmails,
  getEmail,
  getGetEmailQueryKey,
  useMoveEmail,
  type Email,
} from "@workspace/api-client-react";
import type { EmailCategory, FocusMode } from "@/lib/feature-api";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { isRtlLocale } from "@/lib/i18n-config";
import { useAuth } from "@/hooks/use-auth";
import { useI18n } from "@/hooks/use-i18n";
import { getGmailStatus, syncGmail } from "../lib/gmail-api";
import { getGetInboxStatsQueryKey, getListEmailsQueryKey } from "@workspace/api-client-react";

import { EmailVerificationBanner } from "@/components/email-verification-banner";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { TwoFactorBanner } from "@/components/two-factor-banner";
import { ProductivityContextControls } from "@/components/productivity-context-controls";

type ComposeDefaults = {
  sender?: string;
  draftId?: string;
  to?: string;
  cc?: string;
  bcc?: string;
  subject?: string;
  body?: string;
  replyToId?: string;
  inReplyTo?: string;
  references?: string[];
  attachments?: ComposeAttachment[];
};

function addSubjectPrefix(subject: string, prefix: "Re:" | "Fwd:"): string {
  const cleanSubject = subject.trim() || "(No subject)";

  return cleanSubject.toLowerCase().startsWith(prefix.toLowerCase())
    ? cleanSubject
    : `${prefix} ${cleanSubject}`;
}

function formatAddress(address: { email: string; name?: string | null }): string {
  return address.name ? `${address.name} <${address.email}>` : address.email;
}

const QUOTED_MESSAGE_MARKER =
  /(?:^\s*-{5,}\s*(?:Original message|Forwarded message)\s*-{5,}\s*$|^\s*On .+\bwrote:\s*$|^\s*في .+(?:كتب|كتبت).*:\s*$|^\s*>)/im;

function removeQuotedHistory(bodyText: string): string {
  const markerMatch = QUOTED_MESSAGE_MARKER.exec(bodyText);

  if (!markerMatch || markerMatch.index === undefined) {
    return bodyText.trim();
  }

  return bodyText.slice(0, markerMatch.index).trim();
}

function createQuotedMessage(email: Email, heading: string): string {
  const recipients = email.to.map(formatAddress).join(", ");

  const messageDate = new Date(email.sentAt || email.createdAt).toLocaleString();

  const latestMessageText = removeQuotedHistory(email.bodyText || "");

  return [
    `---------- ${heading} ----------`,
    `From: ${formatAddress(email.from)}`,
    `Date: ${messageDate}`,
    `Subject: ${email.subject || "(No subject)"}`,
    `To: ${recipients}`,
    "",
    latestMessageText,
  ].join("\n");
}

function getComposeAttachments(email: Email): ComposeAttachment[] {
  return (email.attachments || []).map((attachment) => ({
    filename: attachment.filename,
    url: attachment.url,
    size: attachment.size,
    mimeType: attachment.mimeType,
  }));
}

function removeDuplicateRecipients(
  addresses: Array<{
    email: string;
    name?: string | null;
  }>,
  currentUserEmail?: string,
): string[] {
  const uniqueEmails = new Map<string, string>();

  const normalizedCurrentEmail = currentUserEmail?.trim().toLowerCase();

  for (const address of addresses) {
    const email = address.email?.trim();

    if (!email) {
      continue;
    }

    const normalizedEmail = email.toLowerCase();

    if (normalizedCurrentEmail && normalizedEmail === normalizedCurrentEmail) {
      continue;
    }

    if (!uniqueEmails.has(normalizedEmail)) {
      uniqueEmails.set(normalizedEmail, email);
    }
  }

  return Array.from(uniqueEmails.values());
}

/** Translate a system folder slug to a user-facing label. */
function useFolderLabel(folder: string) {
  const { t } = useI18n();
  const key = `folder.${folder}`;
  const translated = t(key);
  // Fall back to capitalised slug for custom folders
  return translated !== key ? translated : folder.charAt(0).toUpperCase() + folder.slice(1);
}

// Match the original desktop sidebar breakpoint, including desktop-mode browsers.
const mailboxMedia = "(max-width: 767px)";
function subscribeToLayout(listener: () => void) {
  const media = window.matchMedia(mailboxMedia);
  media.addEventListener("change", listener);
  return () => media.removeEventListener("change", listener);
}
const isCompactMailbox = () => window.matchMedia(mailboxMedia).matches;

type ScopedMailbox = { accountId: string; folder: string; provider: "gmail" | "outlook"; tab: string };
export default function Inbox({ mailbox }: { mailbox?: ScopedMailbox } = {}) {
  const isScopedMailbox = Boolean(mailbox);
  const compact = React.useSyncExternalStore(subscribeToLayout, isCompactMailbox, () => false);
  const params = useParams();
  const [, setLocation] = useLocation();
  const folder = mailbox?.folder || params.folder || "inbox";
  const { user } = useAuth();
  const { t, locale } = useI18n();
  const queryClient = useQueryClient();
  const moveEmailMutation = useMoveEmail();
  const originalLabel = useFolderLabel(folder);
  const custom = useListFolders();
  const folderLabel = custom.data?.find(row=>row.id===folder)?.name ?? originalLabel;

  const [selectedEmailId, setSelectedEmailId] = useState<string | null>(() => {
    if (mailbox || typeof window === "undefined") return null;
    return new URLSearchParams(window.location.search).get("email");
  });

  const [savedAccountId, setAccountId] = useMailboxSelection();
  const accountId = mailbox?.accountId ?? savedAccountId;
  const [pushLink] = useState(() => new URLSearchParams(mailbox ? "" : window.location.search));
  const targetMailbox = pushLink.get("owner") === user?.id ? pushLink.get("mailbox") : null;
  const [actionError, setActionError] = useState(false);
  const [working, setWorking] = useState(false);
  useEffect(() => {
    if (targetMailbox) setAccountId(targetMailbox);
  }, [targetMailbox, setAccountId]);
  const listPane = useRef<HTMLElement>(null);
  const returnPosition = useRef<{ folder: string; account: string; top: number; row: HTMLElement | null } | null>(null);
  React.useLayoutEffect(() => {
    const saved = returnPosition.current;
    if (selectedEmailId || !saved) return;
    returnPosition.current = null;
    if (saved.folder !== folder || saved.account !== accountId) return;
    const viewport = listPane.current?.querySelector("[data-radix-scroll-area-viewport]");
    if (viewport) {
      saved.row?.focus({ preventScroll: true });
      viewport.scrollTop = saved.top;
    }
  }, [selectedEmailId, folder, accountId]);

  const openSelectedEmail = React.useCallback((id: string) => {
    if (isScopedMailbox) { setSelectedEmailId(id); return; }
    if (compact && !selectedEmailId) {
      const viewport = listPane.current?.querySelector("[data-radix-scroll-area-viewport]");
      if (viewport) returnPosition.current = {
        folder, account: accountId, top: viewport.scrollTop,
        row: viewport.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`),
      };
    }
    if (!selectedEmailId) {
      const url = new URL(window.location.href);
      url.searchParams.set("email", id);

      window.history.pushState(
        {
          ...window.history.state,
          __zephyxEmailDetail: true,
          __zephyxEmailId: id,
        },
        "",
        url.toString(),
      );
    } else {
      const url = new URL(window.location.href);
      url.searchParams.set("email", id);

      window.history.replaceState(
        {
          ...window.history.state,
          __zephyxEmailDetail: window.history.state?.__zephyxEmailDetail,
          __zephyxEmailId: id,
        },
        "",
        url.toString(),
      );
    }

    setSelectedEmailId(id);
  }, [isScopedMailbox, compact, selectedEmailId, folder, accountId]);

  const closeSelectedEmail = React.useCallback(() => {
    if (isScopedMailbox) { setSelectedEmailId(null); return; }
    if (window.history.state?.__zephyxEmailDetail) {
      window.history.back();
      return;
    }

    const url = new URL(window.location.href);
    url.searchParams.delete("email");

    window.history.replaceState(
      {
        ...window.history.state,
        __zephyxEmailDetail: false,
        __zephyxEmailId: undefined,
      },
      "",
      url.toString(),
    );

    setSelectedEmailId(null);
  }, [isScopedMailbox]);

  useEffect(() => {
    if (isScopedMailbox) return;
    const handleBrowserBack = () => {
      const emailId = new URLSearchParams(window.location.search).get("email");
      setSelectedEmailId(emailId);
    };

    window.addEventListener("popstate", handleBrowserBack);

    return () => {
      window.removeEventListener("popstate", handleBrowserBack);
    };
  }, [isScopedMailbox]);

  const [searchQuery, setSearchQuery] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [hasAttachments, setHasAttachments] = useState<boolean | undefined>(undefined);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [sizeMin, setSizeMin] = useState("");
  const [sizeMax, setSizeMax] = useState("");
  const [labelFilter, setLabelFilter] = useState("");
  const [category, setCategory] = useState<EmailCategory | undefined>(undefined);

  const [isComposeOpen, setIsComposeOpen] = useState(false);

  const [composeDefaults, setComposeDefaults] = useState<ComposeDefaults>({});

  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  const [focusMode, setFocusMode] = useState<FocusMode>("focus");

  const standardFolders = [
    "inbox",
    "sent",
    "drafts",
    "starred",
    "archive",
    "trash",
    "spam",
    "snoozed",
  ];

  const isCustomFolder = !standardFolders.includes(folder);

  const queryParams = {
    folder: isCustomFolder ? undefined : (folder as NonNullable<Parameters<typeof useListEmails>[0]>["folder"]),

    folderId: isCustomFolder ? folder : undefined,

    search: searchQuery || undefined,
    dateFrom: dateFrom ? new Date(`${dateFrom}T00:00:00`).toISOString() : undefined,
    dateTo: dateTo ? new Date(`${dateTo}T23:59:59.999`).toISOString() : undefined,
    hasAttachments: mailbox?.tab === "files" ? (mailbox.provider === "gmail" ? true : undefined) : hasAttachments,
    unreadOnly: mailbox?.tab === "unread" || unreadOnly || undefined,
    sizeMin: sizeMin ? Number(sizeMin) : undefined,
    sizeMax: sizeMax ? Number(sizeMax) : undefined,
    label: mailbox?.tab === "files" && mailbox.provider === "outlook" ? "Attachments available in Outlook" : labelFilter || undefined,
    category,
    accountId: accountId === "all" ? undefined : accountId,
  } as Parameters<typeof useListEmails>[0] & { accountId?: string };

  const { data: emailsData, isLoading: emailsLoading, isError: listFailed, refetch: retryList } = useListEmails(queryParams, {
    query: { queryKey: getListEmailsQueryKey(queryParams), refetchInterval: 5_000 },
  });

  const [selectionScope, setSelectionScope] = useState({ accountId, owner: user?.id });
  if (selectionScope.accountId !== accountId || selectionScope.owner !== user?.id) {
    setSelectionScope({ accountId, owner: user?.id });
    if (targetMailbox !== accountId || selectedEmailId !== pushLink.get("email")) setSelectedEmailId(null);
  }

  const { data: selectedEmailData, isError: readerError, refetch: retryReader } = useQuery({
    queryKey: selectedEmailId ? getGetEmailQueryKey(selectedEmailId) : ["email", "not-selected"],

    queryFn: () => getEmail(selectedEmailId!),

    enabled: Boolean(selectedEmailId),
  });

  // NOVAMAIL_GMAIL_AUTO_SYNC_START
  useEffect(() => {
    let cancelled = false;
    if (mailbox?.provider === "outlook") return;
    let syncRunning = false;

    const runAutomaticGmailSync = async () => {
      if (cancelled || syncRunning || document.visibilityState !== "visible") {
        return;
      }

      syncRunning = true;

      try {
        const status = await getGmailStatus();

        const accounts = (status.accounts ?? []).filter(account =>
          account.syncStatus === "connected" && (accountId === "all" || account.id === accountId)
        );
        if (cancelled || !accounts.length) return;

        for (const account of accounts) {
          if (cancelled) return;
          // Another sync may already be running for this mailbox.
          await syncGmail(account.id).catch(() => undefined);
        }
        if (cancelled) return;

        // A sync can update existing Gmail messages without importing a new one.
        // Refresh the UI after every successful sync so label/read/star/folder
        // changes become visible immediately.
        await Promise.all([
          queryClient.invalidateQueries({
            queryKey: getListEmailsQueryKey(),
          }),
          queryClient.invalidateQueries({
            queryKey: getGetInboxStatsQueryKey(),
          }),
        ]);

        window.dispatchEvent(new Event("novamail:thread-updated"));
      } catch {
        // Background Gmail sync failure is intentionally not exposed in the browser console.
      } finally {
        syncRunning = false;
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void runAutomaticGmailSync();
      }
    };

    void runAutomaticGmailSync();

    const intervalId = window.setInterval(() => {
      void runAutomaticGmailSync();
    }, 60_000);

    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);

      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [accountId, queryClient, mailbox?.provider]);
  // NOVAMAIL_GMAIL_AUTO_SYNC_END

  const handleCompose = () => {
    setComposeDefaults({});
    setIsComposeOpen(true);
  };

  const handleReply = (email: Email) => {
    setComposeDefaults({
      sender: (email as Email & { accountId?: string }).accountId ?? undefined,
      to: email.from.email,
      cc: "",
      bcc: "",

      subject: addSubjectPrefix(email.subject, "Re:"),

      body: createQuotedMessage(email, "Original message"),

      replyToId: email.id,
      inReplyTo: email.messageId || undefined,
      references: [...(email.references || []), ...(email.messageId ? [email.messageId] : [])],
    });

    setIsComposeOpen(true);
  };

  const consumedClick = useRef(false);
  useEffect(() => {
    const receipt = pushLink.get("receipt");
    if (!receipt || consumedClick.current || !user || !selectedEmailData ||
        selectedEmailData.id !== pushLink.get("email") || user.id !== pushLink.get("owner") ||
        (targetMailbox && targetMailbox !== accountId)) return;
    consumedClick.current = true;
    void (async () => {
      const cache = await caches.open("mail-alert-clicks-v1");
      const key = "/_alert_click/" + encodeURIComponent(receipt);
      const record = await cache.match(key);
      if (!record || !(await cache.delete(key)) || Number(record.headers.get("Expires-At")) < Date.now()) return;
      const click = await record.json();
      if (click.owner !== user.id || click.emailId !== selectedEmailData.id) return;
      if (click.action === "reply") { handleReply(selectedEmailData); return; }
      if (click.action !== "read" && click.action !== "archive") return;
      setWorking(true);
      const read = click.action === "read";
      await featureRequest("/emails/" + encodeURIComponent(click.emailId) + (read ? "/read" : "/move"),
        { method: "PATCH", body: JSON.stringify(read ? { isRead: true } : { folder: "archive" }) });
      await queryClient.invalidateQueries();
      closeSelectedEmail();
    })().catch(() => setActionError(true)).finally(() => setWorking(false));
  }, [user, selectedEmailData, targetMailbox, accountId, pushLink, queryClient, closeSelectedEmail]);

  const handleReplyAll = (email: Email) => {
    const primaryRecipients = removeDuplicateRecipients(
      [email.from, ...(email.to || [])],
      user?.email,
    );
    const primarySet = new Set(primaryRecipients.map((recipient) => recipient.toLowerCase()));
    const ccRecipients = removeDuplicateRecipients(email.cc || [], user?.email).filter(
      (recipient) => !primarySet.has(recipient.toLowerCase()),
    );

    setComposeDefaults({
      sender: (email as Email & { accountId?: string }).accountId ?? undefined,
      to: primaryRecipients.join(", "),
      cc: ccRecipients.join(", "),
      bcc: "",

      subject: addSubjectPrefix(email.subject, "Re:"),

      body: createQuotedMessage(email, "Original message"),

      replyToId: email.id,
      inReplyTo: email.messageId || undefined,
      references: [...(email.references || []), ...(email.messageId ? [email.messageId] : [])],
    });

    setIsComposeOpen(true);
  };

  const handleForward = (email: Email) => {
    setComposeDefaults({
      sender: (email as Email & { accountId?: string }).accountId ?? undefined,
      to: "",
      cc: "",
      bcc: "",

      subject: addSubjectPrefix(email.subject, "Fwd:"),

      body: createQuotedMessage(email, "Forwarded message"),
      attachments: getComposeAttachments(email),
      replyToId: undefined,
      inReplyTo: undefined,
      references: email.references || [],
    });

    setIsComposeOpen(true);
  };

  const emails = React.useMemo(() => emailsData?.emails || [], [emailsData?.emails]);

  const handleEmailSelect = React.useCallback((id: string) => {
    if (folder === "drafts") {
      const draft = emails.find((email) => email.id === id);

      if (!draft) {
        return;
      }

      closeSelectedEmail();

      setComposeDefaults({
        draftId: draft.id,
        sender: (draft as Email & { gmailSenderAccountId?: string }).gmailSenderAccountId ?? undefined,
        to: (draft.to || [])
          .map((recipient) => recipient.email)
          .filter(Boolean)
          .join(", "),
        cc: (draft.cc || [])
          .map((recipient) => recipient.email)
          .filter(Boolean)
          .join(", "),
        bcc: (draft.bcc || [])
          .map((recipient) => recipient.email)
          .filter(Boolean)
          .join(", "),
        subject: draft.subject || "",
        body: draft.bodyText || "",
        replyToId: draft.replyToId || undefined,
        inReplyTo: draft.inReplyTo || undefined,
        references: draft.references || [],
        attachments: getComposeAttachments(draft),
      });

      setIsComposeOpen(true);
      return;
    }

    openSelectedEmail(id);
  }, [folder, emails, closeSelectedEmail, openSelectedEmail]);

  React.useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isTyping = Boolean(
        target &&
        (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)),
      );
      if (isTyping || event.ctrlKey || event.metaKey || event.altKey) return;

      const key = event.key.toLowerCase();
      if (key === "c") {
        event.preventDefault();
        handleCompose();
        return;
      }
      if (key === "r" && selectedEmailData && !isComposeOpen) {
        event.preventDefault();
        handleReply(selectedEmailData);
        return;
      }
      if (key === "e" && selectedEmailId) {
        event.preventDefault();
        void moveEmailMutation
          .mutateAsync({ id: selectedEmailId, data: { folder: "archive", customFolderId: null } })
          .then(async () => {
            await queryClient.invalidateQueries({ queryKey: getListEmailsQueryKey() });
            closeSelectedEmail();
          })
          .catch(() => undefined);
        return;
      }
      if ((key === "j" || key === "k") && emails.length > 0) {
        event.preventDefault();
        const currentIndex = selectedEmailId
          ? emails.findIndex((email) => email.id === selectedEmailId)
          : -1;
        const nextIndex =
          key === "j"
            ? Math.min(emails.length - 1, currentIndex < 0 ? 0 : currentIndex + 1)
            : Math.max(0, currentIndex < 0 ? emails.length - 1 : currentIndex - 1);
        const nextEmail = emails[nextIndex];
        if (nextEmail) handleEmailSelect(nextEmail.id);
      }
    };

    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, [emails, selectedEmailData, selectedEmailId, isComposeOpen, moveEmailMutation, queryClient, closeSelectedEmail, handleEmailSelect]);

  const contextControls = (
    <ProductivityContextControls accountId={accountId} focusMode={focusMode} onAccountChange={setAccountId} onFocusModeChange={setFocusMode} />
  );
  const messageList = (
    <EmailList
      splitInbox={!mailbox && folder==="inbox"}
      composeAction={(!!mailbox || compact) && <Button type="button" size="icon" className={cn("size-11 shrink-0 rounded-xl text-white", !mailbox ? "bg-primary hover:bg-primary/90" : mailbox.provider === "outlook" ? "bg-blue-600 hover:bg-blue-700" : "bg-rose-600 hover:bg-rose-700")}
        onClick={handleCompose} aria-label={t("inbox.compose")} title={t("inbox.compose")}><SquarePen /></Button>}
      compact={compact}
              emails={emails}
              selectedEmailId={selectedEmailId}
              onSelectEmail={handleEmailSelect}
              searchQuery={searchQuery}
              setSearchQuery={setSearchQuery}
              dateFrom={dateFrom}
              setDateFrom={setDateFrom}
              dateTo={dateTo}
              setDateTo={setDateTo}
              hasAttachments={hasAttachments}
              setHasAttachments={setHasAttachments}
              unreadOnly={unreadOnly}
              setUnreadOnly={setUnreadOnly}
              sizeMin={sizeMin}
              setSizeMin={setSizeMin}
              sizeMax={sizeMax}
              setSizeMax={setSizeMax}
              labelFilter={labelFilter}
              setLabelFilter={setLabelFilter}
              category={category}
              setCategory={setCategory}
              categoryCounts={emailsData?.categoryCounts}
              isLoading={emailsLoading}
              currentFolder={folder}
            />
  );
  const detail = (
    <EmailDetail
              key={selectedEmailId}
              providerView
              zephyx={!mailbox}
              email={selectedEmailData || null}
              onReply={handleReply}
              onReplyAll={handleReplyAll}
              onForward={handleForward}
              onClose={closeSelectedEmail}
              currentFolder={folder}
            />
  );

  const reader = selectedEmailId && !selectedEmailData
            ? <div className="grid h-full place-items-center" role="status">{readerError
              ? <Button variant="outline" onClick={() => void retryReader()}>{t("common.retry")}</Button>
              : t("common.loading")}</div>
            : detail;
  const scopedList = listFailed ? <button className="m-auto rounded-xl border p-3" onClick={() => void retryList()}>
    {t("common.retry")}
  </button> : messageList;
  return (
    <div data-provider={mailbox ? undefined : "zephyx"} dir={compact ? (isRtlLocale(locale) ? "rtl" : "ltr") : undefined} className={mailbox ? "relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background" : "novamail-global-shell h-screen w-full flex flex-col overflow-hidden bg-background"} data-compact-mailbox={compact || undefined}>
      {mailbox ? <div className="flex min-h-0 min-w-0 flex-1">
        <section ref={listPane} className={cn("relative flex min-h-0 min-w-0 flex-col", compact ? "flex-1" : "w-[42%] border-e", compact && selectedEmailId && "hidden")}>
          {scopedList}
        </section>
        {(!compact || selectedEmailId) && <section data-reading={compact && selectedEmailId ? "true" : undefined} className="flex min-h-0 min-w-0 flex-1 flex-col">
          {compact && <div className="flex shrink-0 items-center justify-between border-b px-2">
            <Button variant="ghost" className="h-11 gap-2" onClick={closeSelectedEmail}>{isRtlLocale(locale) ? "→" : "←"} {t("inbox.backToList")}</Button>
            <span dir="ltr" className="px-2 text-sm font-semibold text-muted-foreground">{mailbox.provider === "outlook" ? "Outlook" : "Gmail"}</span>
          </div>}
          <div className="min-h-0 flex-1">{reader}</div>
        </section>}
      </div> : <>
      {selectedEmailData?.id === pushLink.get("email") && selectedEmailData && pushLink.has("pushAction") && (
        <div className="flex flex-wrap items-center gap-3 border-b p-2" aria-busy={working}>
          <button onClick={() => handleReply(selectedEmailData)}>{t("pushSettings.reply")}</button>
          {(["read", "archive"] as const).map(action => <button key={action} disabled={working} onClick={async () => {
            setWorking(true); setActionError(false);
            try {
              const read = action === "read";
              await featureRequest("/emails/" + encodeURIComponent(selectedEmailData.id) + (read ? "/read" : "/move"),
                { method: "PATCH", body: JSON.stringify(read ? { isRead: true } : { folder: "archive" }) });
              await queryClient.invalidateQueries();
              closeSelectedEmail();
            } catch { setActionError(true); } finally { setWorking(false); }
          }}>{t("pushSettings." + action)}</button>)}
          <MuteConversation account={targetMailbox || accountId} thread={selectedEmailData.threadId || selectedEmailData.id} />
          {actionError && <span role="alert">{t("pushSettings.saveError")}</span>}
        </div>
      )}
      {selectedEmailData && !(selectedEmailData.id === pushLink.get("email") && pushLink.has("pushAction")) &&
        <MuteConversation account={(selectedEmailData as Email & { accountId?: string }).accountId || "local"}
          thread={selectedEmailData.threadId || selectedEmailData.id} />}
      <EmailVerificationBanner collapsible />
      <TwoFactorBanner email={user?.email} onEnable={() => setLocation("/settings")} collapsible />
      {compact ? (
        <main className="relative flex-1 min-h-0 min-w-0">
          {/* Keep the same scroll viewport and filters mounted behind the reader. */}
          <section ref={listPane} className={cn("absolute inset-0 flex flex-col", selectedEmailId && "invisible")} inert={Boolean(selectedEmailId)}>
            <header className="mailbox-phone-header">
              <Sheet open={mobileSidebarOpen} onOpenChange={setMobileSidebarOpen}>
                <SheetTrigger asChild>
                  <Button variant="ghost" size="icon" aria-label={t("inbox.mobileNavigation")}><Menu /></Button>
                </SheetTrigger>
                <SheetContent side="left" className="max-w-sm p-0" aria-describedby={undefined}>
                  <SheetTitle className="sr-only">{t("inbox.mobileNavigation")}</SheetTitle>
                  <Sidebar currentFolder={folder} className="w-full min-h-0"
                    onSelectFolder={() => setMobileSidebarOpen(false)}
                    onCompose={() => { setMobileSidebarOpen(false); handleCompose(); }} />
                </SheetContent>
              </Sheet>
              <strong dir="auto" className="truncate">{folderLabel}</strong>
              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="ghost" size="icon" aria-label={t("workspace.accountSwitcher")}><UserRound /></Button>
                </PopoverTrigger>
                <PopoverContent className="mailbox-popover" collisionPadding={8} aria-label={t("workspace.accountSwitcher")}>{contextControls}</PopoverContent>
              </Popover>
            </header>
            {scopedList}
            <nav className="grid shrink-0 grid-cols-6 border-t bg-card pt-1 [padding-bottom:max(4px,env(safe-area-inset-bottom))]" aria-label={t("provider.mail")}>
              {([
                [Mail, "provider.mail", !unreadOnly && hasAttachments === undefined, () => { setUnreadOnly(false); setHasAttachments(undefined); }],
                [MailOpen, "inbox.unread", unreadOnly, () => setUnreadOnly(v => !v)],
                [Paperclip, "email.attachments", hasAttachments === true, () => setHasAttachments(v => v ? undefined : true)],
                [Folder, "inbox.folders", false, () => setLocation("/folders")],
                [CalendarDays, "navigation.calendar", false, () => setLocation("/calendar")],
                [Users, "provider.contacts", false, () => setLocation("/contacts")],
              ] as const).map(([Icon, label, active, toggle]) =>
                <button key={label} type="button" aria-pressed={active} onClick={toggle}
                  className={cn("flex min-h-12 min-w-0 flex-col items-center justify-center gap-1 rounded-xl px-0.5 text-[11px] [overflow-wrap:anywhere]", active ? "bg-primary/10 font-semibold text-primary" : "text-muted-foreground")}>
                  <Icon className="size-5"/>{t(label)}
                </button>)}
            </nav>
          </section>
          {selectedEmailId && (
            <section className="absolute inset-0 flex min-w-0 flex-col bg-background">
              <header className="shrink-0 border-b p-1">
                <Button variant="ghost" onClick={closeSelectedEmail}>
                  {isRtlLocale(locale) ? "→" : "←"} {t("inbox.backToList")}
                </Button>
              </header>
              <div className="min-h-0 flex-1">{reader}</div>
            </section>
          )}
        </main>
      ) : (
        <div className="min-h-0 flex-1 flex overflow-hidden">
          <ResizablePanelGroup direction="horizontal" className="h-full items-stretch">
            <ResizablePanel defaultSize={20} minSize={15} maxSize={20}>
              <Sidebar currentFolder={folder} onCompose={handleCompose} />
            </ResizablePanel>
            <ResizableHandle />
            <ResizablePanel defaultSize={35} minSize={30} maxSize={45} className="flex min-h-0 flex-col">
              <div className="border-b border-border/60 p-3">{contextControls}</div>
              {scopedList}
            </ResizablePanel>
            <ResizableHandle />
            <ResizablePanel defaultSize={45}>{reader}</ResizablePanel>
          </ResizablePanelGroup>
        </div>
      )}
      </>}
      <ComposeModal
        open={isComposeOpen}
        onOpenChange={setIsComposeOpen}
        defaultSender={composeDefaults.sender ?? accountId}
        draftId={composeDefaults.draftId}
        defaultTo={composeDefaults.to}
        defaultCc={composeDefaults.cc}
        defaultBcc={composeDefaults.bcc}
        defaultSubject={composeDefaults.subject}
        defaultBody={composeDefaults.body}
        defaultAttachments={composeDefaults.attachments}
        replyToId={composeDefaults.replyToId}
        inReplyTo={composeDefaults.inReplyTo}
        references={composeDefaults.references}
      />
    </div>
  );
}
