-- Schema for the Polza Agency test task.
-- Design notes:
--   * `companies` keeps the source `id` as the primary key (it is stable in the
--     API dump: c_000001 ... c_001xxx).
--   * A second UNIQUE index on the *natural* key (name + city + phone) catches
--     rows that arrive with a fresh id but describe the same company.
--   * Normalized columns (`name_key`, `city_key`, `phone`) exist so the natural
--     key is case/format independent and so `/companies` search stays index-able.
--   * `companies_raw` is a text-only staging table: everything from review.csv
--     lands there first, untouched, and validation happens afterwards. That way a
--     dirty file can never abort the load.

CREATE EXTENSION IF NOT EXISTS pg_trgm;

DROP TABLE IF EXISTS load_rejects;
DROP TABLE IF EXISTS companies_raw;
DROP TABLE IF EXISTS companies;

CREATE TABLE companies (
    id              text PRIMARY KEY,
    name            text        NOT NULL,
    name_key        text        NOT NULL,
    category        text,
    city            text,
    city_key        text        NOT NULL DEFAULT '',
    address         text,
    rating          numeric(2,1) CHECK (rating >= 1 AND rating <= 5),
    reviews_count   integer     NOT NULL DEFAULT 0 CHECK (reviews_count >= 0),
    site            text,
    phone           text,          -- normalized to +7XXXXXXXXXX
    source          text        NOT NULL,
    first_seen_at   timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT companies_site_is_url CHECK (site IS NULL OR site ~ '^https?://'),
    CONSTRAINT companies_phone_format CHECK (phone IS NULL OR phone ~ '^\+7[0-9]{10}$')
);

-- Natural key: same name + same city + same phone == same company.
-- COALESCE keeps NULL phones from silently bypassing the constraint.
CREATE UNIQUE INDEX companies_natural_key_idx
    ON companies (name_key, city_key, COALESCE(phone, ''));

CREATE INDEX companies_city_idx           ON companies (city);
CREATE INDEX companies_category_idx       ON companies (category);
CREATE INDEX companies_rating_idx         ON companies (rating);
CREATE INDEX companies_reviews_count_idx  ON companies (reviews_count);
-- Trigram index: makes the ILIKE '%query%' search on /companies use an index
-- instead of a full scan.
CREATE INDEX companies_name_trgm_idx      ON companies USING gin (name gin_trgm_ops);

-- Staging table for review.csv: every column is text, nothing is validated.
CREATE TABLE companies_raw (
    row_number    integer PRIMARY KEY,
    source_file   text NOT NULL,
    id            text,
    name          text,
    category      text,
    city          text,
    address       text,
    rating        text,
    reviews_count text,
    site          text,
    phone         text,
    loaded_at     timestamptz NOT NULL DEFAULT now()
);

-- Every row/field we refused to trust, with the reason. This table is the
-- source of ANOMALIES.md.
CREATE TABLE load_rejects (
    id           bigserial PRIMARY KEY,
    source_file  text NOT NULL,
    row_number   integer,
    company_id   text,
    severity     text NOT NULL CHECK (severity IN ('rejected', 'repaired', 'warning')),
    kind         text NOT NULL,
    detail       text,
    raw_row      jsonb,
    created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX load_rejects_kind_idx ON load_rejects (kind);
CREATE INDEX load_rejects_severity_idx ON load_rejects (severity);
