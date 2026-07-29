/**
 * db:queries runner.
 *
 * Replaces the `docker compose exec psql < db/queries.sql` invocation (no psql
 * client is available here). It parses db/queries.sql — which is written for
 * psql and uses `\echo` section headers — splits it into (title, statement)
 * blocks, runs each through the `pg` driver, and prints the result as a GitHub
 * markdown table so the output can be pasted straight into the README. The SQL
 * text is untouched; only `\echo` meta-commands and SQL comments are stripped
 * before sending each statement to Postgres.
 */

import { readFile, mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { getPool, closePool } from "../lib/db.ts"

type Block = { title: string; sql: string }

function parseBlocks(source: string): Block[] {
	const blocks: Block[] = []
	let title = "query"
	let buffer: string[] = []

	const flush = () => {
		const sql = buffer.join("\n").trim()
		if (sql) blocks.push({ title, sql })
		buffer = []
	}

	for (const line of source.split("\n")) {
		const echo = line.match(/^\s*\\echo\s+'(.*)'\s*$/)
		if (echo) {
			flush()
			title = echo[1].replace(/^==\s*/, "").replace(/\s*==$/, "").trim()
			continue
		}
		if (/^\s*--/.test(line)) continue // drop SQL comments
		buffer.push(line)
	}
	flush()
	return blocks
}

function toMarkdown(rows: Record<string, unknown>[]): string {
	if (rows.length === 0) return "_(no rows)_"
	const columns = Object.keys(rows[0])
	const head = `| ${columns.join(" | ")} |`
	const sep = `| ${columns.map(() => "---").join(" | ")} |`
	const body = rows
		.map((row) => `| ${columns.map((c) => String(row[c] ?? "")).join(" | ")} |`)
		.join("\n")
	return [head, sep, body].join("\n")
}

async function main(): Promise<void> {
	const source = await readFile(path.resolve(process.cwd(), "db/queries.sql"), "utf8")
	const blocks = parseBlocks(source)
	const pool = await getPool()
	const out: string[] = []

	try {
		for (const block of blocks) {
			const { rows } = await pool.query(block.sql)
			const md = toMarkdown(rows as Record<string, unknown>[])
			console.log(`\n### ${block.title}\n`)
			console.log(md)
			out.push(`### ${block.title}\n\n${md}\n`)
		}
	} finally {
		await closePool()
	}

	await mkdir(path.resolve(process.cwd(), "reports"), { recursive: true })
	await writeFile(
		path.resolve(process.cwd(), "reports/query-results.md"),
		`${out.join("\n")}\n`,
		"utf8",
	)
	console.log("\nresults also written to reports/query-results.md")
}

main().catch((error) => {
	console.error(error)
	process.exit(1)
})
