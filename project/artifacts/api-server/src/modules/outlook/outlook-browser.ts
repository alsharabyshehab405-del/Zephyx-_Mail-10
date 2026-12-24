import { graphRequest, oauthError } from "./outlook.oauth.js";

type GraphItem = {
  id: string; subject?: string; displayName?: string; bodyPreview?: string;
  from?: { emailAddress?: { name?: string; address?: string } }; isRead?: boolean; flag?: { flagStatus?: string };
  isOrganizer?: boolean; isCancelled?: boolean;
  webLink?: string; receivedDateTime?: string; emailAddresses?: { address: string }[];
  start?: { dateTime: string }; parentFolderId?: string; childFolderCount?: number;
};
export async function browseMailbox(token: string, view: string, folder: string, search: string, cursor: string) {
  const query = new URLSearchParams({ "$top": "25" });
  if (cursor) {
    const [kind, ...parts] = cursor.split(":");
    if (kind !== "$skip" && kind !== "$skiptoken") throw oauthError("Invalid continuation", 400);
    query.set(kind, parts.join(":"));
  }
  let path: string;
  switch (view) {
    case "folders":
      path = folder ? "me/mailFolders/" + encodeURIComponent(folder) + "/childFolders" : "me/mailFolders";
      query.set("$select", "id,displayName,childFolderCount");
      break;
    case "contacts":
      path = "me/contacts";
      query.set("$select", "id,displayName,emailAddresses");
      break;
    case "calendar": {
      path = "me/calendarView";
      const now = new Date();
      now.setUTCHours(0, 0, 0, 0);
      query.set("startDateTime", now.toISOString());
      query.set("endDateTime", new Date(now.getTime() + 30 * 86400000).toISOString());
      query.set("$select", "id,subject,start,webLink,isOrganizer,isCancelled");
      query.set("$orderby", "start/dateTime");
      break;
    }
    case "drafts":
    case "focused":
    case "other":
    case "messages":
      path = "me/mailFolders/" + encodeURIComponent(view === "drafts" ? "drafts" : folder || "inbox") + "/messages";
      query.set("$select", "id,subject,bodyPreview,receivedDateTime,from,isRead,flag");
      if (view === "focused" || view === "other") query.set("$filter", "inferenceClassification eq '" + view + "'");
      else query.set("$orderby", view === "drafts" ? "lastModifiedDateTime desc" : "receivedDateTime desc");
      break;
    case "search":
      if (!search.trim() || search.length > 200) throw oauthError("Enter a search term (1–200 characters)", 400);
      path = "me/messages";
      query.set("$search", JSON.stringify(search.trim()));
      query.set("$select", "id,subject,bodyPreview,receivedDateTime,from,isRead,flag");
      break;
    default: throw oauthError("Unknown mailbox view", 400);
  }
  const page = await graphRequest<{ value: GraphItem[]; "@odata.nextLink"?: string }>(path + "?" + query, token);
  const next = page["@odata.nextLink"];
  const continuation = next ? new URL(next).searchParams : null;
  const kind = continuation?.has("$skiptoken") ? "$skiptoken" : "$skip";
  const value = continuation?.get(kind);
  const nextCursor = value ? kind + ":" + value : null;
  return { items: page.value.map(item => ({
    id: item.id, title: item.displayName ?? item.subject ?? "",
    sender: item.from?.emailAddress?.name || item.from?.emailAddress?.address,
    address: item.from?.emailAddress?.address,
    unread: item.isRead === false, starred: item.flag?.flagStatus === "flagged",
    detail: item.emailAddresses?.map(entry => entry.address).join(", ") ?? item.bodyPreview ?? "",
    canRespond: view === "calendar" && item.isOrganizer === false && !item.isCancelled,
    date: item.start?.dateTime ?? item.receivedDateTime,
    children: item.childFolderCount ?? 0,
    url: item.webLink && /^https:\/\//i.test(item.webLink) ? item.webLink : undefined,
  })), nextCursor };
}
