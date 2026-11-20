import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig, ServerSelfUpdateOutcome } from "@t3tools/contracts/server";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { serverEnvironment } from "~/state/server";
import { toastManager } from "../ui/toast";
import type { ServerUpdateOutcome, ServerUpdateTarget } from "../ServerUpdateAction";
import type { UpdateEverythingRun } from "./updateEverything.logic";
import {
  retryFailedUpdateRunServers,
  setUpdateEverythingRun,
  startDesktopUpdateLaunchNotice,
} from "./updateEverythingRun";

function relaunchWhileRestarting(environmentId: EnvironmentId, updateId?: string) {
  const now = 1_800_000_000_000;
  vi.useFakeTimers({ now });
  const store = new Map([
    [
      "t3code:update-everything-result:v1",
      JSON.stringify({
        savedAt: now,
        localVersion: null,
        updatedServers: 0,
        updatedProviders: 0,
        failures: [],
        handedOff: [
          {
            environmentId,
            label: "Slow",
            targetVersion: "9.9.9",
            startedAt: now,
            ...(updateId === undefined ? {} : { updateId }),
          },
        ],
      }),
    ],
  ]);
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      removeItem: (key: string) => store.delete(key),
    },
  });
  return startDesktopUpdateLaunchNotice();
}

describe("startDesktopUpdateLaunchNotice", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("keeps a server that is still restarting from looking idle after the app relaunches", async () => {
    const environmentId = EnvironmentId.make("slow-machine");
    const stop = relaunchWhileRestarting(environmentId);
    try {
      // Lets the registry run its cleanup of unobserved atoms before the UI mounts.
      await vi.advanceTimersByTimeAsync(1_000);
      expect(appAtomRegistry.get(serverEnvironment.updateStateAtom(environmentId))).toMatchObject({
        status: "running",
        stage: "resuming",
        targetVersion: "9.9.9",
      });
    } finally {
      await vi.advanceTimersByTimeAsync(32 * 60 * 1000);
      stop();
    }
  });

  it("clears the restored state when the server never comes back", async () => {
    const environmentId = EnvironmentId.make("lost-machine");
    const stateAtom = serverEnvironment.updateStateAtom(environmentId);
    const stop = relaunchWhileRestarting(environmentId);
    // Observed like the UI does, so the registry cannot reset it by dropping the atom.
    const release = appAtomRegistry.mount(stateAtom);
    try {
      await vi.advanceTimersByTimeAsync(32 * 60 * 1000);
      expect(appAtomRegistry.get(stateAtom)).toEqual({ status: "idle" });
    } finally {
      release();
      stop();
    }
  });

  it("reports this update's rollback instead of restarting until the timeout", async () => {
    const environmentId = EnvironmentId.make("rolled-back-machine");
    const stateAtom = serverEnvironment.updateStateAtom(environmentId);
    const outcomeAtom = Atom.make<AsyncResult.AsyncResult<ServerSelfUpdateOutcome>>(
      AsyncResult.initial(),
    );
    using _outcome = vi.spyOn(serverEnvironment, "updateOutcome").mockReturnValue(outcomeAtom);
    using addToast = vi.spyOn(toastManager, "add");
    const stop = relaunchWhileRestarting(environmentId, "update-2");
    const release = appAtomRegistry.mount(stateAtom);
    const outcome = (id: string, reason: string) =>
      AsyncResult.success<ServerSelfUpdateOutcome>({
        id,
        fromVersion: "9.9.8",
        targetVersion: "9.9.9",
        status: "rolled-back",
        reason,
      });
    try {
      expect(appAtomRegistry.get(stateAtom)).toMatchObject({
        status: "running",
        updateId: "update-2",
      });
      appAtomRegistry.set(outcomeAtom, outcome("update-1", "an earlier attempt"));
      expect(appAtomRegistry.get(stateAtom)).toMatchObject({ status: "running" });

      appAtomRegistry.set(outcomeAtom, outcome("update-2", "candidate-exited:1"));
      expect(appAtomRegistry.get(stateAtom)).toEqual({ status: "idle" });
      expect(addToast).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "error",
          description: expect.objectContaining({
            props: expect.objectContaining({ children: "Slow: candidate-exited:1" }),
          }),
        }),
      );
    } finally {
      release();
      stop();
    }
  });
});

