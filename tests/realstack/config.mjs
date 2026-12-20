// One place for where the real-stack tests find Postgres, PostgREST and the repo.
// Everything is an environment variable with a default that works in CI
// (.github/workflows/checks.yml: a Postgres service on 127.0.0.1:5432).
//
//   PGHOST / PGPORT / PGUSER / PGPASSWORD   the Postgres cluster (a socket directory works for PGHOST)
//   RS_DB                                   database the tests own (dropped and re-created by setup-db.sh)
//   RS_PGRST_PORT                           port PostgREST listens on (127.0.0.1)
//   RS_GW_PORT_BASE                         unused: in-process gateways now take a free port from the system
//   JWT_SECRET                              test-only HS256 secret shared by PostgREST and the gateway
import path from "node:path";
import { fileURLToPath } from "node:url";

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.resolve(HERE, "../..");
export const API_ROOT = process.env.API_ROOT || path.join(REPO, "artifacts/api-server");

export const PG = {
  host: process.env.PGHOST || "127.0.0.1",
  port: Number(process.env.PGPORT || 5432),
  user: process.env.PGUSER || "postgres",
  password: process.env.PGPASSWORD || undefined,
};
export const DB = process.env.RS_DB || process.env.PGDB || "sq_realstack";
export const PGRST_PORT = Number(process.env.RS_PGRST_PORT || 54721);
export const PGRST = process.env.PGRST || `http://127.0.0.1:${PGRST_PORT}`;
export const GW_PORT_BASE = Number(process.env.RS_GW_PORT_BASE || 57100);
export const JWT_SECRET = process.env.JWT_SECRET || "realstack-super-secret-jwt-key-for-testing-only-0123456789";

/** psql arguments for the test database (PGPASSWORD is read from the environment by psql itself). */
export const psqlArgs = (db = DB) => ["-h", PG.host, "-p", String(PG.port), "-U", PG.user, "-d", db];
