import { OutlookBrowser } from "./outlook-browser";
import { useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  customFetch,
  getListEmailsQueryKey,
  getGetInboxStatsQueryKey,
} from "@workspace/api-client-react";
import { useI18n } from "@/hooks/use-i18n";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";

type Account = { id: string; email: string; syncStatus: string; lastSyncedAt: string | null };
export function OutlookSettings() {
  const { locale } = useI18n();
  const ar = locale.startsWith("ar");
  const { toast } = useToast();
  const client = useQueryClient();
  const status = useQuery({
    queryKey: ["outlook-status"],
    queryFn: () =>
      customFetch<{ configured: boolean; accounts: Account[] }>("/api/outlook/status", {
        responseType: "json",
      }),
  });
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ["outlook-status"] });
    void client.invalidateQueries({ queryKey: ["productivity-accounts"] });
    void client.invalidateQueries({ queryKey: getListEmailsQueryKey() });
    void client.invalidateQueries({ queryKey: getGetInboxStatsQueryKey() });
  };
  const error = () =>
    toast({
      title: ar
        ? "تعذر تنفيذ الطلب. راجع إعدادات Microsoft ثم حاول مجددًا."
        : "Request failed. Check Microsoft settings and try again.",
      variant: "destructive",
    });
  useEffect(() => {
    const url = new URL(window.location.href);
    const result = url.searchParams.get("outlook");
    if (!result) return;
    toast({
      title:
        result === "connected"
          ? ar
            ? "تم ربط حساب Microsoft"
            : "Microsoft account connected"
          : ar
            ? "لم يكتمل الربط. حاول مجددًا وتحقق من الإعدادات."
            : "Connection failed. Try again and check configuration.",
      variant: result === "connected" ? "default" : "destructive",
    });
    url.searchParams.delete("outlook");
    window.history.replaceState({}, "", url.pathname + url.search + url.hash);
    void client.invalidateQueries({ queryKey: ["outlook-status"] });
  }, [ar, client, toast]);
  const connect = useMutation({
    mutationFn: (organizer: boolean) =>
      customFetch<{ url: string }>("/api/outlook/connect", {
        method: "POST",
        body: JSON.stringify({ organizer }),
        responseType: "json",
      }),
    onSuccess: (data) => {
      window.location.assign(data.url);
    },
    onError: error,
  });
  const sync = useMutation({
    mutationFn: (accountId: string) =>
      customFetch<{ imported: number }>("/api/outlook/sync", {
        method: "POST",
        body: JSON.stringify({ accountId }),
        responseType: "json",
      }),
    onSuccess: (data) => {
      refresh();
      toast({
        title: ar
          ? `تم استيراد ${data.imported} رسالة جديدة`
          : `Imported ${data.imported} new messages`,
      });
    },
    onError: error,
  });
  const disconnect = useMutation({
    mutationFn: (accountId: string) =>
      customFetch(`/api/outlook/connection?accountId=${encodeURIComponent(accountId)}`, {
        method: "DELETE",
        responseType: "auto",
      }),
    onSuccess: refresh,
    onError: error,
  });
  const pending = connect.isPending || sync.isPending || disconnect.isPending;
  return (
    <Card className="novamail-settings-card">
      <CardHeader>
        <CardTitle>Microsoft / Outlook</CardTitle>
        <CardDescription>
          {ar
            ? "تُزامَن رسائل Outlook تلقائيًا. افتح الرسالة لتنزيل مرفقاتها بعد الفحص."
            : "Outlook inbox messages sync automatically. Open a message to download its scanned file attachments."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {status.isPending ? (
          <p>{ar ? "جارٍ التحميل…" : "Loading…"}</p>
        ) : status.isError ? (
          <Button onClick={() => void status.refetch()}>{ar ? "إعادة المحاولة" : "Retry"}</Button>
        ) : (
          <>
            {!status.data.configured && (
              <p>
                {ar
                  ? "يلزم إعداد ربط Microsoft في الخادم."
                  : "Microsoft connection must be configured on the server."}
              </p>
            )}
            {status.data.accounts.map((account) => (
              <div key={account.id} className="space-y-2 rounded-lg border p-3">
                <p className="break-all" dir="ltr">
                  {account.email}
                </p>
                <p className="text-sm text-muted-foreground">
                  {account.syncStatus === "connected"
                    ? ar
                      ? "متصل"
                      : "Connected"
                    : ar
                      ? "يحتاج إعادة ربط"
                      : "Reconnect required"}
                </p>
                {account.syncStatus === "connected" && <>
                  <OutlookBrowser accountId={account.id} ar={ar} />
                  <Button variant="outline" disabled={pending} onClick={() => connect.mutate(true)}>
                    {ar ? "السماح بإدارة التقويم وجهات الاتصال" : "Allow calendar and contact editing"}
                  </Button>
                </>}
                <div className="flex flex-wrap gap-2">
                  <Button
                    disabled={
                      pending || !status.data.configured || account.syncStatus !== "connected"
                    }
                    onClick={() => sync.mutate(account.id)}
                  >
                    {sync.isPending && sync.variables === account.id
                      ? ar
                        ? "جارٍ الاستيراد…"
                        : "Importing…"
                      : ar
                        ? "استيراد الوارد"
                        : "Import inbox"}
                  </Button>
                  <Button
                    variant="outline"
                    disabled={pending || account.syncStatus !== "connected"}
                    onClick={() => disconnect.mutate(account.id)}
                  >
                    {ar ? "فصل الحساب" : "Disconnect"}
                  </Button>
                </div>
              </div>
            ))}
            <Button disabled={pending || !status.data.configured} onClick={() => connect.mutate(false)}>
              {ar ? "ربط حساب Microsoft" : "Connect Microsoft account"}
            </Button>
          </>
        )}
      </CardContent>
    </Card>
  );
}
