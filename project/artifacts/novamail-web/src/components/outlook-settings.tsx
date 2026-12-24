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
  const { t } = useI18n();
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
      title: t("provider.failed"),
      variant: "destructive",
    });
  useEffect(() => {
    const url = new URL(window.location.href);
    const result = url.searchParams.get("outlook");
    if (!result) return;
    toast({
      title:
        result === "connected"
          ? t("provider.connected")
          : t("provider.failed"),
      variant: result === "connected" ? "default" : "destructive",
    });
    url.searchParams.delete("outlook");
    window.history.replaceState({}, "", url.pathname + url.search + url.hash);
    void client.invalidateQueries({ queryKey: ["outlook-status"] });
  }, [t, client, toast]);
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
        title: t("gmail.syncSuccessDescription", { count: data.imported }),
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
    <Card className="novamail-settings-card [&_button]:h-auto [&_button]:whitespace-normal [&_button]:py-2">
      <CardHeader>
        <CardTitle>Microsoft / Outlook</CardTitle>
        <CardDescription>
          {t("provider.syncInfo")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {status.isPending ? (
          <p>{t("common.loading")}</p>
        ) : status.isError ? (
          <Button onClick={() => void status.refetch()}>{t("common.retry")}</Button>
        ) : (
          <>
            {!status.data.configured && (
              <p>
                {t("provider.setup")}
              </p>
            )}
            {status.data.accounts.map((account) => (
              <div key={account.id} className="space-y-2 rounded-lg border p-3">
                <p className="break-all" dir="ltr">
                  {account.email}
                </p>
                <p className="text-sm text-muted-foreground">
                  {account.syncStatus === "connected"
                    ? t("gmail.connected")
                    : t("provider.reconnect")}
                </p>
                {account.syncStatus === "connected" && <>
                  <OutlookBrowser accountId={account.id} />
                  <Button variant="outline" disabled={pending} onClick={() => connect.mutate(true)}>
                    {t("provider.allow")}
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
                      ? t("gmail.syncing")
                      : t("provider.import")}
                  </Button>
                  <Button
                    variant="outline"
                    disabled={pending || account.syncStatus !== "connected"}
                    onClick={() => disconnect.mutate(account.id)}
                  >
                    {t("gmail.disconnect")}
                  </Button>
                </div>
              </div>
            ))}
            <Button disabled={pending || !status.data.configured} onClick={() => connect.mutate(false)}>
              {t("provider.connect")}
            </Button>
          </>
        )}
      </CardContent>
    </Card>
  );
}
