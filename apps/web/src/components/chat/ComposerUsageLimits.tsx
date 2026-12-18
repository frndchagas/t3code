import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { UsageLimitsReport } from "@t3tools/contracts/providerUsageLimits";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  paceOf,
  remainingPercent,
  selectPrimaryWeeklyWindow,
  usageLimitDisplayPercent,
} from "@t3tools/shared/usageLimits";
import { formatResetsIn, limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { mSource, msg, T, useGT, useMessages, plural, part } from "gt-react";
import { GaugeIcon } from "lucide-react";

import {
  updateClientSettings,
  useClientSettings,
  usePrimarySettings,
} from "../../hooks/useSettings";
import type { MessageResolver } from "../../i18n/messages";
import { cn } from "../../lib/utils";
import { ensureLocalApi } from "../../localApi";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { providerClients } from "../settings/providerDriverMeta";
import { RedactedSensitiveText } from "../settings/RedactedSensitiveText";
import { barColor, LimitWindows, PaceIcon, ResetCredits, WindowBar } from "../usage/UsageLimits";
import { ComposerBanner } from "./ComposerBanner";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

function accountLabel(account: UsageLimitsReport["accounts"][number]): string {
  if (!account.instanceId) return account.label;
  const driver = providerClients.get(account.driver)?.label ?? String(account.driver);
  const instance =
    account.displayName?.trim() ||
    (String(account.instanceId) !== String(account.driver) ? account.instanceId : "");
  return instance && instance.toLowerCase() !== driver.toLowerCase()
    ? `${driver} · ${instance}`
    : driver;
}

function AccountSummary({ account }: { readonly account: UsageLimitsReport["accounts"][number] }) {
  const gt = useGT();
  const label = accountLabel(account);
  return (
    <>
      {label.includes("@") ? (
        <RedactedSensitiveText
          key={label}
          value={label}
          ariaLabel={gt`Toggle account label visibility`}
          revealTooltip={gt`Click to reveal account`}
          hideTooltip={gt`Click to hide account`}
          className="max-w-full truncate align-bottom font-sans text-xs leading-normal"
        />
      ) : (
        label
      )}
      {account.plan ? ` · ${account.plan}` : null}
    </>
  );
}

function shortAccountLabel(account: UsageLimitsReport["accounts"][number]): string {
  if (!account.instanceId) return account.label;
  const instance =
    account.displayName?.trim() ||
    (String(account.instanceId) !== String(account.driver) ? account.instanceId : "");
  return instance || (providerClients.get(account.driver)?.label ?? String(account.driver));
}

export function usageLimitsBannerItem(
  id: string,
  report: UsageLimitsReport,
  environmentId: EnvironmentId,
  onDismiss: () => void,
  resolve: MessageResolver = mSource,
  options?: {
    readonly compactWeekly?: boolean;
    readonly onToggleCompactWeekly?: () => void;
  },
): ComposerBannerStackItem {
  const compactWeekly = options?.compactWeekly ?? true;
  const [first] = report.accounts;
  const single = report.accounts.length === 1 && first ? first : null;
  const summary = single ? (
    <AccountSummary account={single} />
  ) : (
    resolve(
      msg`${plural(
        { count: report.accounts.length },
        {
          one: part`${{ count: report.accounts.length }} account`,
          other: part`${{ count: report.accounts.length }} accounts`,
        },
      )}`,
    )
  );
  const hasToggleableWindows = report.accounts.some((account) => {
    const weekly = selectPrimaryWeeklyWindow(account.driver, account.limits.windows);
    return account.limits.windows.length > (weekly ? 1 : 0);
  });
  const toggleAction =
    options?.onToggleCompactWeekly && (hasToggleableWindows || !compactWeekly) ? (
      <Button size="xs" variant="ghost" onClick={options.onToggleCompactWeekly}>
        {compactWeekly ? resolve(msg("All windows")) : resolve(msg("Weekly only"))}
      </Button>
    ) : undefined;
  return {
    id,
    variant: "info",
    icon: <GaugeIcon />,
    title: compactWeekly ? resolve(msg("Weekly limits")) : resolve(msg("Usage limits")),
    description: summary,
    ...(toggleAction ? { actions: toggleAction } : {}),
    dismissLabel: resolve(msg("Dismiss usage limits")),
    onDismiss,
    children: (
      <UsageLimitsBannerBody
        report={report}
        environmentId={environmentId}
        compactWeekly={compactWeekly}
      />
    ),
  };
}

export function modelFallbackBannerItem(
  {
    fallbackModelName,
    defaultProviderName,
    defaultModelName,
    resetsAt,
    timestampFormat,
    onUseDefault,
    onDismiss,
  }: {
    readonly fallbackModelName: string;
    readonly defaultProviderName: string;
    readonly defaultModelName: string;
    readonly resetsAt: string | null;
    readonly timestampFormat: TimestampFormat;
    readonly onUseDefault: () => void;
    readonly onDismiss: () => void;
  },
  resolve: MessageResolver = mSource,
): ComposerBannerStackItem {
  return {
    id: "fallback-model",
    variant: "info",
    icon: <GaugeIcon />,
    title: resolve(msg`Using ${{ model: fallbackModelName }}`),
    description: resetsAt
      ? resolve(
          msg`${{ provider: defaultProviderName }} is out of usage · resets ${{
            time: formatUpcomingTimestamp(
              resetsAt,
              timestampFormat,
              Date.now(),
              undefined,
              resolve,
            ),
          }}`,
        )
      : resolve(msg`${{ provider: defaultProviderName }} is out of usage`),
    actions: (
      <Button size="xs" variant="ghost" onClick={onUseDefault}>
        {resolve(msg`Use ${{ model: defaultModelName }}`)}
      </Button>
    ),
    dismissLabel: resolve(msg("Dismiss fallback model notice")),
    onDismiss,
  };
}

function UsageLimitsBannerBody({
  report,
  environmentId,
  compactWeekly,
}: {
  readonly report: UsageLimitsReport;
  readonly environmentId: EnvironmentId;
  readonly compactWeekly: boolean;
}) {
  const messages = useMessages();
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const now = Date.parse(report.createdAt);

  if (compactWeekly) {
    const entries = report.accounts.map((account) => ({
      account,
      notice: limitsNotice(account.limits, messages),
      weekly: selectPrimaryWeeklyWindow(account.driver, account.limits.windows),
    }));
    const visible = entries.filter((entry) => entry.notice !== null || entry.weekly !== undefined);
    return (
      <ComposerBanner.Scroll>
        <ComposerBanner.Body className="flex flex-col gap-1.5 pt-1 pb-1.5 pe-2">
          {visible.length === 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>
                <T>No weekly limit reported for this provider.</T>
              </span>
              <Button
                size="xs"
                variant="outline"
                onClick={() => void updateClientSettings({ usageLimitsCompactWeekly: false })}
              >
                <T>Show all windows</T>
              </Button>
            </div>
          ) : (
            visible.map(({ account, notice, weekly }) => {
              const resetCreditInput =
                account.resetCreditInput ??
                (account.instanceId ? { instanceId: account.instanceId } : undefined);
              const externalUsage = account.limits.externalUsage;
              const color =
                normalizeProviderAccentColor(account.accentColor) ?? barColor(account.driver);
              const remaining = weekly ? remainingPercent(weekly) : null;
              const displayed =
                remaining !== null ? usageLimitDisplayPercent(remaining, showUsed) : null;
              const pace = weekly ? paceOf(weekly, now) : null;
              const refillIn = weekly ? formatResetsIn(weekly, now, messages, "refill") : null;
              const resetsAt = weekly?.resetsAt
                ? formatUpcomingTimestamp(
                    weekly.resetsAt,
                    timestampFormat,
                    now,
                    undefined,
                    messages,
                  )
                : null;
              const toneClass =
                remaining !== null && remaining <= 10
                  ? "text-error-foreground"
                  : remaining !== null && (remaining <= 20 || pace === "ahead")
                    ? "text-warning-foreground"
                    : "text-foreground";
              return (
                <div key={account.id} className="flex min-w-0 flex-col gap-1">
                  {notice ? (
                    <div className="flex min-w-0 items-center justify-between gap-2 text-xs text-muted-foreground">
                      {report.accounts.length > 1 ? (
                        <span className="truncate font-medium text-foreground">
                          {shortAccountLabel(account)}
                        </span>
                      ) : null}
                      <span className="truncate">{notice}</span>
                    </div>
                  ) : weekly && displayed !== null ? (
                    <div className="grid grid-cols-[minmax(4.5rem,7rem)_minmax(3rem,1fr)_auto_auto] items-center gap-x-2.5 text-xs">
                      <span className="truncate font-medium text-foreground">
                        {report.accounts.length > 1 ? shortAccountLabel(account) : weekly.label}
                      </span>
                      <WindowBar color={color} window={weekly} now={now} />
                      <span
                        className={cn(
                          "flex items-center justify-end gap-1 font-semibold tabular-nums",
                          toneClass,
                        )}
                      >
                        <span>{displayed}%</span>
                        {pace ? <PaceIcon pace={pace} /> : null}
                      </span>
                      <span className="flex items-center justify-end gap-1.5 whitespace-nowrap text-muted-foreground tabular-nums">
                        {refillIn ? <span>{refillIn}</span> : null}
                        {resetsAt ? (
                          <span className="hidden text-2xs sm:inline">· {resetsAt}</span>
                        ) : null}
                      </span>
                    </div>
                  ) : null}
                  {externalUsage ? (
                    <Button
                      size="sm"
                      variant="link"
                      className="self-start"
                      onClick={() => void ensureLocalApi().shell.openExternal(externalUsage.url)}
                    >
                      <T>Manage usage</T>
                    </Button>
                  ) : null}
                  {resetCreditInput && account.limits.resetCredits ? (
                    <ResetCredits
                      environmentId={environmentId}
                      input={resetCreditInput}
                      credits={account.limits.resetCredits}
                      now={now}
                    />
                  ) : null}
                </div>
              );
            })
          )}
          {report.notices.map((notice) => (
            <span key={notice} className="text-xs text-muted-foreground">
              {notice}
            </span>
          ))}
        </ComposerBanner.Body>
      </ComposerBanner.Scroll>
    );
  }

  return (
    <ComposerBanner.Scroll>
      <ComposerBanner.Body className="flex flex-col gap-2 pt-1 pb-1.5 pe-2">
        {report.accounts.map((account) => {
          const resetCreditInput =
            account.resetCreditInput ??
            (account.instanceId ? { instanceId: account.instanceId } : undefined);
          const notice = limitsNotice(account.limits, messages);
          const externalUsage = account.limits.externalUsage;
          return (
            <div key={account.id} className="flex min-w-0 flex-col gap-1">
              {report.accounts.length > 1 ? (
                <span className="truncate text-xs text-muted-foreground">
                  <AccountSummary account={account} />
                </span>
              ) : null}
              {notice ? (
                <span className="text-xs text-muted-foreground">{notice}</span>
              ) : (
                <LimitWindows
                  compact
                  driver={account.driver}
                  accentColor={account.accentColor}
                  windows={account.limits.windows}
                  now={now}
                />
              )}
              {externalUsage ? (
                <Button
                  size="sm"
                  variant="link"
                  className="self-start"
                  onClick={() => void ensureLocalApi().shell.openExternal(externalUsage.url)}
                >
                  <T>Manage usage</T>
                </Button>
              ) : null}
              {resetCreditInput && account.limits.resetCredits ? (
                <ResetCredits
                  environmentId={environmentId}
                  input={resetCreditInput}
                  credits={account.limits.resetCredits}
                  now={now}
                />
              ) : null}
            </div>
          );
        })}
        {report.notices.map((notice) => (
          <span key={notice} className="text-xs text-muted-foreground">
            {notice}
          </span>
        ))}
      </ComposerBanner.Body>
    </ComposerBanner.Scroll>
  );
}