function failedServerMachine(
  environmentId: EnvironmentId,
  targetVersion: string,
  overrides: {
    readonly failure?: string;
    readonly providerFailure?: string | null;
    readonly channel?: "latest" | "nightly";
  } = {},
) {
  return {
    environmentId,
    label: environmentId,
    updatesProviders: overrides.providerFailure !== undefined && overrides.providerFailure !== null,
    server: {
      environmentId,
      serverLabel: environmentId,
      selfUpdate: "desktop-managed" as const,
      targetVersion,
      ...(overrides.channel === undefined ? {} : { channel: overrides.channel }),
    },
    handedOffVersion: null,
    startedAt: 0,
    result: "failed" as const,
    failure: overrides.failure ?? "Server update failed: already up to date.",
    providerFailure: overrides.providerFailure ?? null,
  };
}

function readCurrentUpdateRun(): UpdateEverythingRun | null {
  let run: UpdateEverythingRun | null = null;
  setUpdateEverythingRun((current) => {
    run = current;
    return current;
  });
  return run;
}

describe("updateEverythingRunAtom stale server failure reconciliation", () => {
  afterEach(() => {
    setUpdateEverythingRun(() => null);
  });

  it("clears failed servers as they reach or exceed the target version and closes the run without resurrecting on disconnect", () => {
    const firstId = EnvironmentId.make("remote-a");
    const secondId = EnvironmentId.make("remote-b");
    const configAtoms = new Map([
      [
        firstId,
        Atom.make<ServerConfig | null>({
          environment: { serverVersion: "0.1.9-nightly.20261110.4465" },
        } as unknown as ServerConfig),
      ],
      [
        secondId,
        Atom.make<ServerConfig | null>({
          environment: { serverVersion: "0.1.9-nightly.20261110.4465" },
        } as unknown as ServerConfig),
      ],
    ]);
    using _config = vi
      .spyOn(serverEnvironment, "configValueAtom")
      .mockImplementation(
        (environmentId) => configAtoms.get(environmentId!) ?? Atom.make<ServerConfig | null>(null),
      );
    const targetVersion = "0.1.11-nightly.20261120.4979";

    setUpdateEverythingRun(() => ({
      localVersion: null,
      phase: "updating",
      restartAt: null,
      machines: [
        failedServerMachine(firstId, targetVersion),
        failedServerMachine(secondId, targetVersion),
      ],
    }));

    expect(readCurrentUpdateRun()?.machines.map((machine) => machine.result)).toEqual([
      "failed",
      "failed",
    ]);

    appAtomRegistry.set(configAtoms.get(firstId)!, {
      environment: { serverVersion: "0.1.12-nightly.20261120.4994" },
    } as unknown as ServerConfig);

    expect(
      readCurrentUpdateRun()?.machines.map(({ environmentId, result, failure, server }) => ({
        environmentId,
        result,
        failure,
        retryable: server !== null,
      })),
    ).toEqual([
      { environmentId: firstId, result: "done", failure: null, retryable: false },
      {
        environmentId: secondId,
        result: "failed",
        failure: "Server update failed: already up to date.",
        retryable: true,
      },
    ]);

    appAtomRegistry.set(configAtoms.get(secondId)!, {
      environment: { serverVersion: targetVersion },
    } as unknown as ServerConfig);

    expect(readCurrentUpdateRun()).toBeNull();

    // Disconnecting after reconciliation must not resurrect the settled failure.
    appAtomRegistry.set(configAtoms.get(secondId)!, null);
    expect(readCurrentUpdateRun()).toBeNull();
  });

  it("clears only the server failure when a machine also has a providerFailure", () => {
    const id = EnvironmentId.make("mixed-failure");
    const configAtom = Atom.make<ServerConfig | null>({
      environment: { serverVersion: "0.1.10" },
    } as unknown as ServerConfig);
    using _config = vi.spyOn(serverEnvironment, "configValueAtom").mockReturnValue(configAtom);

    setUpdateEverythingRun(() => ({
      localVersion: null,
      phase: "updating",
      restartAt: null,
      machines: [
        failedServerMachine(id, "0.1.11", {
          failure: "Server update failed.",
          providerFailure: "Codex update failed",
        }),
      ],
    }));

    appAtomRegistry.set(configAtom, {
      environment: { serverVersion: "0.1.12" },
    } as unknown as ServerConfig);

    expect(readCurrentUpdateRun()?.machines).toMatchObject([
      {
        environmentId: id,
        result: "failed",
        failure: "Codex update failed",
        providerFailure: "Codex update failed",
        server: null,
      },
    ]);
  });

  it("waits for the target release track before clearing a failed track switch", () => {
    const id = EnvironmentId.make("track-switch-host");
    const configAtom = Atom.make<ServerConfig | null>({
      environment: { serverVersion: "0.1.11-nightly.20261120.4979" },
    } as unknown as ServerConfig);
    using _config = vi.spyOn(serverEnvironment, "configValueAtom").mockReturnValue(configAtom);

    setUpdateEverythingRun(() => ({
      trackSwitch: true,
      localVersion: null,
      phase: "updating",
      restartAt: null,
      machines: [failedServerMachine(id, "0.1.11", { channel: "latest" })],
    }));

    // Still on nightly even though the core semver is newer.
    appAtomRegistry.set(configAtom, {
      environment: { serverVersion: "0.1.12-nightly.20261120.4994" },
    } as unknown as ServerConfig);
    expect(readCurrentUpdateRun()?.machines[0]?.result).toBe("failed");

    appAtomRegistry.set(configAtom, {
      environment: { serverVersion: "0.1.11" },
    } as unknown as ServerConfig);
    expect(readCurrentUpdateRun()).toBeNull();
  });
});

