import { useEffect, useState } from "react";
import type { ProviderId } from "@caztor/core";
import { PROVIDER_META } from "./providers.ts";
import "./ProviderLogo.css";

interface ProviderLogoProps {
  provider: ProviderId;
  size?: "small" | "large";
}

/** The provider's official logo. Its name appears as text only when there is no logo or it fails to load. */
export function ProviderLogo({ provider, size = "small" }: ProviderLogoProps) {
  const [failed, setFailed] = useState(false);
  const meta = PROVIDER_META[provider];
  useEffect(() => setFailed(false), [provider]);

  if (meta.logo === null || failed) {
    return <span className={`provider-logo provider-logo--text provider-logo--${size}`}>{meta.name}</span>;
  }
  return (
    <picture className={`provider-logo provider-logo--${size}`}>
      {meta.logo.dark === undefined ? null : <source media="(prefers-color-scheme: dark)" srcSet={meta.logo.dark} />}
      <img src={meta.logo.light} alt={meta.name} draggable={false} onError={() => setFailed(true)} />
    </picture>
  );
}
