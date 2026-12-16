-- Bind tenant ID ($1) and station ID ($2). Run in a read-only transaction.
-- Include the entire location so that an unrelated outlet cannot disappear silently.
WITH target AS (
  SELECT s.id, s."tenantId", s."locationId", s.protocol
  FROM "ChargingStations" s JOIN "Locations" l ON l.id=s."locationId" AND l."tenantId"=s."tenantId"
  WHERE s."tenantId"=$1 AND s.id=$2
), stations AS (
  SELECT s.* FROM "ChargingStations" s JOIN target t USING ("tenantId","locationId")
), outlets AS (
  SELECT c."stationId", c.id AS "connectorRow", c."connectorId" AS "physicalNumber",
    c."evseTypeConnectorId", c."evseId" AS "evseRow",
    CASE WHEN e.id IS NOT NULL THEN s.id || '::' || e.id END AS uid,
    e."evseId" AS "publicId", e."evseTypeId", e.removed, c.type, c.format, c."powerType",
    c."maximumVoltage", c."maximumAmperage", c."maximumPowerWatts",
    ARRAY(SELECT f.id FROM "Tariffs" f WHERE f."tenantId"=c."tenantId" AND f."connectorId"=c.id ORDER BY f.id) AS tariffs
  FROM stations s JOIN "Connectors" c ON c."tenantId"=s."tenantId" AND c."stationId"=s.id
  LEFT JOIN "Evses" e ON e.id=c."evseId" AND e."tenantId"=c."tenantId" AND e."stationId"=s.id
), evses AS (
  SELECT e."stationId",e.id,e."evseTypeId",e."evseId" AS "publicId",e.removed
  FROM stations s JOIN "Evses" e ON e."tenantId"=s."tenantId" AND e."stationId"=s.id
), history AS (
  SELECT x.id,x."connectorId",x."evseId",x."locationId",x."isActive",
    (x."isActive" IS DISTINCT FROM false OR x."endTime" IS NULL OR
      (x."stoppedReason" IS DISTINCT FROM 'EVDisconnected' AND x."customData"->>'unplugTime' IS NULL)) AS unfinished,
    NOT EXISTS (SELECT FROM outlets c WHERE c."connectorRow"=x."connectorId" AND c."stationId"=t.id) AS "unknownOutlet",
    (SELECT jsonb_agg(jsonb_build_object('id',r."cdrId",'location',r."cdrData"#>>'{cdr_location,id}',
      'uid',r."cdrData"#>>'{cdr_location,evse_uid}','connector',r."cdrData"#>>'{cdr_location,connector_id}')
      ORDER BY r."cdrId") FROM "CdrRecords" r WHERE r."transactionId"=x.id) AS cdrs
  FROM "Transactions" x JOIN target t ON x."tenantId"=t."tenantId" AND x."stationId"=t.id
), partners AS (
  SELECT p.id,p."countryCode",p."partyId",EXISTS (
    SELECT FROM "TenantPartnerLocations" a WHERE a."tenantPartnerId"=p.id AND a."locationId"=t."locationId"
  ) AS assigned, EXISTS (
    SELECT FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p."partnerProfileOCPI"::jsonb->'endpoints')='array'
      THEN p."partnerProfileOCPI"::jsonb->'endpoints' ELSE '[]'::jsonb END) ep
    WHERE ep->>'identifier'='locations_RECEIVER' AND nullif(ep->>'url','') IS NOT NULL
  ) AS "hasReceiver"
  FROM "TenantPartners" p JOIN target t ON p."tenantId"=t."tenantId"
)
SELECT to_jsonb(t) AS station,
  EXISTS (SELECT FROM "StationCommandHolds" h WHERE h."tenantId"=t."tenantId" AND h."stationId"=t.id) AS "pendingCommand",
  EXISTS (SELECT FROM "StationConnectorDiscoveries" d WHERE d."tenantId"=t."tenantId" AND d."stationId"=t.id) AS "pendingDiscovery",
  coalesce((SELECT jsonb_agg(e ORDER BY e."stationId",e.id) FROM evses e),'[]') AS evses,
  coalesce((SELECT jsonb_agg(o ORDER BY o."stationId",o."physicalNumber",o."connectorRow") FROM outlets o),'[]') AS outlets,
  coalesce((SELECT jsonb_agg(h ORDER BY h.id) FROM history h),'[]') AS history,
  coalesce((SELECT jsonb_agg(p ORDER BY p.id) FROM partners p),'[]') AS partners
FROM target t