describe("retryFailedUpdateRunServers", () => {
  it("settles a failed server that already restarted on the target and retries only the others", () => {
    const targetVersion = "9.9.9";
    const serverVersions = new Map([
      [EnvironmentId.make("already-updated"), targetVersion],
      [EnvironmentId.make("behind"), "9.9.8"],
    ]);
    using _config = vi
      .spyOn(serverEnvironment, "configValueAtom")
      .mockImplementation((environmentId) =>
        Atom.make({
          environment: { serverVersion: serverVersions.get(environmentId!) },
        } as unknown as ServerConfig),
      );
    const rejection = "Remote updates must select a newer server version.";
    const failedMachine = (environmentId: EnvironmentId) => ({
      environmentId,
      label: environmentId,
      updatesProviders: false,
      server: {
        environmentId,
        serverLabel: environmentId,
        selfUpdate: "boot-service" as const,
        targetVersion,
      },
      handedOffVersion: null,
      startedAt: 0,
      result: "failed" as const,
      failure: rejection,
      providerFailure: null,
    });
    setUpdateEverythingRun(() => ({
      localVersion: null,
      phase: "updating",
      restartAt: null,
      machines: [...serverVersions.keys()].map(failedMachine),
    }));
    const update = vi.fn(
      (_target: ServerUpdateTarget) => new Promise<ServerUpdateOutcome>(() => {}),
    );

    retryFailedUpdateRunServers(update);

    let run: UpdateEverythingRun | null = null;
    setUpdateEverythingRun((current) => {
      run = current;
      return null;
    });
    expect(update.mock.calls.map(([target]) => target.environmentId)).toEqual(["behind"]);
    expect(
      (run as UpdateEverythingRun | null)?.machines.map(({ environmentId, result, server }) => ({
        environmentId,
        result,
        retryable: server !== null,
      })),
    ).toEqual([
      { environmentId: "already-updated", result: "done", retryable: false },
      { environmentId: "behind", result: null, retryable: true },
    ]);
  });
});
