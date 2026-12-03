import { customFetch } from "@workspace/api-client-react";

export type GmailStatus = {
  accounts?: Array<{
    id: string;
    emailAddress: string;
    scopes: string | null;
    syncStatus: string;
    lastSyncedAt: string | null;
  }>;
  configured: boolean;
  connected: boolean;
  migrationRequired: boolean;
  email: string | null;
  lastSyncedAt: string | null;
};

export type GmailConnectResponse = {
  url: string;
};

export type GmailSyncResponse = {
  imported: number;
  checked: number;
  fullSync: boolean;
  email: string;
  lastSyncedAt: string;
};

export function getGmailStatus(): Promise<GmailStatus> {
  return customFetch<GmailStatus>("/api/gmail/status", {
    method: "GET",
    responseType: "json",
  });
}

export function createGmailConnectUrl(): Promise<GmailConnectResponse> {
  return customFetch<GmailConnectResponse>("/api/gmail/connect", {
    method: "POST",
    responseType: "json",
    body: JSON.stringify({}),
  });
}

export function syncGmail(accountId: string): Promise<GmailSyncResponse> {
  return customFetch<GmailSyncResponse>("/api/gmail/sync", {
    method: "POST",
    responseType: "json",
    body: JSON.stringify({ accountId }),
  });
}

export function disconnectGmail(accountId: string): Promise<null> {
  return customFetch<null>(`/api/gmail/connection?accountId=${encodeURIComponent(accountId)}`, {
    method: "DELETE",
    responseType: "auto",
  });
}
