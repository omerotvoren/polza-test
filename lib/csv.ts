/**
 * Minimal RFC 4180 CSV parser (no dependency, handles quoted fields, embedded
 * commas, CRLF, and doubled quotes). Returns raw strings only — validation is
 * the loader's job.
 */

export type CsvRow = { rowNumber: number; values: string[] }

export function parseCsv(input: string): { header: string[]; rows: CsvRow[] } {
	const text = input.replace(/^\uFEFF/, "") // strip BOM if present
	const records: string[][] = []
	let field = ""
	let record: string[] = []
	let inQuotes = false

	for (let i = 0; i < text.length; i++) {
		const char = text[i]
		if (inQuotes) {
			if (char === '"') {
				if (text[i + 1] === '"') {
					field += '"'
					i++
				} else {
					inQuotes = false
				}
			} else {
				field += char
			}
			continue
		}
		if (char === '"') {
			inQuotes = true
		} else if (char === ",") {
			record.push(field)
			field = ""
		} else if (char === "\n" || char === "\r") {
			if (char === "\r" && text[i + 1] === "\n") i++
			record.push(field)
			records.push(record)
			record = []
			field = ""
		} else {
			field += char
		}
	}
	if (field !== "" || record.length > 0) {
		record.push(field)
		records.push(record)
	}

	const [header = [], ...body] = records
	const rows: CsvRow[] = body
		// A completely empty trailing line is a file artifact, not a data row.
		.filter((values) => !(values.length === 1 && values[0] === ""))
		.map((values, index) => ({ rowNumber: index + 2, values })) // +2: 1-based + header
	return { header: header.map((h) => h.trim()), rows }
}
