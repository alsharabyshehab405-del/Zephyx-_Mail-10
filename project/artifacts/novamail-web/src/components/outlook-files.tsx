import { customFetch } from "@workspace/api-client-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";

type OutlookFile = { id: string; name: string; size: number };

export function OutlookFiles({ emailId, ar }: { emailId: string; ar: boolean }) {
  const path = "/api/outlook/messages/" + encodeURIComponent(emailId) + "/files";
  const files = useQuery({
    queryKey: ["outlook-files", emailId],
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
    <section className="mt-6 space-y-2" aria-label={ar ? "مرفقات Outlook" : "Outlook attachments"}>
      {files.isLoading && <p>{ar ? "جارٍ تحميل قائمة المرفقات…" : "Loading attachment list…"}</p>}
      {files.isError && <Button onClick={() => void files.refetch()}>{ar ? "إعادة تحميل المرفقات" : "Retry loading attachments"}</Button>}
      {files.data?.length === 0 && <p>{ar ? "لا توجد مرفقات ملفية." : "No file attachments."}</p>}
      {files.data?.map(file => <div key={file.id}>
        <Button variant="outline" disabled={download.isPending} onClick={() => download.mutate(file)}>
          {ar ? "تنزيل" : "Download"} {file.name} ({Math.ceil(file.size / 1024)} KB)
        </Button>
      </div>)}
      {download.isPending && <p role="status">{ar ? "جارٍ فحص الملف وتنزيله…" : "Scanning and downloading…"}</p>}
      {download.isError && <p role="alert">{download.error.message}</p>}
    </section>
  );
}
