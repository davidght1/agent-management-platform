import { MigrationIntegrityError, runMigrations } from "./index.js";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL is required. No default database is selected.");
  process.exitCode = 1;
} else {
  try {
    const result = await runMigrations(connectionString);
    console.info(`Database migrations: ${result.applied.length} applied, ${result.skipped.length} already applied.`);
  } catch (error) {
    // Do not serialize connection strings, driver objects, or credentials.
    console.error(error instanceof MigrationIntegrityError
      ? error.message
      : "Database migration failed. Check database connectivity, privileges, and schema compatibility.");
    process.exitCode = 1;
  }
}
