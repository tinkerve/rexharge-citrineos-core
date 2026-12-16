-- Run with station-snapshot.sql inside the same read-only staging rehearsal.
-- Review actual constraints for EVSE/plug addressing before reserving identifiers.
SELECT a.attrelid::regclass::text AS relation, a.attname AS column_name,
  format_type(a.atttypid,a.atttypmod) AS data_type, a.attnotnull AS required,
  pg_get_expr(d.adbin,d.adrelid) AS default_expression,
  ARRAY(SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c
    WHERE c.conrelid=a.attrelid AND a.attnum=ANY(c.conkey) ORDER BY c.conname) AS constraints,
  ARRAY(SELECT pg_get_indexdef(i.indexrelid) FROM pg_index i
    WHERE i.indrelid=a.attrelid AND i.indisunique AND a.attnum=ANY(i.indkey) ORDER BY i.indexrelid) AS unique_indexes
FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
WHERE a.attrelid IN ('"Evses"'::regclass,'"Connectors"'::regclass)
  AND a.attname IN ('id','tenantId','stationId','evseId','evseTypeId','connectorId','evseTypeConnectorId')
ORDER BY relation,column_name
