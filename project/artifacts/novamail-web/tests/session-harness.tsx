import React from "react";
import { createRoot } from "react-dom/client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { customFetch, getListEmailsQueryKey, type User } from "@workspace/api-client-react";
import { AuthProvider, useAuth } from "../src/hooks/use-auth";

function Harness() {
  const auth = useAuth();
  const client = useQueryClient();
  const mail = useQuery({
    queryKey: getListEmailsQueryKey({ folder: "inbox" }),
    queryFn: ({ signal }) => customFetch<{ owner: string }>("/api/emails", { signal }),
    enabled: auth.isAuthenticated,
  });
  return <>
    <button onClick={() => auth.login({ accessToken: "A", refreshToken: "refresh-A" }, { id: "A" } as User)}>Login A</button>
    <button onClick={() => auth.login({ accessToken: "B", refreshToken: "refresh-B" }, { id: "B" } as User)}>Login B</button>
    <button onClick={async () => {
      await auth.logout();
      document.getElementById("logout-status")!.textContent = "cleanup-complete";
    }}>Logout</button>
    <button onClick={() => void client.invalidateQueries({ queryKey: getListEmailsQueryKey() })}>Invalidate</button>
    <button onClick={() => client.removeQueries({ queryKey: getListEmailsQueryKey() })}>Remove</button>
    <button onClick={() => {
      document.getElementById("cache-status")!.textContent = JSON.stringify(
        client.getQueryCache().getAll().map((q) => ({ key: q.queryKey, data: q.state.data })),
      );
    }}>Inspect</button>
    <div data-testid="account">{auth.user?.id ?? "anonymous"}</div>
    <div data-testid="mail">{mail.data?.owner ?? "empty"}</div>
  </>;
}

createRoot(document.getElementById("root")!).render(<AuthProvider><Harness /></AuthProvider>);
