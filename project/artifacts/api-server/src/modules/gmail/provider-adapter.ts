export type MailProvider = "gmail" | "outlook";

export type ProviderAccount = {
  provider: MailProvider;
  externalAccountId: string;
  emailAddress: string;
  displayName: string | null;
  syncStatus: "connected" | "revoked" | "not_configured";
};

export interface MailProviderAdapter {
  readonly provider: MailProvider;
  getAuthorizationUrl(userId: string): Promise<string>;
  sync(accountId: string): Promise<{ imported: number }>;
  disconnect(accountId: string): Promise<void>;
}

// Outlook is implemented by modules/outlook; its controller requires user-scoped authorization.
