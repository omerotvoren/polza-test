/**
 * Task 2: /companies — server-rendered table with search by name and a city
 * filter. All data access happens in this Server Component: the browser never
 * sees DATABASE_URL, and every value goes into the query as a bound parameter
 * ($1, $2, ...), so a search string like `'; DROP TABLE companies; --` is just
 * text.
 */

import Link from "next/link"
import { query } from "@/lib/db"

export const dynamic = "force-dynamic"

const PAGE_SIZE = 50

type Company = {
	id: string
	name: string
	category: string | null
	city: string | null
	address: string | null
	rating: string | null
	reviews_count: number
	site: string | null
	phone: string | null
	total_count: string
}

type SearchParams = { q?: string; city?: string; page?: string }

async function getCities(): Promise<string[]> {
	const rows = await query<{ city: string }>(
		"SELECT city FROM companies WHERE city IS NOT NULL GROUP BY city ORDER BY city",
	)
	return rows.map((row) => row.city)
}

async function getCompanies(
	search: string,
	city: string,
	page: number,
): Promise<{ rows: Company[]; total: number }> {
	// COUNT(*) OVER () gives the filtered total in the same round trip.
	const rows = await query<Company>(
		`SELECT id, name, category, city, address, rating, reviews_count, site, phone,
		        COUNT(*) OVER ()::text AS total_count
		   FROM companies
		  WHERE ($1 = '' OR name ILIKE '%' || $1 || '%')
		    AND ($2 = '' OR city = $2)
		  ORDER BY reviews_count DESC, name
		  LIMIT $3 OFFSET $4`,
		[search, city, PAGE_SIZE, (page - 1) * PAGE_SIZE],
	)
	return { rows, total: rows.length > 0 ? Number(rows[0]!.total_count) : 0 }
}

function buildHref(params: SearchParams, page: number): string {
	const next = new URLSearchParams()
	if (params.q) next.set("q", params.q)
	if (params.city) next.set("city", params.city)
	if (page > 1) next.set("page", String(page))
	const qs = next.toString()
	return qs ? `/companies?${qs}` : "/companies"
}

export default async function CompaniesPage({
	searchParams,
}: {
	searchParams: Promise<SearchParams>
}) {
	const params = await searchParams
	const search = (params.q ?? "").trim()
	const city = (params.city ?? "").trim()
	const page = Math.max(1, Number.parseInt(params.page ?? "1", 10) || 1)

	const [cities, { rows, total }] = await Promise.all([
		getCities(),
		getCompanies(search, city, page),
	])
	const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE))

	return (
		<main>
			<h1>Компании</h1>
			<p className="subtitle">
				{total.toLocaleString("ru-RU")} записей
				{search ? ` · поиск: “${search}”` : ""}
				{city ? ` · город: ${city}` : ""}
			</p>

			{/* GET form: filters live in the URL, so results are shareable and
			    the page stays fully server-rendered without client JS. */}
			<form action="/companies" method="get">
				<input
					type="search"
					name="q"
					defaultValue={search}
					placeholder="Поиск по названию…"
					aria-label="Поиск по названию"
				/>
				<select name="city" defaultValue={city} aria-label="Город">
					<option value="">Все города</option>
					{cities.map((option) => (
						<option key={option} value={option}>
							{option}
						</option>
					))}
				</select>
				<button type="submit">Найти</button>
				{(search || city) && (
					<Link className="reset" href="/companies">
						Сбросить
					</Link>
				)}
			</form>

			{rows.length === 0 ? (
				<p className="empty">Ничего не найдено</p>
			) : (
				<table>
					<thead>
						<tr>
							<th>Название</th>
							<th>Категория</th>
							<th>Город</th>
							<th>Адрес</th>
							<th>Рейтинг</th>
							<th>Отзывы</th>
							<th>Сайт</th>
							<th>Телефон</th>
						</tr>
					</thead>
					<tbody>
						{rows.map((company) => (
							<tr key={company.id}>
								<td>{company.name}</td>
								<td>{company.category ?? <span className="muted">—</span>}</td>
								<td>{company.city ?? <span className="muted">—</span>}</td>
								<td>{company.address ?? <span className="muted">—</span>}</td>
								<td className="num">{company.rating ?? <span className="muted">—</span>}</td>
								<td className="num">{company.reviews_count}</td>
								<td>
									{company.site ? (
										<a href={company.site} target="_blank" rel="noreferrer noopener">
											{company.site.replace(/^https?:\/\//, "")}
										</a>
									) : (
										<span className="muted">—</span>
									)}
								</td>
								<td>{company.phone ?? <span className="muted">—</span>}</td>
							</tr>
						))}
					</tbody>
				</table>
			)}

			{lastPage > 1 && (
				<div className="pagination">
					{page > 1 && <Link href={buildHref(params, page - 1)}>← Назад</Link>}
					<span className="muted">
						Страница {page} из {lastPage}
					</span>
					{page < lastPage && <Link href={buildHref(params, page + 1)}>Вперёд →</Link>}
				</div>
			)}
		</main>
	)
}
