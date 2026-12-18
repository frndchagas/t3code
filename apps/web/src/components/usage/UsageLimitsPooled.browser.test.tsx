import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { collectProviderUsageLimits } from "@t3tools/shared/usageLimits";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { fakeTimers, render } from "../../../test/render";
import {
  __resetClientSettingsPersistenceForTests,
  __setClientSettingsForTests,
} from "../../hooks/useSettings";
import {
  deriveProviderInstanceEntries,
  resolveProviderInstanceInitials,
} from "~/providerInstances";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { serverEnvironment } from "../../state/server";
import { ComposerBannerStack } from "../chat/ComposerBannerStack";
import { usageLimitsBannerItem } from "../chat/ComposerUsageLimits";
import { ThreadDetailsUsage } from "../chat/ThreadDetailsUsage";
import { UsageLimitsPooled } from "./UsageLimitsPooled";

const now = Date.parse("2026-01-01T00:00:00.000Z");

function claude(instanceId: string, usedPercent: number, resetsAt: string): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make("claudeAgent"),
    displayName: "Claude",
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated", email: `${instanceId}@example.com` },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt: "2026-01-01T00:00:00.000Z",
      windows: [
        {
          id: "seven_day",
          kind: "weekly",
          label: "Weekly",
          usedPercent,
          resetsAt,
          windowDurationMins: 7 * 24 * 60,
        },
      ],
    },
  };
}

it.each([
  ["default account resets first", "2026-01-03T00:00:00.000Z", "2026-01-07T00:00:00.000Z"],
  ["second account resets first", "2026-01-07T00:00:00.000Z", "2026-01-03T00:00:00.000Z"],
])("popover badges match the model picker when the %s", async (_, defaultReset, secondReset) => {
  using _settings = withCompactWeeklySettings(false);
  const providers = [
    claude("claudeAgent", 88, defaultReset),
    claude("claudeAgent_2", 0, secondReset),
  ];
  const entries = deriveProviderInstanceEntries(providers);
  const [defaultBadge, secondBadge] = entries.map((entry) =>
    resolveProviderInstanceInitials(entry, entries),
  );
  expect(defaultBadge).not.toBe(secondBadge);

  await using screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <UsageLimitsPooled
        now={now}
        presentations={
          new Map([
            [
              EnvironmentId.make("primary"),
              { entry: { target: { label: "Local" } }, serverConfig: { providers } },
            ],
          ])
        }
      />
    </RegistryContext.Provider>,
  );

  const popoverBadge = async (segment: RegExp, left: string) => {
    await screen.getByRole("button", { name: segment }).first().hover();
    // The outgoing segment's panel stays mounted while the shared popover moves.
    const panel = () => page.getByRole("dialog").query()?.querySelector("[data-current]");
    await expect.poll(() => panel()?.textContent).toContain(left);
    return panel()?.querySelector("[aria-hidden]:not(svg)")?.textContent;
  };
  expect({
    default: await popoverBadge(/12% left/, "12%"),
    second: await popoverBadge(/100% left/, "100%"),
  }).toEqual({ default: defaultBadge, second: secondBadge });
});

const NOW = Date.parse("2026-12-18T21:00:00.000Z");
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const isoAfter = (ms: number) => new Date(NOW + ms).toISOString();

function withCompactWeeklySettings(compactWeekly: boolean): Disposable {
  __resetClientSettingsPersistenceForTests();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    usageLimitsCompactWeekly: compactWeekly,
  });
  return {
    [Symbol.dispose]() {
      __resetClientSettingsPersistenceForTests();
    },
  };
}

function makeProvider(input: {
  readonly instanceId: string;
  readonly driver: string;
  readonly displayName: string;
  readonly email: string;
  readonly plan?: string;
  readonly windows: NonNullable<ServerProvider["usageLimits"]>["windows"];
}): ServerProvider {
  return {
    provider: ProviderDriverKind.make(input.driver),
    driver: ProviderDriverKind.make(input.driver),
    instanceId: ProviderInstanceId.make(input.instanceId),
    displayName: input.displayName,
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: {
      status: "authenticated",
      email: input.email,
      ...(input.plan ? { plan: input.plan } : {}),
    },
    checkedAt: new Date(NOW).toISOString(),
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt: new Date(NOW).toISOString(),
      windows: input.windows,
    },
  } as unknown as ServerProvider;
}

function makePresentations() {
  const providers: ServerProvider[] = [
    makeProvider({
      instanceId: "ag-1",
      driver: "antigravity",
      displayName: "Gemini 1",
      email: "conta1@example.com",
      plan: "AI Ultra",
      windows: [
        {
          id: "gemini-5h",
          kind: "session",
          label: "Session",
          usedPercent: 8,
          resetsAt: isoAfter(3 * HOUR_MS),
          windowDurationMins: 300,
        },
        {
          id: "gemini-weekly",
          kind: "weekly",
          label: "Weekly",
          usedPercent: 22,
          resetsAt: isoAfter(3.5 * DAY_MS),
          windowDurationMins: 10_080,
        },
        {
          id: "3p-weekly",
          kind: "weekly",
          label: "Claude and GPT weekly",
          usedPercent: 7,
          resetsAt: isoAfter(3.5 * DAY_MS),
          windowDurationMins: 10_080,
        },
      ],
    }),
    makeProvider({
      instanceId: "ag-2",
      driver: "antigravity",
      displayName: "Gemini 2",
      email: "conta2@example.com",
      plan: "AI Pro",
      windows: [
        {
          id: "gemini-5h",
          kind: "session",
          label: "Session",
          usedPercent: 35,
          resetsAt: isoAfter(2 * HOUR_MS),
          windowDurationMins: 300,
        },
        {
          id: "gemini-weekly",
          kind: "weekly",
          label: "Weekly",
          usedPercent: 86,
          resetsAt: isoAfter(1.25 * DAY_MS),
          windowDurationMins: 10_080,
        },
      ],
    }),
    makeProvider({
      instanceId: "cursor-1",
      driver: "cursor",
      displayName: "Grok Build",
      email: "cursor@example.com",
      windows: [
        {
          id: "autoPercentUsed",
          kind: "monthly",
          label: "Auto",
          usedPercent: 29,
          resetsAt: isoAfter(14 * DAY_MS),
        },
      ],
    }),
  ];

  return new Map([
    [
      EnvironmentId.make("local"),
      {
        entry: { target: { label: "Mac Studio" } },
        serverConfig: { providers, usageLimitSources: [] },
      },
    ],
  ]);
}

