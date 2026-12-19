import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";
import { RefreshCwIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { isElectron } from "../env";
import { isServerServedWebApp } from "../hostedPairing";
import { primaryServerConfigAtom } from "../state/server";
import { resolveServerServedWebUpdate, type ServerServedWebUpdate } from "../versionSkew";
import { Alert, AlertAction, AlertDescription } from "./ui/alert";
import { Button } from "./ui/button";

function reloadCurrentPage(): void {
  window.location.reload();
}

export function WebAppUpdateBannerView({
  update,
  onReload = reloadCurrentPage,
}: {
  readonly update: ServerServedWebUpdate | null;
  readonly onReload?: () => void;
}) {
  const gt = useGT();
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(null);

  if (update === null || dismissedVersion === update.serverVersion) {
    return null;
  }

  return (
    <div
      data-slot="web-app-update-banner"
      className="pointer-events-none fixed inset-x-0 top-[calc(max(var(--workspace-controls-top,0px),env(safe-area-inset-top,0px))+var(--workspace-topbar-height,52px)+0.5rem)] z-40 flex justify-center px-3"
    >
      <div className="pointer-events-auto w-fit max-w-[min(32rem,100%)]">
        <Alert variant="info" surface="glass" size="compact">
          <RefreshCwIcon aria-hidden="true" />
          <AlertDescription>
            <span className="flex flex-wrap items-baseline gap-x-1.5 font-medium text-foreground">
              <span>{gt`Update available`}</span>
              <span className="hidden font-mono text-2xs font-normal text-muted-foreground sm:inline">
                {update.serverVersion}
              </span>
            </span>
          </AlertDescription>
          <AlertAction>
            <Button type="button" variant="default" size="xs" onClick={onReload}>
              {gt`Reload`}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="relative after:absolute after:-inset-2 after:content-[''] sm:after:inset-0"
              aria-label={gt`Dismiss`}
              onClick={() => setDismissedVersion(update.serverVersion)}
            >
              <XIcon />
            </Button>
          </AlertAction>
        </Alert>
      </div>
    </div>
  );
}

export function WebAppUpdateBanner() {
  const serverVersion = useAtomValue(
    primaryServerConfigAtom,
    (config) => config?.environment.serverVersion ?? null,
  );
  const update = resolveServerServedWebUpdate({
    serverVersion,
    isServerServedWeb: !isElectron && isServerServedWebApp(),
  });
  return <WebAppUpdateBannerView update={update} />;
}
