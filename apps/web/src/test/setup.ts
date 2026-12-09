/**
 * Shared Vitest setup.
 *
 * Tests run against Node's built-in `:memory:` SQLite database by default —
 * zero external services or environment variables required.
 */

process.env.HEXTRAIL_DB_PATH ??= ":memory:";
process.env.HEXTRAIL_RATE_LIMIT_STORE ??= "memory";