describe("UsageLimitsPooled compact weekly view", () => {
  it("shows only primary weekly rows per account by default and reveals all windows when toggled", async () => {
    using _settings = withCompactWeeklySettings(true);
    await using screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <UsageLimitsPooled presentations={makePresentations()} now={NOW} />
      </RegistryContext.Provider>,
    );

    await expect.element(screen.getByText("Gemini 1")).toBeVisible();
    await expect.element(screen.getByText("Gemini 2")).toBeVisible();
    await expect.element(screen.getByText("78%")).toBeVisible();
    await expect.element(screen.getByText("14%")).toBeVisible();

    // Session, secondary weekly, and monthly-only providers stay hidden in compact weekly mode.
    await expect.element(screen.getByText("Session")).not.toBeInTheDocument();
    await expect.element(screen.getByText("Claude and GPT weekly")).not.toBeInTheDocument();
    await expect.element(screen.getByText("Grok Build")).not.toBeInTheDocument();

    // Clicking an account row opens the weekly details popover with plan and reset info.
    await screen.getByRole("button", { name: /Gemini 1: 78% left/ }).click();
    await expect.element(screen.getByText("Even pace")).toBeVisible();
    await expect.element(screen.getByText("Resets")).toBeVisible();

    await userEvent.keyboard("{Escape}");
    await expect.element(screen.getByText("Even pace")).not.toBeInTheDocument();

    // Toggling to All restores session, secondary weekly, and monthly-only providers.
    await screen.getByRole("button", { name: "Show all", exact: true }).click();
    await expect.element(screen.getByText("Session")).toBeVisible();
    await expect.element(screen.getByText("Claude and GPT weekly")).toBeVisible();
    await expect.element(screen.getByRole("heading", { name: "Grok Build" })).toBeVisible();
  });

  it("renders compact weekly limits in ThreadDetailsUsage and toggles to all windows", async () => {
    using _timers = fakeTimers({ now: NOW });
    using _settings = withCompactWeeklySettings(true);
    const providers = makePresentations().get(EnvironmentId.make("local"))!.serverConfig.providers;
    using _providers = vi
      .spyOn(serverEnvironment, "providersValueAtom")
      .mockReturnValue(Atom.make(providers));
    await using screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <ThreadDetailsUsage
          environmentId={EnvironmentId.make("local")}
          providerInstanceId={ProviderInstanceId.make("ag-1")}
          model="gemini-4-neon"
          sources={[]}
          cwd={null}
        />
      </RegistryContext.Provider>,
    );

    await expect.element(screen.getByRole("link", { name: /Weekly: 78% left/ })).toBeVisible();
    await expect.element(screen.getByText("Session")).not.toBeInTheDocument();
    await expect.element(screen.getByText("Claude and GPT weekly")).not.toBeInTheDocument();

    await screen.getByRole("button", { name: "All", exact: true }).click();
    await expect.element(screen.getByText("Session")).toBeVisible();
    await expect.element(screen.getByText("Claude and GPT weekly")).toBeVisible();
  });

  it("renders compact weekly rows in the /usage-limits composer banner and toggles to all windows", async () => {
    using _settings = withCompactWeeklySettings(true);
    const providers = makePresentations().get(EnvironmentId.make("local"))!.serverConfig.providers;
    const report = collectProviderUsageLimits(
      ProviderInstanceId.make("ag-1"),
      providers,
      [],
      NOW,
      "gemini-4-neon",
    );
    expect(report).not.toBeNull();
    let compactWeekly = true;
    const renderBanner = () => (
      <RegistryContext.Provider value={appAtomRegistry}>
        <ComposerBannerStack
          items={[
            usageLimitsBannerItem(
              "limits-banner",
              report!,
              EnvironmentId.make("local"),
              () => undefined,
              undefined,
              {
                compactWeekly,
                onToggleCompactWeekly: () => {
                  compactWeekly = !compactWeekly;
                },
              },
            ),
          ]}
        />
      </RegistryContext.Provider>
    );

    await using screen = await render(renderBanner());
    await expect.element(screen.getByText("Weekly limits")).toBeVisible();
    await expect.element(screen.getByText("Gemini 1")).toBeVisible();
    await expect.element(screen.getByText("Gemini 2")).toBeVisible();
    await expect.element(screen.getByText("78%")).toBeVisible();
    await expect.element(screen.getByText("Session")).not.toBeInTheDocument();

    await screen.getByRole("button", { name: "All windows", exact: true }).click();
    await screen.rerender(renderBanner());
    await expect.element(screen.getByText("Usage limits")).toBeVisible();
    await expect.element(screen.getByText("Session").first()).toBeVisible();
  });
});
