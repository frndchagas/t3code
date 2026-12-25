import { assert, it } from "@effect/vitest";
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as AuthSessions from "./AuthSessions.ts";
import { runMigrations } from "./Migrations.ts";

const sqliteLayer = NodeSqliteClient.layer({ filename: ":memory:" });
const layer = it.layer(
  Layer.mergeAll(sqliteLayer, AuthSessions.layer.pipe(Layer.provide(sqliteLayer))),
);

const clientMetadata = {
  label: "t3 thread cli",
  ipAddress: "127.0.0.1",
  userAgent: null,
  deviceType: "bot" as const,
  os: null,
  browser: null,
};

layer("AuthSessionRepository", (it) => {
  it.effect("prunes revoked auth_sessions older than 24h during createReplacingActive", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const repo = yield* AuthSessions.AuthSessionRepository;
      yield* runMigrations();

      const oldIssued = DateTime.makeUnsafe("2026-12-20T00:00:00.000Z");
      const oldRevoked = DateTime.makeUnsafe("2026-12-20T01:00:00.000Z");
      const recentIssued = DateTime.makeUnsafe("2026-12-25T10:00:00.000Z");
      const recentRevoked = DateTime.makeUnsafe("2026-12-25T11:00:00.000Z");
      const now = DateTime.makeUnsafe("2026-12-25T12:00:00.000Z");
      const expires = DateTime.makeUnsafe("2027-01-25T12:00:00.000Z");

      yield* repo.create({
        sessionId: AuthSessionId.make("sess-old-revoked"),
        subject: "mcp-client",
        scopes: ["orchestration:read"],
        method: "bearer-access-token",
        client: clientMetadata,
        issuedAt: oldIssued,
        expiresAt: expires,
      });
      yield* repo.revoke({
        sessionId: AuthSessionId.make("sess-old-revoked"),
        revokedAt: oldRevoked,
      });

      yield* repo.create({
        sessionId: AuthSessionId.make("sess-recent-revoked"),
        subject: "mcp-client",
        scopes: ["orchestration:read"],
        method: "bearer-access-token",
        client: clientMetadata,
        issuedAt: recentIssued,
        expiresAt: expires,
      });
      yield* repo.revoke({
        sessionId: AuthSessionId.make("sess-recent-revoked"),
        revokedAt: recentRevoked,
      });

      yield* repo.create({
        sessionId: AuthSessionId.make("sess-other-active"),
        subject: "desktop-bootstrap",
        scopes: ["orchestration:read"],
        method: "bearer-access-token",
        client: clientMetadata,
        issuedAt: recentIssued,
        expiresAt: expires,
      });

      yield* repo.createReplacingActive({
        session: {
          sessionId: AuthSessionId.make("sess-new"),
          subject: "mcp-client",
          scopes: ["orchestration:read"],
          method: "bearer-access-token",
          client: clientMetadata,
          issuedAt: now,
          expiresAt: expires,
        },
        revokedAt: now,
      });

      const remaining = yield* sql<{ readonly sessionId: string }>`
        SELECT session_id AS "sessionId" FROM auth_sessions ORDER BY session_id
      `;
      assert.deepStrictEqual(
        remaining.map((row) => row.sessionId),
        ["sess-new", "sess-other-active", "sess-recent-revoked"],
      );
    }),
  );
});
