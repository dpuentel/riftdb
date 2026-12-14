import { describe, expect, it } from "vitest";
import { getDefaultPort, parseConnectionUri } from "./uriParser";

describe("uriParser", () => {
  it("parses PostgreSQL, MySQL, MariaDB, MongoDB, and Redis URIs", () => {
    expect(
      parseConnectionUri(
        "postgres://alice:s3cr3t%21@db.internal:5433/core?sslmode=verify-full",
      ),
    ).toEqual({
      engine: "postgres",
      host: "db.internal",
      port: 5433,
      database_name: "core",
      username: "alice",
      password: "s3cr3t!",
      tls_mode: "verify_full",
    });

    expect(parseConnectionUri("mysql://root:pw@localhost/shop")).toMatchObject({
      engine: "mysql",
      host: "localhost",
      port: 3306,
      database_name: "shop",
      username: "root",
      password: "pw",
      tls_mode: "disable",
    });

    expect(
      parseConnectionUri("mariadb://admin@10.0.0.2/analytics?tls=true"),
    ).toMatchObject({
      engine: "mariadb",
      port: 3306,
      tls_mode: "require",
    });

    expect(
      parseConnectionUri("mongodb+srv://user:pw@cluster0.example.net/events"),
    ).toMatchObject({
      engine: "mongo",
      port: 27017,
      tls_mode: "verify_full",
    });

    expect(parseConnectionUri("rediss://:tok@cache.internal/2")).toMatchObject({
      engine: "redis",
      port: 6379,
      database_name: "2",
      password: "tok",
      tls_mode: "verify_full",
    });
  });

  it("returns default ports and rejects unsupported schemes", () => {
    expect(getDefaultPort("postgres")).toBe(5432);
    expect(getDefaultPort("mysql")).toBe(3306);
    expect(getDefaultPort("mariadb")).toBe(3306);
    expect(getDefaultPort("mongo")).toBe(27017);
    expect(getDefaultPort("redis")).toBe(6379);

    expect(() => parseConnectionUri("http://example.com")).toThrow(
      /Unsupported URI scheme/,
    );
  });
});
