import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthTokenExchangeGrantType,
  AuthEnvironmentBootstrapTokenType,
  AuthAccessTokenType,
} from "@t3tools/contracts/auth";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import * as Etag from "effect/http/Etag";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpRouter from "effect/http/HttpRouter";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import { makeDpopKey } from "./dpop.testkit.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";
import * as AuthHttp from "./http.ts";
import * as SessionStore from "./SessionStore.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";

class RenewalRequestError extends Schema.TaggedError<RenewalRequestError>()("RenewalRequestError", {
  cause: Schema.Defect(),
}) {}

const DEV_TOKEN = "reusable-dev-auth-token-that-is-long-enough";
class AuthTestApi extends HttpApi.make("environment").add(EnvironmentHttpApi.groups.auth) {}

const layerConfig = Layer.effect(
  ServerConfig.ServerConfig,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    return {
      ...config,
      mode: "web",
      devUrl: new URL("http://127.0.0.1:5173"),
      devAuthToken: Redacted.make(DEV_TOKEN),
    } satisfies ServerConfig.ServerConfig["Service"];
  }),
).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-auth-http-test-" })));

const layerEnvironmentAuth = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(layerConfig),
);
const layerRoutes = HttpApiBuilder.layer(AuthTestApi).pipe(
  Layer.provide(AuthHttp.layer),
  Layer.provide(AuthHttp.layerAuthenticatedAuth),
  Layer.provideMerge(layerEnvironmentAuth),
  Layer.provide(layerConfig),
  Layer.provideMerge(
    HttpPlatform.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      Layer.provideMerge(Etag.layerWeak),
    ),
  ),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const postJson = (path: string, body: unknown, headers?: Readonly<Record<string, string>>) =>
  new Request(`http://127.0.0.1${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: encodeJson(body),
  });

it.effect("sets the selected browser session cookies through the HTTP route", () =>
  Effect.gen(function* () {
    const random = yield* SecureRandom.SecureRandom;
    const secretStore = yield* ServerSecretStore.ServerSecretStore;
    const requestContext = Context.make(SecureRandom.SecureRandom, random).pipe(
      Context.add(ServerSecretStore.ServerSecretStore, secretStore),
    );
    return yield* Effect.acquireUseRelease(
      Effect.sync(
        () =>
          [
            HttpRouter.toWebHandler(layerRoutes, { disableLogger: true }),
            HttpRouter.toWebHandler(layerRoutes, { disableLogger: true }),
          ] as const,
      ),
      ([environmentA, environmentB]) =>
        Effect.promise(async () => {
          const devResponse = await environmentA.handler(
            postJson("/api/auth/browser-session", { credential: DEV_TOKEN }),
            requestContext,
          );
          expect(devResponse.status).toBe(200);
          const retiredScopeResponse = await environmentA.handler(
            new Request("http://127.0.0.1/oauth/token", {
              method: "POST",
              body: new URLSearchParams({
                grant_type: AuthTokenExchangeGrantType,
                subject_token: DEV_TOKEN,
                subject_token_type: AuthEnvironmentBootstrapTokenType,
                requested_token_type: AuthAccessTokenType,
                scope: "review:write",
              }),
            }),
            requestContext,
          );
          expect(retiredScopeResponse.status).toBe(400);
          expect(await retiredScopeResponse.json()).toMatchObject({ reason: "invalid_scope" });

          const devCookies = devResponse.headers.getSetCookie();
          const devCookie = devCookies.find((cookie) => cookie.startsWith("t3_dev_session_"));
          expect(devCookie).toContain("HttpOnly");
          expect(devCookie).toContain(`=${DEV_TOKEN};`);
          expect(devCookies).toContainEqual(
            expect.stringMatching(/^t3_session_[^=]*=;.*Max-Age=0/),
          );
          expect(devCookies.filter((cookie) => /;\s*Secure/i.test(cookie))).toEqual([]);
          const httpsResponse = await environmentA.handler(
            postJson(
              "/api/auth/browser-session",
              { credential: DEV_TOKEN },
              { "x-forwarded-proto": "https" },
            ),
            requestContext,
          );
          const httpsCookies = httpsResponse.headers.getSetCookie();
          expect(httpsCookies).toHaveLength(2);
          for (const cookie of httpsCookies) expect(cookie).toMatch(/;\s*Secure/i);
          const devCookieHeader = devCookie?.split(";", 1)[0] ?? "";
          const environmentBSession = await environmentB.handler(
            new Request("http://127.0.0.1/api/auth/session", {
              headers: { cookie: devCookieHeader },
            }),
            requestContext,
          );
          expect(environmentBSession.status).toBe(200);
          expect(await environmentBSession.json()).toMatchObject({ authenticated: true });

          const pairingResponse = await environmentA.handler(
            postJson(
              "/api/auth/pairing-token",
              { scopes: ["orchestration:read"] },
              { cookie: devCookieHeader },
            ),
            requestContext,
          );
          expect(pairingResponse.status).toBe(200);
          // Only a session with a proof key can bind a code to it.
          const unboundKeyResponse = await environmentA.handler(
            postJson(
              "/api/auth/pairing-token",
              { bindToSessionKey: true },
              { cookie: devCookieHeader },
            ),
            requestContext,
          );
          expect(unboundKeyResponse.status).toBe(400);
          expect(await unboundKeyResponse.json()).toMatchObject({ reason: "session_key_required" });
          const pairing = (await pairingResponse.json()) as { credential: string };
          const restrictedResponse = await environmentA.handler(
            postJson("/api/auth/browser-session", { credential: pairing.credential }),
            requestContext,
          );
          expect(restrictedResponse.status).toBe(200);
          const restrictedCookies = restrictedResponse.headers.getSetCookie();
          expect(restrictedCookies).toHaveLength(1);
          expect(restrictedCookies[0]).toMatch(/^t3_session_/);
          expect(restrictedCookies[0]).not.toContain("t3_dev_session_");
        }),
      ([environmentA, environmentB]) =>
        Effect.promise(() => Promise.all([environmentA.dispose(), environmentB.dispose()])),
    );
  }).pipe(
    Effect.provide(
      ServerSecretStore.layer.pipe(
        Layer.provide(layerConfig),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);

// The web handler runs on its own runtime, so proofs need wall-clock time.
it.live("checks token-endpoint DPoP proofs without writing replay state", () =>
  Effect.gen(function* () {
    const random = yield* SecureRandom.SecureRandom;
    const baseSecretStore = yield* ServerSecretStore.ServerSecretStore;
    const written: Array<string> = [];
    const recordingSecretStore = ServerSecretStore.ServerSecretStore.of({
      ...baseSecretStore,
      create: (name, value) =>
        Effect.sync(() => void written.push(name)).pipe(
          Effect.andThen(baseSecretStore.create(name, value)),
        ),
    });
    const requestContext = Context.make(SecureRandom.SecureRandom, random).pipe(
      Context.add(ServerSecretStore.ServerSecretStore, recordingSecretStore),
    );
    const url = "http://127.0.0.1/oauth/token";
    const key = makeDpopKey();
    const iat = Math.floor((yield* DateTime.now).epochMilliseconds / 1_000);
    const tokenRequest = (subjectToken: string, proof: string) =>
      new Request(url, {
        method: "POST",
        headers: { host: "127.0.0.1", dpop: proof },
        body: new URLSearchParams({
          grant_type: AuthTokenExchangeGrantType,
          subject_token: subjectToken,
          subject_token_type: AuthEnvironmentBootstrapTokenType,
          requested_token_type: AuthAccessTokenType,
        }),
      });
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => HttpRouter.toWebHandler(layerRoutes, { disableLogger: true })),
      (environment) =>
        Effect.promise(async () => {
          const unknownToken = await environment.handler(
            tokenRequest("not-a-pairing-token", key.sign({ method: "POST", url, token: "", iat })),
            requestContext,
          );
          expect(unknownToken.status).toBe(401);
          expect(await unknownToken.json()).not.toHaveProperty("dpopFailureReason");

          const accepted = await environment.handler(
            tokenRequest(DEV_TOKEN, key.sign({ method: "POST", url, token: "", iat })),
            requestContext,
          );
          expect(accepted.status).toBe(200);
          expect(await accepted.json()).toMatchObject({ token_type: "DPoP" });

          const badProof = await environment.handler(
            tokenRequest(DEV_TOKEN, "not-a-proof"),
            requestContext,
          );
          expect(badProof.status).toBe(401);
          expect(badProof.headers.get("www-authenticate")).toBe("DPoP");
          expect(written).toEqual([]);
        }),
      (environment) => Effect.promise(() => environment.dispose()),
    );
  }).pipe(
    Effect.provide(
      ServerSecretStore.layer.pipe(
        Layer.provide(layerConfig),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);

it.effect("reports expired and revoked sessions on 401 without revealing unverified tokens", () =>
  Effect.gen(function* () {
    const services = yield* Layer.build(
      HttpRouter.serve(layerRoutes, { disableListenLog: true, disableLogger: true }).pipe(
        Layer.provideMerge(layerEnvironmentAuth),
        Layer.provide(ServerSecretStore.layer.pipe(Layer.provide(layerConfig))),
        Layer.provideMerge(NodeHttpServer.layerTest),
      ),
    );
    const serverAuth = Context.get(services, EnvironmentAuth.EnvironmentAuth);
    const client = Context.get(services, HttpClient.HttpClient);

    const expired = yield* serverAuth.issueSession();
    const revoked = yield* serverAuth.issueSession();
    yield* serverAuth.revokeSession(revoked.sessionId);

    const ticket = (authorization: string) =>
      client
        .execute(
          HttpClientRequest.post("/api/auth/websocket-ticket/rpc").pipe(
            HttpClientRequest.setHeader("authorization", authorization),
          ),
        )
        .pipe(
          Effect.flatMap((response) =>
            response.json.pipe(Effect.map((body) => ({ status: response.status, body }))),
          ),
        );

    const revokedReply = yield* ticket(`Bearer ${revoked.token}`);
    expect(revokedReply.status).toBe(401);
    expect(revokedReply.body).toMatchObject({
      code: "auth_invalid",
      reason: "invalid_credential",
      credentialFailureReason: "session_revoked",
    });

    yield* TestClock.adjust("31 days");
    const expiredReply = yield* ticket(`Bearer ${expired.token}`);
    expect(expiredReply.status).toBe(401);
    expect(expiredReply.body).toMatchObject({
      code: "auth_invalid",
      reason: "invalid_credential",
      credentialFailureReason: "session_expired",
    });

    const forgedReply = yield* ticket("Bearer forged.token");
    expect(forgedReply.status).toBe(401);
    expect(forgedReply.body).toMatchObject({
      code: "auth_invalid",
      reason: "invalid_credential",
    });
    expect(forgedReply.body).not.toHaveProperty("credentialFailureReason");
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

// Live clock: the web handler runs its own runtime on wall-clock time, not the TestClock.
it.live("refreshes the browser session cookie on use once it is close to expiry", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-auth-http-renew-" });
    const paths = yield* ServerConfig.deriveServerPaths(baseDir, undefined, {
      baseDirIsExplicit: true,
    });
    yield* ServerConfig.ensureServerDirectories(paths);
    // Built once so the issuing store and the routes agree on port, secrets, and cookie name.
    const baseConfig = yield* ServerConfig.ServerConfig.pipe(
      Effect.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-auth-http-renew-" })),
    );
    const layerDiskConfig = Layer.succeed(ServerConfig.ServerConfig, {
      ...baseConfig,
      ...paths,
      baseDir,
      mode: "web",
    });
    const layerDiskState = Layer.mergeAll(
      SqlitePersistence.layerFromPath(paths.dbPath),
      ServerSecretStore.layer,
      ServerEnvironment.layerIdentity,
    ).pipe(Layer.provideMerge(layerDiskConfig));

    const { cookieName, fresh, expiring } = yield* Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      return {
        cookieName: sessions.cookieName,
        fresh: yield* sessions.issue(),
        expiring: yield* sessions.issue({ ttl: Duration.days(10) }),
      };
    }).pipe(Effect.provide(SessionStore.layer.pipe(Layer.provide(layerDiskState))));

    const routes = HttpApiBuilder.layer(AuthTestApi).pipe(
      Layer.provide(AuthHttp.layer),
      Layer.provide(AuthHttp.layerAuthenticatedAuth),
      Layer.provideMerge(
        EnvironmentAuth.layer.pipe(
          Layer.provide(ManagedPolicy.layerTest()),
          Layer.provide(layerDiskState),
        ),
      ),
      Layer.provideMerge(
        HttpPlatform.layer.pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          Layer.provideMerge(Etag.layerWeak),
        ),
      ),
      Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    );
    const random = yield* SecureRandom.SecureRandom;
    const secretStore = yield* ServerSecretStore.ServerSecretStore.pipe(
      Effect.provide(layerDiskState),
    );
    const requestContext = Context.make(SecureRandom.SecureRandom, random).pipe(
      Context.add(ServerSecretStore.ServerSecretStore, secretStore),
    );
    const renewedCookie = (response: Response) =>
      response.headers.getSetCookie().find((cookie) => cookie.startsWith(`${cookieName}=`));

    return yield* Effect.acquireUseRelease(
      Effect.sync(() => HttpRouter.toWebHandler(routes, { disableLogger: true })),
      (environment) =>
        Effect.tryPromise({
          try: async () => {
            const call = (request: Request) => environment.handler(request, requestContext);
            const session = (token: string) =>
              call(
                new Request("http://127.0.0.1/api/auth/session", {
                  headers: { cookie: `${cookieName}=${token}` },
                }),
              );

            const freshResponse = await session(fresh.token);
            expect(await freshResponse.json()).toMatchObject({ authenticated: true });
            expect(renewedCookie(freshResponse)).toBeUndefined();

            const sessionResponse = await session(expiring.token);
            const sessionBody = (await sessionResponse.json()) as { expiresAt: string };
            expect(Date.parse(sessionBody.expiresAt)).toBeGreaterThan(
              expiring.expiresAt.epochMilliseconds,
            );
            const sessionCookie = renewedCookie(sessionResponse);
            expect(sessionCookie).toContain("HttpOnly");
            expect(sessionCookie).not.toContain(`=${expiring.token};`);

            const ticketResponse = await call(
              new Request("http://127.0.0.1/api/auth/websocket-ticket", {
                method: "POST",
                headers: { cookie: `${cookieName}=${expiring.token}` },
              }),
            );
            expect(ticketResponse.status).toBe(200);
            expect(renewedCookie(ticketResponse)).toContain("HttpOnly");

            const renewedToken =
              sessionCookie?.split(";", 1)[0]?.slice(cookieName.length + 1) ?? "";
            expect(renewedCookie(await session(renewedToken))).toBeUndefined();
          },
          catch: (cause) => new RenewalRequestError({ cause }),
        }),
      (environment) => Effect.promise(() => environment.dispose()),
    );
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);
