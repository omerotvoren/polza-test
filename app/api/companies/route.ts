/**
 * Optional JSON endpoint over the same data (handy for smoke-testing the DB
 * layer with curl without opening a browser).
 *   curl "http://localhost:3000/api/companies?q=Медиа&city=Москва&limit=5"
 */

import { NextResponse } from "next/server"
import { query } from "@/lib/db"

export const dynamic = "force-dynamic"

export async function GET(request: Request): Promise<NextResponse> {
	const url = new URL(request.url)
	const search = (url.searchParams.get("q") ?? "").trim()
	const city = (url.searchParams.get("city") ?? "").trim()
	const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") ?? 50)))

	try {
		const rows = await query(
			`SELECT id, name, category, city, address, rating, reviews_count, site, phone
			   FROM companies
			  WHERE ($1 = '' OR name ILIKE '%' || $1 || '%')
			    AND ($2 = '' OR city = $2)
			  ORDER BY reviews_count DESC, name
			  LIMIT $3`,
			[search, city, limit],
		)
		return NextResponse.json({ count: rows.length, items: rows })
	} catch (error) {
		console.error(error)
		return NextResponse.json({ error: "query failed" }, { status: 500 })
	}
}
