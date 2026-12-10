-- Input for populated databases: an explicitly reviewed JSON array supplied in
-- smv.mural_timestamp_mapping on the migration connection.
-- Each object has table_name, column_name, row_id, original_value, and utc_instant.
-- original_value: YYYY-MM-DDTHH:MM:SS.mmm (stored wall time, no zone).
-- utc_instant:    YYYY-MM-DDTHH:MM:SS.mmmZ (approved UTC instant).
-- Empty databases need no setting. Never reuse a mapping across databases.
BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL DateStyle = 'ISO, YMD';
LOCK TABLE public."GameSession", public."MuralPost", public."MuralReaction"
  IN ACCESS EXCLUSIVE MODE;

CREATE TEMP TABLE mural_timestamp_mapping (
  table_name text NOT NULL,
  column_name text NOT NULL,
  row_id uuid NOT NULL,
  original_value timestamp(3) NOT NULL,
  converted_value timestamptz(3) NOT NULL,
  PRIMARY KEY (table_name, column_name, row_id)
) ON COMMIT DROP;

DO $validate$
DECLARE
  mapping jsonb := COALESCE(
    NULLIF(current_setting('smv.mural_timestamp_mapping', true), ''),
    '[]'
  )::jsonb;
BEGIN
  IF jsonb_typeof(mapping) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Mural timestamp mapping must be a JSON array';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(mapping) AS entries(entry)
    WHERE jsonb_typeof(entry) IS DISTINCT FROM 'object'
       OR jsonb_typeof(entry->'table_name') IS DISTINCT FROM 'string'
       OR jsonb_typeof(entry->'column_name') IS DISTINCT FROM 'string'
       OR jsonb_typeof(entry->'row_id') IS DISTINCT FROM 'string'
       OR jsonb_typeof(entry->'original_value') IS DISTINCT FROM 'string'
       OR jsonb_typeof(entry->'utc_instant') IS DISTINCT FROM 'string'
       OR (entry->>'original_value') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9][.][0-9]{3}$'
       OR (entry->>'utc_instant') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9][.][0-9]{3}Z$'
  ) THEN
    RAISE EXCEPTION 'Mural timestamp mapping contains an invalid entry';
  END IF;

  INSERT INTO pg_temp.mural_timestamp_mapping
    (table_name, column_name, row_id, original_value, converted_value)
  SELECT table_name, column_name, row_id, original_value::timestamp(3),
         left(utc_instant, -1)::timestamp(3) AT TIME ZONE 'UTC'
  FROM jsonb_to_recordset(mapping) AS entries(
    table_name text, column_name text, row_id uuid,
    original_value text, utc_instant text
  );

  IF EXISTS (
    WITH stored AS (
      SELECT 'GameSession' AS table_name, stamps.column_name, session.id AS row_id, stamps.value
      FROM public."GameSession" AS session
      CROSS JOIN LATERAL (VALUES
        ('muralOpenedAt', session."muralOpenedAt"),
        ('muralClosesAt', session."muralClosesAt")
      ) AS stamps(column_name, value)
      WHERE stamps.value IS NOT NULL

      UNION ALL

      SELECT 'MuralPost', stamps.column_name, post.id, stamps.value
      FROM public."MuralPost" AS post
      CROSS JOIN LATERAL (VALUES
        ('createdAt', post."createdAt"),
        ('updatedAt', post."updatedAt"),
        ('deletedAt', post."deletedAt")
      ) AS stamps(column_name, value)
      WHERE stamps.value IS NOT NULL

      UNION ALL

      SELECT 'MuralReaction', stamps.column_name, reaction.id, stamps.value
      FROM public."MuralReaction" AS reaction
      CROSS JOIN LATERAL (VALUES
        ('createdAt', reaction."createdAt"),
        ('updatedAt', reaction."updatedAt")
      ) AS stamps(column_name, value)
      WHERE stamps.value IS NOT NULL
    )
    SELECT 1
    FROM stored
    FULL JOIN pg_temp.mural_timestamp_mapping AS reviewed
      USING (table_name, column_name, row_id)
    WHERE stored.value IS DISTINCT FROM reviewed.original_value
  ) THEN
    RAISE EXCEPTION 'Mural timestamp mapping must match every non-NULL stored value exactly';
  END IF;
END;
$validate$;

CREATE FUNCTION pg_temp.mural_reviewed_instant(
  source_table text, source_column text, source_id uuid, source_value timestamp
) RETURNS timestamptz
LANGUAGE sql STABLE STRICT
AS $lookup$
  SELECT reviewed.converted_value
  FROM pg_temp.mural_timestamp_mapping AS reviewed
  WHERE reviewed.table_name = source_table
    AND reviewed.column_name = source_column
    AND reviewed.row_id = source_id
    AND reviewed.original_value = source_value
$lookup$;

-- The original defaults are dropped before ALTER TYPE so PostgreSQL never casts
-- a legacy default implicitly. Recreate the same expressions on the new types.
ALTER TABLE public."MuralPost" ALTER COLUMN "createdAt" DROP DEFAULT;
ALTER TABLE public."MuralReaction" ALTER COLUMN "createdAt" DROP DEFAULT;

ALTER TABLE public."GameSession"
  ALTER COLUMN "muralOpenedAt" TYPE timestamptz(3)
    USING pg_temp.mural_reviewed_instant('GameSession', 'muralOpenedAt', id, "muralOpenedAt"),
  ALTER COLUMN "muralClosesAt" TYPE timestamptz(3)
    USING pg_temp.mural_reviewed_instant('GameSession', 'muralClosesAt', id, "muralClosesAt");

ALTER TABLE public."MuralPost"
  ALTER COLUMN "createdAt" TYPE timestamptz(3)
    USING pg_temp.mural_reviewed_instant('MuralPost', 'createdAt', id, "createdAt"),
  ALTER COLUMN "updatedAt" TYPE timestamptz(3)
    USING pg_temp.mural_reviewed_instant('MuralPost', 'updatedAt', id, "updatedAt"),
  ALTER COLUMN "deletedAt" TYPE timestamptz(3)
    USING pg_temp.mural_reviewed_instant('MuralPost', 'deletedAt', id, "deletedAt");

ALTER TABLE public."MuralReaction"
  ALTER COLUMN "createdAt" TYPE timestamptz(3)
    USING pg_temp.mural_reviewed_instant('MuralReaction', 'createdAt', id, "createdAt"),
  ALTER COLUMN "updatedAt" TYPE timestamptz(3)
    USING pg_temp.mural_reviewed_instant('MuralReaction', 'updatedAt', id, "updatedAt");

ALTER TABLE public."MuralPost" ALTER COLUMN "createdAt" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE public."MuralReaction" ALTER COLUMN "createdAt" SET DEFAULT CURRENT_TIMESTAMP;

DROP FUNCTION pg_temp.mural_reviewed_instant(text, text, uuid, timestamp);
COMMIT;
