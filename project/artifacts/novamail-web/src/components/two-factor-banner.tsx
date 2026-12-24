import { useState } from "react";
import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { ShieldCheck, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getTwoFactorStatus } from "@/lib/auth-api";
import { useI18n } from "@/hooks/use-i18n";
import { useIsMobile } from "@/hooks/use-mobile";

type BannerProps = {
  email?: string;
  onEnable: () => void;
  collapsible?: boolean;
};

export function TwoFactorBanner(props: BannerProps) {
  return <TwoFactorBannerContent key={JSON.stringify([props.email, !!props.collapsible])} {...props} />;
}

function TwoFactorBannerContent({ email, onEnable, collapsible = false }: BannerProps) {
  const { t } = useI18n();
  const isMobile = useIsMobile();

  const storageKey = `zephyx-2fa-banner-until:${email || "account"}`;
  const collapseStorageKey = `zephyx-2fa-banner-collapsed:${email || "account"}`;

  const [collapseChoice, setCollapsed] = useState<boolean | null>(() => {
    if (!collapsible || typeof window === "undefined") return null;
    try {
      const stored = window.localStorage.getItem(collapseStorageKey);
      return stored === null ? null : stored === "true";
    } catch {
      return null;
    }
  });
  if (collapsible && isMobile && collapseChoice === null) setCollapsed(true);
  const collapsed = collapsible && (collapseChoice ?? isMobile);

  const [hidden, setHidden] = useState(() => {
    try {
      return Number(localStorage.getItem(storageKey) || "0") > Date.now();
    } catch {
      return false;
    }
  });

  useEffect(() => {
    if (!collapsible || collapseChoice === null) return;
    try {
      window.localStorage.setItem(collapseStorageKey, String(collapseChoice));
    } catch {
      // Persistence is best effort; the current choice remains available.
    }
  }, [collapseStorageKey, collapsible, collapseChoice]);

  const status = useQuery({
    queryKey: ["two-factor-status"],
    queryFn: getTwoFactorStatus,
    retry: false,
  });

  if (hidden || status.isLoading || status.isError || status.data?.enabled) {
    return null;
  }

  const title = t("security.bannerTitle");
  const description = t("security.bannerDescription");
  const enableText = t("security.enableNow");
  const laterText = t("security.later");

  const handleToggle = (event: React.SyntheticEvent<HTMLDetailsElement>) => {
    const nextCollapsed = !event.currentTarget.open;
    if (collapsible && nextCollapsed !== collapsed) setCollapsed(nextCollapsed);
  };

  const remindLater = () => {
    try {
      localStorage.setItem(storageKey, String(Date.now() + 7 * 24 * 60 * 60 * 1000));
    } catch {
      // Reminder persistence is best effort; still dismiss for this session.
    }
    setHidden(true);
  };

  const content = (
    <div className="mx-3 mt-3 flex items-start gap-3 rounded-2xl border border-primary/20 bg-primary/5 p-4 sm:mx-4">
      <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/15">
        <ShieldCheck className="h-5 w-5 text-primary" />
      </div>

      <div className="min-w-0 flex-1">
        {!collapsible ? <div className="font-semibold">{title}</div> : null}
        <p className="mt-1 text-sm leading-5 text-muted-foreground">{description}</p>

        <div className="mt-3 flex flex-wrap gap-2">
          <Button size="sm" onClick={onEnable}>
            {enableText}
          </Button>

          <Button size="sm" variant="ghost" onClick={remindLater}>
            {laterText}
          </Button>
        </div>
      </div>

      <button
        type="button"
        aria-label={t("security.dismiss")}
        onClick={remindLater}
        className="rounded-lg p-1 text-muted-foreground hover:bg-muted"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );

  return collapsible ? (
    <details
      className="novamail-inbox-verification-collapsible"
      open={!collapsed}
      onToggle={handleToggle}
      data-collapsed={collapsed ? "true" : "false"}
    >
      <summary className="mx-3 mt-3 cursor-pointer rounded-xl border border-primary/20 bg-primary/5 px-4 py-2 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:mx-4">
        {title}
      </summary>
      {content}
    </details>
  ) : (
    content
  );
}
