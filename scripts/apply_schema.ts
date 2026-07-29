/**
 * db:schema runner.
 *
 * The original package.json applied db/schema.sql with `docker compose exec psql`.
 * This environment has neither Docker nor a psql client, only a hosted Neon
 * Postgres reachable through DATABASE_URL, so the schema is applied with the same
 * `pg` driver the app already uses. db/schema.sql itself is unchanged; Postgres'
 * simple-query protocol runs its multiple statements in a single round trip.
 */

import { readFile } from "node:fs/promises"
import path from "node:path"
import { getPool, closePool, databaseHost } from "../lib/db.ts"

async function main(): Promise<void> {
	const sql = await readFile(path.resolve(process.cwd(), "db/schema.sql"), "utf8")
	const pool = await getPool()
	const client = await pool.connect()
	try {
		await client.query(sql)
		console.log("schema applied to", databaseHost())
	} finally {
		client.release()
		await closePool()
	}
}

main().catch((error) => {
	console.error(error)
	process.exit(1)
})
