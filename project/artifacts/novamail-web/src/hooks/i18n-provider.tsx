import React, { useEffect, useMemo, useState } from "react";
import { getIntlLocale, isLocale, isRtlLocale, type Locale } from "@/lib/i18n-config";
import { type I18nContextType, loadLocaleMessages, translateForLocale, readPersistedLocale, syncLocaleToAccount, I18nContext } from "./use-i18n";

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(() => readPersistedLocale() ?? "en");
  const [loadedLocale, setLoadedLocale] = useState<Locale>("en");

  useEffect(() => {
    let active = true;
    void loadLocaleMessages(locale).then(() => {
      if (active) setLoadedLocale(locale);
    }).catch(() => {
      if (active) setLoadedLocale("en");
    });
    return () => {
      active = false;
    };
  }, [locale]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    document.documentElement.dir = isRtlLocale(locale) ? "rtl" : "ltr";
    document.documentElement.lang = getIntlLocale(locale);
  }, [locale]);

  useEffect(() => {
    if (typeof window === "undefined" || readPersistedLocale()) return;
    void fetch("/api/users/me", { credentials: "include" })
      .then((response) => response.ok ? response.json() as Promise<{ locale?: string }> : null)
      .then((profile) => {
        if (profile?.locale && isLocale(profile.locale)) {
          setLocaleState(profile.locale);
          window.localStorage.setItem("novamail-locale", profile.locale);
        }
      })
      .catch(() => undefined);
  }, []);

  const setLocale = (nextLocale: Locale, options?: { syncAccount?: boolean }) => {
    setLocaleState(nextLocale);
    if (typeof window !== "undefined") window.localStorage.setItem("novamail-locale", nextLocale);
    if (options?.syncAccount !== false) syncLocaleToAccount(nextLocale);
  };

  const contextValue = useMemo<I18nContextType>(() => ({
    locale,
    setLocale,
    t: (key, values) => translateForLocale(loadedLocale === locale ? locale : "en", key, values),
  }), [locale, loadedLocale]);

  return <I18nContext.Provider value={contextValue}>{children}</I18nContext.Provider>;
}
