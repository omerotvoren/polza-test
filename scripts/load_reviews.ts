/**
 * Task 3: load data/pack/review.csv and report on it.
 *
 * Usage:
 *   npm run load:reviews
 *   npm run load:reviews -- --dry-run
 *
 * Strategy: land every line in the text-only staging table `companies_raw`,
 * then validate. Rows that can be repaired deterministically are repaired and
 * logged as `repaired`; rows we cannot trust are logged as `rejected` and never
 * touch `companies`. Everything logged ends up in load_rejects and in
 * reports/anomalies-report.json, which is what ANOMALIES.md is built from.
 */

import { mkdir, readFile, readdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { parseCsv } from "../lib/csv.ts"
import {
	cleanText,
	detectColumnShift,
	normKey,
	normalizeCategory,
	normalizeCity,
	normalizePhone,
	normalizeRating,
	normalizeReviewsCount,
	normalizeSite,
	repairMojibake,
} from "../lib/normalize.ts"

const DRY_RUN = process.argv.includes("--dry-run")
const DATA_DIR = path.resolve(process.cwd(), "data/pack")
const CSV_FILE = path.join(DATA_DIR, "review.csv")
const EXPECTED_HEADER = [
	"id", "name", "category", "city", "address", "rating", "reviews_count", "site", "phone",
]

type Anomaly = {
	rowNumber: number | null
	companyId: string | null
	severity: "rejected" | "repaired" | "warning"
	kind: string
	detail: string
}

const anomalies: Anomaly[] = []
function flag(a: Anomaly): void {
	anomalies.push(a)
}

/** Learn the valid vocabularies from the JSON dump (the trusted source). */
async function loadVocabularies(): Promise<{
	cities: Map<string, string>
	categories: Map<string, string>
	knownIds: Set<string>
	// natural key (name_key|city_key|phone) -> dump company id. Built the exact
	// same way load_companies.ts builds companies.name_key/city_key/phone so the
	// keys are comparable. Used to catch review.csv rows that describe a company
	// already loaded from the dump but arrive with a brand-new id.
	dumpNaturalKeys: Map<string, string>
}> {
	const cities = new Map<string, string>()
	const categories = new Map<string, string>()
	const knownIds = new Set<string>()
	const dumpNaturalKeys = new Map<string, string>()
	const files = (await readdir(DATA_DIR)).filter((f) => /^page_\d+\.json$/.test(f)).sort()
	for (const file of files) {
		const page = JSON.parse(await readFile(path.join(DATA_DIR, file), "utf8")) as {
			items: Array<Record<string, unknown>>
		}
		for (const item of page.items) {
			const city = cleanText(item.city as string)
			const category = cleanText(item.category as string)
			if (city) cities.set(normKey(city), city)
			if (category) categories.set(normKey(category), category)
			knownIds.add(String(item.id))

			const nameKey = normKey(cleanText(item.name as string) ?? "")
			const cityKey = normKey(normalizeCity(item.city as string).value)
			const phone = normalizePhone(item.phone).value ?? ""
			dumpNaturalKeys.set(`${nameKey}|${cityKey}|${phone}`, String(item.id))
		}
	}
	return { cities, categories, knownIds, dumpNaturalKeys }
}

const UPSERT = `
INSERT INTO companies (
    id, name, name_key, category, city, city_key, address,
    rating, reviews_count, site, phone, source, updated_at
) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'review.csv', now())
ON CONFLICT (id) DO UPDATE SET
    name          = EXCLUDED.name,
    name_key      = EXCLUDED.name_key,
    category      = COALESCE(EXCLUDED.category, companies.category),
    city          = COALESCE(EXCLUDED.city, companies.city),
    city_key      = EXCLUDED.city_key,
    address       = COALESCE(EXCLUDED.address, companies.address),
    rating        = COALESCE(EXCLUDED.rating, companies.rating),
    reviews_count = GREATEST(EXCLUDED.reviews_count, companies.reviews_count),
    site          = COALESCE(EXCLUDED.site, companies.site),
    phone         = COALESCE(EXCLUDED.phone, companies.phone),
    source        = 'review.csv',
    updated_at    = now()
`

async function main(): Promise<void> {
	const { cities, categories, knownIds, dumpNaturalKeys } = await loadVocabularies()
	const raw = await readFile(CSV_FILE, "utf8")
	const { header, rows } = parseCsv(raw)

	// --- file-level checks -------------------------------------------------
	const headerMatches = JSON.stringify(header) === JSON.stringify(EXPECTED_HEADER)
	if (!headerMatches) {
		flag({
			rowNumber: 1, companyId: null, severity: "warning", kind: "unexpected_header",
			detail: `header is [${header.join(", ")}]`,
		})
	}
	// The file is named review.csv but carries the companies schema, not reviews.
	if (!header.includes("review_id") && !header.includes("company_id") && !header.includes("text")) {
		flag({
			rowNumber: 1, companyId: null, severity: "warning", kind: "file_is_not_reviews",
			detail:
				"review.csv has the same columns as the companies dump (id, name, category, city, " +
				"address, rating, reviews_count, site, phone). There is no review id, company id, " +
				"review text or review date, so this is a second COMPANY export, not reviews. " +
				"It is therefore upserted into companies, not into a reviews table.",
		})
	}

	// --- staging -----------------------------------------------------------
	type Staged = { rowNumber: number; record: Record<string, string> }
	const staged: Staged[] = []
	for (const { rowNumber, values } of rows) {
		if (values.length !== header.length) {
			flag({
				rowNumber, companyId: values[0] ?? null, severity: "rejected",
				kind: "wrong_field_count",
				detail: `${values.length} fields instead of ${header.length}`,
			})
			continue
		}
		const record: Record<string, string> = {}
		header.forEach((key, index) => {
			record[key] = values[index] ?? ""
		})
		staged.push({ rowNumber, record })
	}

	// --- row-level validation ---------------------------------------------
	type Prepared = {
		rowNumber: number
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
	}

	const prepared: Prepared[] = []
	const seenIds = new Map<string, number>()
	const seenRowHashes = new Map<string, number>()

	for (const { rowNumber, record } of staged) {
		const hash = JSON.stringify(record)
		const firstSeen = seenRowHashes.get(hash)
		if (firstSeen !== undefined) {
			flag({
				rowNumber, companyId: record.id || null, severity: "rejected",
				kind: "duplicate_row",
				detail: `byte-identical to row ${firstSeen}`,
			})
			continue
		}
		seenRowHashes.set(hash, rowNumber)

		const isEmpty = Object.values(record).every((v) => v.trim() === "")
		if (isEmpty) {
			flag({ rowNumber, companyId: null, severity: "rejected", kind: "empty_row", detail: "all fields blank" })
			continue
		}

		const id = record.id.trim()
		if (!id) {
			flag({ rowNumber, companyId: null, severity: "rejected", kind: "missing_id", detail: "id is blank" })
			continue
		}
		if (!/^c_\d{6}$/.test(id)) {
			flag({ rowNumber, companyId: id, severity: "warning", kind: "id_format", detail: `unexpected id format "${id}"` })
		}
		const duplicateOf = seenIds.get(id)
		if (duplicateOf !== undefined) {
			flag({
				rowNumber, companyId: id, severity: "rejected", kind: "duplicate_id_in_file",
				detail: `id already used on row ${duplicateOf}`,
			})
			continue
		}
		seenIds.set(id, rowNumber)

		if (knownIds.has(id)) {
			flag({
				rowNumber, companyId: id, severity: "warning", kind: "already_in_dump",
				detail: "id already present in page_*.json; upsert keeps a single row",
			})
		}

		// mojibake
		for (const field of ["name", "category", "city", "address"] as const) {
			const repaired = repairMojibake(record[field])
			if (repaired !== record[field]) {
				flag({
					rowNumber, companyId: id, severity: "repaired", kind: "mojibake",
					detail: `${field}: "${record[field]}" -> "${repaired}" (UTF-8 read as CP1251)`,
				})
				record[field] = repaired
			}
		}

		// shifted columns
		const shift = detectColumnShift(
			{
				category: cleanText(record.category),
				city: cleanText(record.city),
				address: cleanText(record.address),
			},
			cities,
			categories,
		)
		if (shift.shifted) {
			flag({
				rowNumber, companyId: id, severity: "repaired", kind: "shifted_columns",
				detail:
					`category="${record.category}" is a city and city="${record.city}" is an address; ` +
					"fields shifted left by one, category set to NULL",
			})
		}

		const name = cleanText(record.name)
		if (!name) {
			flag({ rowNumber, companyId: id, severity: "rejected", kind: "missing_name", detail: "name is blank" })
			continue
		}

		const city = normalizeCity(shift.city, cities)
		if (city.note) {
			flag({
				rowNumber, companyId: id,
				severity: city.value ? "repaired" : "warning",
				kind: "city", detail: city.note,
			})
		}
		const category = normalizeCategory(shift.category, categories)
		if (category.note && !shift.shifted) {
			flag({
				rowNumber, companyId: id,
				severity: category.value ? "repaired" : "warning",
				kind: "category", detail: category.note,
			})
		}
		const rating = normalizeRating(record.rating)
		if (rating.note) {
			flag({
				rowNumber, companyId: id,
				severity: rating.value === null ? "rejected" : "repaired",
				kind: "rating", detail: `${rating.note}${rating.value === null ? " -> stored as NULL" : ""}`,
			})
		}
		const reviews = normalizeReviewsCount(record.reviews_count)
		if (reviews.note) {
			flag({
				rowNumber, companyId: id,
				severity: reviews.value === null ? "rejected" : "repaired",
				kind: "reviews_count",
				detail: `${reviews.note}${reviews.value === null ? " -> stored as 0" : ""}`,
			})
		}
		const site = normalizeSite(record.site)
		if (site.note) {
			flag({
				rowNumber, companyId: id,
				severity: site.value === null ? "rejected" : "repaired",
				kind: "site", detail: `${site.note}${site.value === null ? " -> stored as NULL" : ""}`,
			})
		}
		const phone = normalizePhone(record.phone)
		if (phone.note) {
			flag({
				rowNumber, companyId: id,
				severity: phone.value === null ? "rejected" : "repaired",
				kind: "phone", detail: `${phone.note} -> stored as NULL`,
			})
		}
		if (rating.value === null && (reviews.value ?? 0) > 0) {
			flag({
				rowNumber, companyId: id, severity: "warning", kind: "reviews_without_rating",
				detail: `reviews_count=${reviews.value} but rating is empty`,
			})
		}

		prepared.push({
			rowNumber,
			id,
			name,
			name_key: normKey(name),
			category: category.value,
			city: city.value,
			city_key: normKey(city.value),
			address: cleanText(shift.address),
			rating: rating.value,
			reviews_count: reviews.value ?? 0,
			site: site.value,
			phone: phone.value,
		})
	}

	// natural-key duplicates against each other
	const byNaturalKey = new Map<string, Prepared>()
	const finalRows: Prepared[] = []
	for (const row of prepared) {
		const key = `${row.name_key}|${row.city_key}|${row.phone ?? ""}`

		// Same company as one already loaded from the JSON dump, but with a fresh
		// id. This is exactly the case companies_natural_key_idx is meant to catch;
		// upserting on the new id would violate that unique index, so the row is
		// rejected instead of aborting the whole load. Deterministic (compares
		// against the file-derived dump keys), so re-runs reject the same rows.
		const dumpId = dumpNaturalKeys.get(key)
		if (dumpId && dumpId !== row.id) {
			flag({
				rowNumber: row.rowNumber, companyId: row.id, severity: "rejected",
				kind: "duplicate_natural_key_existing",
				detail:
					`same name+city+phone as company ${dumpId} already loaded from the JSON ` +
					`dump (different id "${row.id}"); skipped to keep the natural key unique`,
			})
			continue
		}

		const existing = byNaturalKey.get(key)
		if (existing) {
			flag({
				rowNumber: row.rowNumber, companyId: row.id, severity: "rejected",
				kind: "duplicate_natural_key",
				detail: `same name+city+phone as ${existing.id} (row ${existing.rowNumber})`,
			})
			continue
		}
		byNaturalKey.set(key, row)
		finalRows.push(row)
	}

	// --- report ------------------------------------------------------------
	const byKind = anomalies.reduce<Record<string, number>>((acc, a) => {
		acc[a.kind] = (acc[a.kind] ?? 0) + 1
		return acc
	}, {})

	console.log("--- review.csv ---")
	console.log(`data rows            : ${rows.length}`)
	console.log(`staged               : ${staged.length}`)
	console.log(`accepted for upsert  : ${finalRows.length}`)
	console.log(`rejected rows        : ${anomalies.filter((a) => a.severity === "rejected").length}`)
	console.log(`repaired fields      : ${anomalies.filter((a) => a.severity === "repaired").length}`)
	console.log(`warnings             : ${anomalies.filter((a) => a.severity === "warning").length}`)
	console.log("--- anomalies by kind ---")
	for (const [kind, count] of Object.entries(byKind).sort((a, b) => b[1] - a[1])) {
		console.log(`  ${kind.padEnd(24)}: ${count}`)
	}

	await mkdir(path.resolve(process.cwd(), "reports"), { recursive: true })
	await writeFile(
		path.resolve(process.cwd(), "reports/anomalies-report.json"),
		`${JSON.stringify({ generatedAt: new Date().toISOString(), summary: byKind, anomalies }, null, 2)}\n`,
		"utf8",
	)
	console.log("\nfull list written to reports/anomalies-report.json")

	if (DRY_RUN) {
		console.log("dry-run: nothing written to Postgres")
		return
	}

	const { getPool, closePool } = await import("../lib/db.ts")
	const pool = await getPool()
	const client = await pool.connect()
	try {
		await client.query("BEGIN")
		await client.query("DELETE FROM companies_raw WHERE source_file = 'review.csv'")
		for (const { rowNumber, record } of staged) {
			await client.query(
				`INSERT INTO companies_raw
				 (row_number, source_file, id, name, category, city, address, rating, reviews_count, site, phone)
				 VALUES ($1,'review.csv',$2,$3,$4,$5,$6,$7,$8,$9,$10)
				 ON CONFLICT (row_number) DO NOTHING`,
				 [
					rowNumber, record.id, record.name, record.category, record.city,
					record.address, record.rating, record.reviews_count, record.site, record.phone,
				],
			)
		}
		await client.query("DELETE FROM load_rejects WHERE source_file = 'review.csv'")
		for (const a of anomalies) {
			await client.query(
				`INSERT INTO load_rejects (source_file, row_number, company_id, severity, kind, detail)
				 VALUES ('review.csv', $1, $2, $3, $4, $5)`,
				 [a.rowNumber, a.companyId, a.severity, a.kind, a.detail],
			)
		}
		for (const row of finalRows) {
			await client.query(UPSERT, [
				row.id, row.name, row.name_key, row.category, row.city, row.city_key,
				row.address, row.rating, row.reviews_count, row.site, row.phone,
			])
		}
		await client.query("COMMIT")
		const { rows: counted } = await client.query<{ count: string }>(
			"SELECT COUNT(*)::text AS count FROM companies",
		)
		console.log(`loaded. companies in db: ${counted[0]?.count}`)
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
