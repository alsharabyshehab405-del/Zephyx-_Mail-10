// Pure helpers used by hooks/use-i18n.tsx (kept free of React / Vite APIs so they can be tested in isolation).

export type NamespaceMessages = { [key: string]: string | NamespaceMessages };
export type FlatMessages = Record<string, string>;

/**
 * Flattens nested message objects into dotted keys, e.g. { tones: { formal: "Formal" } } in namespace "ai"
 * becomes "ai.tones.formal". Locale files such as ai.json use nested objects (`tones`, `languages`) and the UI
 * looks them up with t("ai.tones.formal"); a one-level flatten left those keys unresolved, so every locale fell
 * back to a humanised English label.
 */
export function flattenMessages(prefix: string, value: unknown, out: FlatMessages = {}): FlatMessages {
  if (typeof value === "string") {
    out[prefix] = value;
  } else if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      flattenMessages(`${prefix}.${key}`, child, out);
    }
  }
  return out;
}

export function flattenNamespaces(namespaces: ReadonlyArray<readonly [string, NamespaceMessages]>): FlatMessages {
  const out: FlatMessages = {};
  for (const [namespace, messages] of namespaces) {
    for (const [key, value] of Object.entries(messages)) flattenMessages(`${namespace}.${key}`, value, out);
  }
  return out;
}
