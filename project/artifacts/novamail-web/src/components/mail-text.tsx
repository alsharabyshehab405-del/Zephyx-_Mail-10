import { Fragment } from "react";

// Only format plain text. Keep the message and its stored HTML intact.
export function MailText({ text }: { text: string }) {
  const parts = text.split(/(<(?:https?:\/\/|mailto:)[^<>\s]+>|https?:\/\/[^<>\s]+|[\w.*+%-]{1,128}@[\w.-]+)/gi);
  return <div className="zephyx-plain-text" dir="auto">
    {parts.map((part, index) => {
      if (index % 2 === 0) return <Fragment key={index}>{part}</Fragment>;
      const wrapped = part.startsWith("<");
      const value = wrapped ? part.slice(1, -1) : part;
      if (/^mailto:/i.test(value) && index >= 3 && !parts[index - 1]?.trim() &&
          parts[index - 2] === value.slice(7)) return null;
      if (wrapped && /^https?:/i.test(value)) {
        return <bdi dir="ltr" className="zephyx-address-line" key={index}>{value}</bdi>;
      }
      return <bdi key={index} dir="ltr">{part}</bdi>;
    })}
  </div>;
}
