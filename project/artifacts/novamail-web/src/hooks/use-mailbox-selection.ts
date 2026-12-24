import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/hooks/use-auth";
import { listProductivityAccounts } from "@/lib/feature-api";

// The local mailbox and the combined inbox are distinct views on this device.
export function useMailboxSelection(): [string, (value: string) => void] {
  const { user } = useAuth();
  const client = useQueryClient();
  const ownerId = user?.id;
  const storageKey = "zephyx-mailbox:" + user?.id;
  const key = ["mailbox-selection", user?.id];
  const { data: saved } = useQuery<string | null>({
    queryKey: key,
    enabled: false,
    initialData: () => {
      try { return user ? localStorage.getItem(storageKey) : null; }
      catch { return null; }
    },
  });
  const accounts = useQuery({
    queryKey: ["productivity-accounts"],
    queryFn: listProductivityAccounts,
    enabled: Boolean(user),
  });
  const selected = saved ?? accounts.data?.activeAccountId ?? "all";
  const valid = selected === "all" || selected === "local" || !accounts.data ||
    accounts.data.accounts.some(account => account.id === selected);
  const select = useCallback((value: string) => {
    if (!ownerId) return;
    client.setQueryData(["mailbox-selection", ownerId], value);
    try { localStorage.setItem(storageKey, value); } catch { /* In-memory selection remains available. */ }
  }, [client, ownerId, storageKey]);
  return [valid ? selected : "all", select];
}
