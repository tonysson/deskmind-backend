import { describe, expect, it } from "vitest";
import { databaseUrlFromEnv } from "../../src/db/pool.js";

const aws = { PGHOST: "base.exemple", PGPORT: "5432", PGUSER: "deskmind", PGPASSWORD: "a@b/c", PGDATABASE: "deskmind" };

// 8.5d : l'adresse de la base, en dev et chez AWS.
describe("databaseUrlFromEnv", () => {
  it("prend DATABASE_URL quand elle existe", () => {
    expect(databaseUrlFromEnv({ ...aws, DATABASE_URL: "postgres://dev" })).toBe("postgres://dev");
  });

  it("sinon, construit l'adresse, mot de passe encodé et chiffrement compris", () => {
    expect(databaseUrlFromEnv({ ...aws, PGSSLMODE: "verify-full" })).toBe(
      "postgres://deskmind:a%40b%2Fc@base.exemple:5432/deskmind?sslmode=verify-full",
    );
  });

  it("refuse de démarrer s'il manque un champ", () => {
    expect(() => databaseUrlFromEnv({ ...aws, PGPASSWORD: undefined })).toThrow("DATABASE_URL manquante");
  });
});