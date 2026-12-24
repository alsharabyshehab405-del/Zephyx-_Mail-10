import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/hooks/use-auth";
import { useI18n } from "@/hooks/use-i18n";
import { listProductivityAccounts } from "@/lib/feature-api";

function ruleKey(user: string, ...parts: string[]) {
  return "/_mail_alert_rules/" + [user, ...parts].map(encodeURIComponent).join("/");
}

function useDeviceRule(key: string, fallback: string) {
  const [state, setState] = useState({ key: "", value: fallback, error: false });
  const [pending, setPending] = useState(false);
  useEffect(() => {
    let active = true;
    (async () => {
      const cache = await caches.open("mail-alert-options-v1");
      const value = await (await cache.match(key))?.text();
      if (active) setState({ key, value: value ?? fallback, error: false });
    })().catch(() => { if (active) setState({ key, value: fallback, error: true }); });
    return () => { active = false; };
  }, [key, fallback]);
  async function save(value: string) {
    setPending(true);
    try {
      const cache = await caches.open("mail-alert-options-v1");
      await cache.put(key, new Response(value));
      setState({ key, value, error: false });
    } catch { setState(old => ({ ...old, error: true })); }
    finally { setPending(false); }
  }
  return { value: state.key === key ? state.value : fallback, save, disabled: pending || state.key !== key, error: state.error };
}

export function MuteConversation({ account, thread }: { account: string; thread: string }) {
  const { user } = useAuth();
  const { t } = useI18n();
  const rule = useDeviceRule(ruleKey(user?.id ?? "", "thread", account, thread), "off");
  return <label><input type="checkbox" disabled={rule.disabled} checked={rule.value === "on"}
    onChange={e => void rule.save(e.target.checked ? "on" : "off")} /> {t("pushSettings.muteThread")}
    {rule.error && <span role="alert"> {t("pushSettings.saveError")}</span>}</label>;
}

function MailboxRule({ id, address, owner }: { id: string; address: string; owner: string }) {
  const { t } = useI18n();
  const rule = useDeviceRule(ruleKey(owner, "account", id), "all");
  return <label className="flex flex-wrap items-center justify-between gap-2">
    {address}<select className="bg-background" value={rule.value} disabled={rule.disabled}
      onChange={e => void rule.save(e.target.value)}>
      {["all", "important", "off"].map(mode => <option key={mode} value={mode}>{t("pushSettings." + mode)}</option>)}
    </select>{rule.error && <span role="alert">{t("pushSettings.saveError")}</span>}</label>;
}

export function MailAlertOptions() {
  const { user } = useAuth();
  const { t } = useI18n();
  const accounts = useQuery({ queryKey: ["alert-mailboxes", user?.id], queryFn: listProductivityAccounts, enabled: !!user });
  const rule = useDeviceRule(ruleKey(user?.id ?? "", "quiet"), "");
  const [start, setStart] = useState("22:00");
  const [end, setEnd] = useState("07:00");
  const owner = user?.id ?? "";
  const [source, setSource] = useState({ owner, value: rule.value });
  if (source.owner !== owner || source.value !== rule.value) {
    setSource({ owner, value: rule.value });
    if (rule.value) {
      const [from, to] = rule.value.split("/");
      setStart(from);
      setEnd(to);
    } else if (source.owner !== owner) {
      setStart("22:00");
      setEnd("07:00");
    }
  }
  return <section className="space-y-4 rounded-xl border p-4">
    <h2 className="font-semibold">{t("pushSettings.deviceRules")}</h2>
    {accounts.data?.accounts.map(account => <MailboxRule key={account.id} owner={user!.id} id={account.id} address={account.emailAddress} />)}
    {accounts.isError && <button onClick={() => void accounts.refetch()}>{t("pushSettings.retry")}</button>}
    <fieldset className="space-y-2"><legend>{t("pushSettings.quiet")}</legend>
      <label>{t("pushSettings.from")} <input type="time" value={start} onChange={e => setStart(e.target.value)} /></label>
      <label>{t("pushSettings.until")} <input type="time" value={end} onChange={e => setEnd(e.target.value)} /></label>
      <div className="flex gap-4"><button disabled={rule.disabled || !start || !end || start === end}
        onClick={() => void rule.save(start + "/" + end)}>{t("pushSettings.saveQuiet")}</button>
      <button disabled={rule.disabled || !rule.value} onClick={() => void rule.save("")}>{t("pushSettings.off")}</button></div>
      <p role="status">{rule.error ? t("pushSettings.saveError") : rule.value || t("pushSettings.off")}</p>
    </fieldset></section>;
}
