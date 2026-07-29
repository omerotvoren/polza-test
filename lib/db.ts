/**
 * Single Postgres pool, shared by the loaders and by the Next.js server code.
 * `pg` is imported dynamically so that `--dry-run` works in an environment
 * without node_modules installed.
 */

import type { Pool } from "pg"
import { readFileSync } from "node:fs"
import path from "node:path"

let pool: Pool | undefined

/**
 * Next.js loads .env* automatically, but the loader scripts run through the
 * `tsx` CLI, which does not. Rather than force every `npm run load:*` to be
 * prefixed with an explicit `export DATABASE_URL=...`, we read the connection
 * string from the first env file that has it. Only runs as a fallback (when
 * the var is already absent) and only parses the single key we need, so it
 * can't clobber anything the shell or Next.js already set. Dependency-free on
 * purpose — no dotenv — so `--dry-run` still works without node_modules deps.
 *
 * Tolerant about how the file was written: Notepad on Windows saves UTF-8 with a
 * byte-order mark (and can save UTF-16LE), either of which would otherwise make
 * the first line stop matching. A leading `export ` and stray whitespace around
 * the `=` are accepted too.
 */
function loadDatabaseUrlFromEnvFiles(): string | undefined {
	const candidates = [".env.local", ".env.development.local", ".env"]
	for (const file of candidates) {
		try {
			const buffer = readFileSync(path.resolve(process.cwd(), file))
			// UTF-16LE (Notepad's "Unicode") starts with FF FE; everything else is
			// read as UTF-8 with an optional BOM stripped.
			const isUtf16le = buffer[0] === 0xff && buffer[1] === 0xfe
			const text = buffer
				.toString(isUtf16le ? "utf16le" : "utf8")
				.replace(/^\uFEFF/, "")
			const match = text.match(/^\s*(?:export\s+)?DATABASE_URL\s*=\s*(.*)$/m)
			if (match) {
				// Strip optional surrounding quotes that env files often add.
				return match[1].trim().replace(/^['"]|['"]$/g, "")
			}
		} catch {
			// File not present — try the next candidate.
		}
	}
	return undefined
}

/**
 * The connection string actually in effect: the environment variable when the
 * shell or Next.js provided one, otherwise the value read out of `.env*`.
 * Scripts must use this rather than `process.env.DATABASE_URL`, which is empty
 * whenever the string lives only in `.env.local`.
 */
export function resolveDatabaseUrl(): string | undefined {
	return process.env.DATABASE_URL ?? loadDatabaseUrlFromEnvFiles()
}

/** Host of the target database, for logging. Never includes credentials. */
export function databaseHost(): string {
	const url = resolveDatabaseUrl()
	if (!url) return "unknown host"
	try {
		return new URL(url).host
	} catch {
		return "unparseable host"
	}
}

export async function getPool(): Promise<Pool> {
	if (pool) return pool
	const url = resolveDatabaseUrl()
	if (!url) {
		throw new Error(
			"DATABASE_URL is not set. Copy .env.example to .env.local and fill it in.",
		)
	}
	const { Pool: PgPool } = await import("pg")
	pool = new PgPool({
		connectionString: url,
		max: 5,
		// Supabase and other hosted Postgres require TLS; local Docker does not.
		ssl: /supabase|amazonaws|render|neon/.test(url)
			? { rejectUnauthorized: false }
			: undefined,
	})
	return pool
}

export async function query<T extends Record<string, unknown>>(
	text: string,
	params: unknown[] = [],
): Promise<T[]> {
	const client = await getPool()
	const result = await client.query(text, params as never[])
	return result.rows as T[]
}

export async function closePool(): Promise<void> {
	if (pool) {
		await pool.end()
		pool = undefined
	}
}
