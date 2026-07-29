/**
 * Task 1: load data/pack/page_001.json ... page_020.json into Postgres.
 *
 * Usage:
 *   npm run load:companies              # load into $DATABASE_URL
 *   npm run load:companies -- --dry-run # parse + report only, no DB needed
 *
 * The loader is idempotent: re-running it does not create duplicates
 * (ON CONFLICT DO UPDATE on the source id, plus a natural-key guard).
 */

import { readdir, readFile } from "node:fs/promises"
import path from "node:path"
import {
	cleanText,
	normKey,
	normalizeCategory,
	normalizeCity,
	normalizePhone,
	normalizeRating,
	normalizeReviewsCount,
	normalizeSite,
} from "../lib/normalize.ts"

type ApiPage = {
	page: number
	per_page: number
	total: number
	items: Array<Record<string, unknown>>
}

export type CompanyRow = {
	id: string
	name: string
	name_key: string
	category: string | null
	city: string | null
	city_key: string
	address: string | null
	rating: number | null
	reviews_count: number
	site: string | null
	phone: string | null
	source: string
}

const DRY_RUN = process.argv.includes("--dry-run")
const DATA_DIR = path.resolve(process.cwd(), "data/pack")

async function readPages(): Promise<Array<{ file: string; page: ApiPage }>> {
	const files = (await readdir(DATA_DIR))
		.filter((f) => /^page_\d+\.json$/.test(f))
		.sort()
	if (files.length === 0) {
		throw new Error(`No page_*.json found in ${DATA_DIR}. Unzip data_pack.zip there first.`)
	}
	return Promise.all(
		files.map(async (file) => ({
			file,
			page: JSON.parse(await readFile(path.join(DATA_DIR, file), "utf8")) as ApiPage,
		})),
	)
}

function toRow(item: Record<string, unknown>, source: string): CompanyRow {
	const name = cleanText(item.name as string) ?? ""
	const city = normalizeCity(item.city as string).value
	return {
		id: String(item.id ?? "").trim(),
		name,
		name_key: normKey(name),
		category: normalizeCategory(item.category as string).value,
		city,
		city_key: normKey(city),
		address: cleanText(item.address as string),
		rating: normalizeRating(item.rating).value,
		reviews_count: normalizeReviewsCount(item.reviews_count).value ?? 0,
		site: normalizeSite(item.site).value,
		phone: normalizePhone(item.phone).value,
		source,
	}
}

const UPSERT = `
INSERT INTO companies (
    id, name, name_key, category, city, city_key, address,
    rating, reviews_count, site, phone, source, updated_at
) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12, now())
ON CONFLICT (id) DO UPDATE SET
    name          = EXCLUDED.name,
    name_key      = EXCLUDED.name_key,
    category      = EXCLUDED.category,
    city          = EXCLUDED.city,
    city_key      = EXCLUDED.city_key,
    address       = EXCLUDED.address,
    rating        = EXCLUDED.rating,
    reviews_count = EXCLUDED.reviews_count,
    site          = EXCLUDED.site,
    phone         = EXCLUDED.phone,
    source        = EXCLUDED.source,
    updated_at    = now()
`

async function main(): Promise<void> {
	const pages = await readPages()
	const declaredTotal = pages[0]?.page.total ?? 0
	const pageNumbers = pages.map((p) => p.page.page)
	const expectedPages = Math.ceil(declaredTotal / (pages[0]?.page.per_page || 1))

	const rows: CompanyRow[] = []
	for (const { file, page } of pages) {
		for (const item of page.items) rows.push(toRow(item, file))
	}

	// --- deduplication -----------------------------------------------------
	const byId = new Map<string, CompanyRow>()
	const duplicateIds: string[] = []
	const conflictingIds: string[] = []
	for (const row of rows) {
		const existing = byId.get(row.id)
		if (!existing) {
			byId.set(row.id, row)
			continue
		}
		duplicateIds.push(row.id)
		// Same id with different payload would mean we must pick a winner.
		if (JSON.stringify({ ...existing, source: "" }) !== JSON.stringify({ ...row, source: "" })) {
			conflictingIds.push(row.id)
			byId.set(row.id, row) // last page wins
		}
	}

	const byNaturalKey = new Map<string, CompanyRow>()
	const naturalKeyDuplicates: Array<[string, string]> = []
	for (const row of byId.values()) {
		const key = `${row.name_key}|${row.city_key}|${row.phone ?? ""}`
		const existing = byNaturalKey.get(key)
		if (existing) {
			naturalKeyDuplicates.push([existing.id, row.id])
			continue
		}
		byNaturalKey.set(key, row)
	}

	const unique = [...byNaturalKey.values()]

	console.log("--- source files ---")
	console.log(`files                : ${pages.length}`)
	console.log(`declared total       : ${declaredTotal}`)
	console.log(`expected pages       : ${expectedPages}`)
	if (pageNumbers.length !== new Set(pageNumbers).size) console.log("WARNING: duplicate page numbers")
	console.log("--- rows ---")
	console.log(`items read           : ${rows.length}`)
	console.log(`duplicate ids        : ${duplicateIds.length} ${duplicateIds.join(", ")}`)
	console.log(`  of them conflicting: ${conflictingIds.length}`)
	console.log(`natural-key dupes    : ${naturalKeyDuplicates.length}`)
	console.log(`unique companies     : ${unique.length}`)
	console.log("--- missing values ---")
	for (const field of ["category", "city", "address", "rating", "site", "phone"] as const) {
		console.log(`  ${field.padEnd(14)}: ${unique.filter((r) => r[field] === null).length}`)
	}
	console.log(
		`  rating missing but reviews_count > 0: ${
			unique.filter((r) => r.rating === null && r.reviews_count > 0).length
		}`,
	)

	if (DRY_RUN) {
		console.log("\ndry-run: nothing written to Postgres")
		return
	}

	const { getPool, closePool } = await import("../lib/db.ts")
	const pool = await getPool()
	const client = await pool.connect()
	try {
		await client.query("BEGIN")
		for (const row of unique) {
			await client.query(UPSERT, [
				row.id, row.name, row.name_key, row.category, row.city, row.city_key,
				row.address, row.rating, row.reviews_count, row.site, row.phone, row.source,
			])
		}
		await client.query("COMMIT")
		const { rows: counted } = await client.query<{ count: string }>(
			"SELECT COUNT(*)::text AS count FROM companies",
		)
		console.log(`\nloaded. companies in db: ${counted[0]?.count}`)
	} catch (error) {
		await client.query("ROLLBACK")
		throw error
	} finally {
		client.release()
		await closePool()
	}
}

main().catch((error) => {
	console.error(error)
	process.exit(1)
})
