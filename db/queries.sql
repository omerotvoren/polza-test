-- Three required analytical queries.
-- Run: docker compose exec -T db psql -U polza -d polza -f /dev/stdin < db/queries.sql
-- or:  psql "$DATABASE_URL" -f db/queries.sql

\echo '== 1. Top-5 categories by number of companies =='
SELECT
    COALESCE(category, '(без категории)') AS category,
    COUNT(*)                             AS companies
FROM companies
GROUP BY 1
ORDER BY companies DESC, category
LIMIT 5;


\echo '== 2. Average rating by city, companies with 10+ reviews =='
-- Companies with rating IS NULL are excluded on purpose: 65 rows in the dump
-- have reviews_count > 0 but no rating, and averaging over them would silently
-- change the denominator. rated_companies makes that visible.
SELECT
    city,
    ROUND(AVG(rating), 2) AS avg_rating,
    COUNT(*)              AS rated_companies
FROM companies
WHERE reviews_count >= 10
  AND rating IS NOT NULL
  AND city IS NOT NULL
GROUP BY city
ORDER BY avg_rating DESC NULLS LAST, city;


\echo '== 3. Share of companies with a website, by category =='
SELECT
    COALESCE(category, '(без категории)')                       AS category,
    COUNT(*)                                                    AS companies,
    COUNT(site)                                                 AS with_site,
    ROUND(100.0 * COUNT(site) / NULLIF(COUNT(*), 0), 1)         AS with_site_pct
FROM companies
GROUP BY 1
ORDER BY with_site_pct DESC, companies DESC;


\echo '== bonus: data-quality snapshot =='
SELECT
    COUNT(*)                                        AS companies,
    COUNT(*) FILTER (WHERE rating IS NULL)          AS missing_rating,
    COUNT(*) FILTER (WHERE site IS NULL)            AS missing_site,
    COUNT(*) FILTER (WHERE phone IS NULL)           AS missing_phone,
    COUNT(*) FILTER (WHERE rating IS NULL AND reviews_count > 0) AS reviews_without_rating
FROM companies;
