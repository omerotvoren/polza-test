/**
 * Shared normalization + repair helpers.
 * Used by both loaders and by the /companies page, so that data written by
 * `load:companies` and `load:reviews` is directly comparable.
 */

// ---------------------------------------------------------------------------
// CP1251 <-> Unicode, used to repair mojibake like "РњРѕСЃРєРІР°" -> "Москва"
// (UTF-8 bytes that were mistakenly decoded as CP1251 somewhere upstream).
// ---------------------------------------------------------------------------

const CP1251_TO_UNICODE: Record<number, number> = (() => {
	const map: Record<number, number> = {}
	for (let b = 0xc0; b <= 0xff; b++) map[b] = 0x0410 + (b - 0xc0)
	Object.assign(map, {
		0x80: 0x0402, 0x81: 0x0403, 0x82: 0x201a, 0x83: 0x0453, 0x84: 0x201e,
		0x85: 0x2026, 0x86: 0x2020, 0x87: 0x2021, 0x88: 0x20ac, 0x89: 0x2030,
		0x8a: 0x0409, 0x8b: 0x2039, 0x8c: 0x040a, 0x8d: 0x040c, 0x8e: 0x040b,
		0x8f: 0x040f, 0x90: 0x0452, 0x91: 0x2018, 0x92: 0x2019, 0x93: 0x201c,
		0x94: 0x201d, 0x95: 0x2022, 0x96: 0x2013, 0x97: 0x2014, 0x99: 0x2122,
		0x9a: 0x0459, 0x9b: 0x203a, 0x9c: 0x045a, 0x9d: 0x045c, 0x9e: 0x045b,
		0x9f: 0x045f, 0xa0: 0x00a0, 0xa1: 0x040e, 0xa2: 0x045e, 0xa3: 0x0408,
		0xa4: 0x00a4, 0xa5: 0x0490, 0xa6: 0x00a6, 0xa7: 0x00a7, 0xa8: 0x0401,
		0xa9: 0x00a9, 0xaa: 0x0404, 0xab: 0x00ab, 0xac: 0x00ac, 0xad: 0x00ad,
		0xae: 0x00ae, 0xaf: 0x0407, 0xb0: 0x00b0, 0xb1: 0x00b1, 0xb2: 0x0406,
		0xb3: 0x0456, 0xb4: 0x0491, 0xb5: 0x00b5, 0xb6: 0x00b6, 0xb7: 0x00b7,
		0xb8: 0x0451, 0xb9: 0x2116, 0xba: 0x0454, 0xbb: 0x00bb, 0xbc: 0x0458,
		0xbd: 0x0405, 0xbe: 0x0455, 0xbf: 0x0457,
	})
	return map
})()

const UNICODE_TO_CP1251 = new Map<number, number>()
for (const [byte, code] of Object.entries(CP1251_TO_UNICODE)) {
	UNICODE_TO_CP1251.set(code, Number(byte))
}

const CYRILLIC = /[\u0400-\u04FF]/

/**
 * Tries to undo a CP1251/UTF-8 mixup. Returns the original string when the
 * repair does not produce valid UTF-8 (i.e. the string was fine already).
 */
export function repairMojibake(input: string): string {
	if (!input || !CYRILLIC.test(input)) return input
	const bytes: number[] = []
	for (const char of input) {
		const code = char.codePointAt(0)!
		if (code < 0x80) {
			bytes.push(code)
			continue
		}
		const byte = UNICODE_TO_CP1251.get(code)
		if (byte === undefined) return input
		bytes.push(byte)
	}
	try {
		const decoded = new TextDecoder("utf-8", { fatal: true }).decode(
			new Uint8Array(bytes),
		)
		// Only accept a repair that still looks like Cyrillic text.
		if (!CYRILLIC.test(decoded) || decoded.includes("\uFFFD")) return input
		return decoded
	} catch {
		return input
	}
}

export function cleanText(value: string | null | undefined): string | null {
	if (value === null || value === undefined) return null
	const repaired = repairMojibake(String(value))
		.replace(/\u00a0/g, " ")
		.replace(/\s+/g, " ")
		.trim()
	return repaired === "" ? null : repaired
}

