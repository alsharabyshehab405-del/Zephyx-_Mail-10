import { useI18n } from "@/hooks/use-i18n";
import { getIntlLocale } from "@/lib/i18n-config";
import { customFetch } from "@workspace/api-client-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";

type OutlookFile = { id: string; name: string; size: number };

export function OutlookFiles({ emailId, accountId }: { emailId: string; accountId?: string }) {
  const { locale, t } = useI18n();
  const size = new Intl.NumberFormat(getIntlLocale(locale), { style: "unit", unit: "kilobyte" });
  const prefix = accountId ? "/api/outlook/accounts/" + encodeURIComponent(accountId) + "/reader/" : "/api/outlook/messages/";
  const path = prefix + encodeURIComponent(emailId) + "/files";
  const files = useQuery({
    queryKey: ["outlook-files", path],
    queryFn: () => customFetch<OutlookFile[]>(path, { responseType: "json" }),
  });
  const download = useMutation({
    mutationFn: async (file: OutlookFile) => {
      const blob = await customFetch<Blob>(path + "/" + encodeURIComponent(file.id), { responseType: "blob" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = file.name;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    },
  });
  return (
    <section className="mt-6 space-y-2" aria-label={t("email.attachments")}>
      {files.isLoading && <p>{t("common.loading")}</p>}
      {files.isError && <Button onClick={() => void files.refetch()}>{t("common.retry")}</Button>}
      {files.data?.length === 0 && <p>{t("provider.noFiles")}</p>}
      {files.data?.map(file => <div key={file.id}>
        <Button className="h-auto max-w-full whitespace-normal [overflow-wrap:anywhere]" variant="outline" disabled={download.isPending} onClick={() => download.mutate(file)}>
          {t("email.downloadAttachment")} <bdi>{file.name}</bdi> ({size.format(Math.ceil(file.size / 1024))})
        </Button>
      </div>)}
      {download.isPending && <p role="status">{t("provider.scanning")}</p>}
      {download.isError && <p role="alert">{t("email.attachmentDownloadFailed")} <bdi>{download.error.message}</bdi></p>}
    </section>
  );
}
