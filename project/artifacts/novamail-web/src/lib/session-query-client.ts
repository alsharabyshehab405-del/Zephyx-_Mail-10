import { QueryClient, hashKey, type QueryKey } from "@tanstack/react-query";

// Append the scope so existing partial invalidation keys keep their meaning.
// Each session owns a client: callbacks retaining an old client cannot affect a new one.
export function createSessionQueryClient(userId: string | null): QueryClient {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  const scope = { sessionUserId: userId };
  const defaultQueryOptions = client.defaultQueryOptions.bind(client);
  const scopedKey = (key: QueryKey): QueryKey => {
    const last = key[key.length - 1];
    if (last && typeof last === "object" && "sessionUserId" in last) {
      return [...key.slice(0, -1), scope];
    }
    return [...key, scope];
  };

  client.defaultQueryOptions = (options) => {
    const queryKey = scopedKey(options.queryKey);
    return {
      ...defaultQueryOptions(options),
      queryHash: hashKey(queryKey),
      queryKey: queryKey as typeof options.queryKey,
    };
  };
  return client;
}

export async function clearSessionQueries(client: QueryClient): Promise<void> {
  await client.cancelQueries();
  client.clear();
  // Late mutation callbacks may hold this client. Never let them repopulate it.
  client.getQueryCache().subscribe((event) => {
    if (event.type === "added") client.getQueryCache().remove(event.query);
  });
}