/** Case/spacing-insensitive key used for deduplication. */
export function normKey(value: string | null): string {
	return (value ?? "").toLocaleLowerCase("ru-RU").replace(/[«»"'`]/g, "").replace(/\s+/g, " ").trim()
}

const CITY_ALIASES: Record<string, string> = {
	moscow: "Москва",
	msk: "Москва",
	"saint petersburg": "Санкт-Петербург",
	"sankt-peterburg": "Санкт-Петербург",
	spb: "Санкт-Петербург",
	"санкат-петербург": "Санкт-Петербург", // typo present in review.csv
	"санкт петербург": "Санкт-Петербург",
	питер: "Санкт-Петербург",
}

/**
 * Canonicalizes a city against the list of cities already known from the API
 * dump, so "москва", "Москва ", "Moscow" and "РњРѕСЃРєРІР°" all collapse to one value.
 */
export function normalizeCity(
	raw: string | null | undefined,
	knownCities: Map<string, string> = new Map(),
): { value: string | null; note?: string } {
	const cleaned = cleanText(raw)
	if (!cleaned) return { value: null, note: "empty city" }
	const key = normKey(cleaned)
	const alias = CITY_ALIASES[key]
	if (alias) {
		return { value: alias, note: cleaned === alias ? undefined : `city "${cleaned}" -> "${alias}"` }
	}
	const known = knownCities.get(key)
	if (known) {
		return { value: known, note: cleaned === known ? undefined : `city "${cleaned}" -> "${known}"` }
	}
	return { value: cleaned, note: `unknown city "${cleaned}"` }
}

export function normalizeCategory(
	raw: string | null | undefined,
	knownCategories: Map<string, string> = new Map(),
): { value: string | null; note?: string } {
	const cleaned = cleanText(raw)
	if (!cleaned) return { value: null, note: "empty category" }
	const known = knownCategories.get(normKey(cleaned))
	if (known) {
		return { value: known, note: cleaned === known ? undefined : `category "${cleaned}" -> "${known}"` }
	}
	return { value: cleaned, note: `unknown category "${cleaned}"` }
}

export function normalizeRating(raw: unknown): { value: number | null; note?: string } {
	if (raw === null || raw === undefined || raw === "") return { value: null }
	const text = String(raw).trim().replace(",", ".")
	if (/^(n\/a|na|нет|-|—)$/i.test(text)) return { value: null, note: `rating placeholder "${raw}"` }
	const num = Number(text)
	if (!Number.isFinite(num)) return { value: null, note: `rating not numeric "${raw}"` }
	if (num < 1 || num > 5) return { value: null, note: `rating out of range "${raw}"` }
	const rounded = Math.round(num * 10) / 10
	// Only report a change when the *value* changed ("4,5" -> 4.5), not when the
	// formatting differs ("4.0" -> 4), otherwise the anomaly log is pure noise.
	const valueChanged = String(raw).trim() !== text || num !== rounded
	return {
		value: rounded,
		note: valueChanged ? `rating "${raw}" -> ${rounded}` : undefined,
	}
}

export function normalizeReviewsCount(raw: unknown): { value: number | null; note?: string } {
	if (raw === null || raw === undefined || raw === "") return { value: null, note: "reviews_count empty" }
	const text = String(raw).trim()
	const num = Number(text)
	if (!Number.isFinite(num)) return { value: null, note: `reviews_count not numeric "${raw}"` }
	if (num < 0) return { value: null, note: `reviews_count negative "${raw}"` }
	if (!Number.isInteger(num)) return { value: null, note: `reviews_count not an integer "${raw}"` }
	return { value: num }
}

/** Returns +7XXXXXXXXXX or null. */
export function normalizePhone(raw: unknown): { value: string | null; note?: string } {
	if (raw === null || raw === undefined || raw === "") return { value: null }
	const text = String(raw)
	if (/[a-zA-Zа-яА-Я]/.test(text)) return { value: null, note: `phone contains letters "${raw}"` }
	let digits = text.replace(/\D/g, "")
	if (digits.length === 11 && digits.startsWith("8")) digits = `7${digits.slice(1)}`
	if (digits.length === 10) digits = `7${digits}`
	if (digits.length !== 11 || !digits.startsWith("7")) {
		return { value: null, note: `phone not an 11-digit RU number "${raw}"` }
	}
		return { value: "+" + digits }
}

export function normalizeSite(raw: unknown): { value: string | null; note?: string } {
	if (raw === null || raw === undefined || raw === "") return { value: null }
	let text = String(raw).trim().toLowerCase()
	if (!text) return { value: null }
	if (/[а-яё]/i.test(text)) return { value: null, note: `site is free text "${raw}"` }
	let note: string | undefined
	const typo = text.match(/^(htp|htps|ttp|http?s?):\/\//)
	if (typo && !/^https?:\/\//.test(text)) {
		text = text.replace(/^[a-z]+:\/\//, "http://")
		note = `site scheme repaired "${raw}" -> "${text}"`
	}
	if (!/^https?:\/\//.test(text)) {
		if (/^[a-z0-9.-]+\.[a-z]{2,}(\/.*)?$/.test(text)) {
			text = "http://" + text
			note = `site scheme added "${raw}" -> "${text}"`
		} else {
			return { value: null, note: `site not a URL "${raw}"` }
		}
	}
	try {
		const url = new URL(text)
		url.hostname = url.hostname.replace(/^www\./, "")
		const normalized = `${url.protocol}//${url.hostname}${url.pathname === "/" ? "" : url.pathname}`
		return { value: normalized, note }
	} catch {
		return { value: null, note: `site not parseable "${raw}"` }
	}
}

const ADDRESS_START = /^(ул\.|улица|пр-т|пр\.|проспект|пер\.|переулок|ш\.|шоссе|наб\.|бул|б-р|д\.)/i

/**
 * review.csv contains at least one row where every field after `name` is
 * shifted left by one (category holds a city, city holds an address).
 * We detect that using the vocabularies learned from the JSON dump.
 */
export function detectColumnShift(
	row: { category: string | null; city: string | null; address: string | null },
	knownCities: Map<string, string>,
	knownCategories: Map<string, string>,
): { shifted: boolean; category: string | null; city: string | null; address: string | null } {
	const categoryIsCity =
		!!row.category && knownCities.has(normKey(row.category)) && !knownCategories.has(normKey(row.category))
	const cityIsAddress = !!row.city && ADDRESS_START.test(row.city)
	if (categoryIsCity && cityIsAddress) {
		return { shifted: true, category: null, city: row.category, address: row.city }
	}
	return { shifted: false, category: row.category, city: row.city, address: row.address }
}
