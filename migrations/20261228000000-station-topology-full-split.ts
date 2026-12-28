// SPDX-FileCopyrightText: 2026 Contributors to the CitrineOS Project
//
// SPDX-License-Identifier: Apache-2.0
import { QueryInterface } from 'sequelize';

// The first connector may leave its EVSE only in a full split: the new mode is
// Simultaneous, the old EVSE held more than one connector, and it is now empty
// and marked removed.
const fullSplit = `
              AND NOT (charging_mode IS NOT DISTINCT FROM 'SIMULTANEOUS'
                AND (SELECT count(*) FROM jsonb_array_elements(preview#>'{before,connectors}') shared
                  WHERE shared->>2=old->>2)>1
                AND EXISTS (SELECT FROM "Evses" e WHERE e.id=(old->>2)::integer AND e.removed IS TRUE)
                AND NOT EXISTS (SELECT FROM "Connectors" remaining WHERE remaining."evseId"=(old->>2)::integer))`;

// Without an exception this is exactly the function created by
// 20261215000003-station-topology-guards. The down migration depends on that.
const checkStationTopology = (exception: string) => `
        CREATE OR REPLACE FUNCTION check_station_topology(tenant_id integer, station_id text, charging_mode text)
        RETURNS SETOF "ChargingStations" LANGUAGE plpgsql VOLATILE AS $body$
        DECLARE outlets integer; groups integer; preview jsonb; first_connector integer;
        BEGIN
          preview := nullif(current_setting('citrine.topology_preview',true),'')::jsonb;
          IF (preview->>'tenant')::integer IS DISTINCT FROM tenant_id OR preview->>'station' IS DISTINCT FROM station_id THEN
            RAISE EXCEPTION 'A station preview guard is required in this transaction';
          END IF;
          IF NOT EXISTS (SELECT FROM "ChargingStations" s WHERE s.id=station_id AND s."tenantId"=tenant_id
            AND (s."locationId" IS NULL OR EXISTS (SELECT FROM "Locations" l WHERE l.id=s."locationId" AND l."tenantId"=tenant_id))) THEN
            RAISE EXCEPTION 'Station or location outside tenant scope';
          END IF;
          IF EXISTS (SELECT FROM jsonb_array_elements(coalesce(nullif(preview#>'{before,connectors}','null'::jsonb),'[]')) c
            WHERE NOT EXISTS (SELECT FROM "Connectors" now WHERE now.id=(c->>0)::integer AND
              now."stationId"=station_id AND now."tenantId"=tenant_id AND now."connectorId"=(c->>1)::integer)) THEN
            RAISE EXCEPTION 'Existing connector identity changed';
          END IF;
          IF preview#>>'{before,protocol}'='ocpp2.0.1' AND EXISTS (
            SELECT FROM jsonb_array_elements(coalesce(nullif(preview#>'{before,connectors}','null'::jsonb),'[]')) old
            JOIN jsonb_array_elements(coalesce(nullif(preview#>'{before,evses}','null'::jsonb),'[]')) old_evse ON old_evse->>0=old->>2
            JOIN "Connectors" c ON c.id=(old->>0)::integer JOIN "Evses" e ON e.id=c."evseId"
            WHERE (old_evse->>1)::integer IS DISTINCT FROM e."evseTypeId" OR
                  (old->>3)::integer IS DISTINCT FROM c."evseTypeConnectorId"
          ) THEN RAISE EXCEPTION 'Existing OCPP 2.0.1 physical address changed'; END IF;
          SELECT (c->>0)::integer INTO first_connector FROM
            jsonb_array_elements(coalesce(nullif(preview#>'{before,connectors}','null'::jsonb),'[]')) c
            WHERE c->>2 IS NOT NULL ORDER BY (c->>1)::integer LIMIT 1;
          IF NOT EXISTS (SELECT FROM "ChargingStations" s WHERE s.id=station_id AND s."tenantId"=tenant_id
            AND (s."locationId" IS NULL OR EXISTS (SELECT FROM "Locations" l WHERE l.id=s."locationId" AND l."tenantId"=tenant_id))) THEN
            RAISE EXCEPTION 'Station or location outside tenant scope';
          END IF;
          IF EXISTS (SELECT FROM jsonb_array_elements(coalesce(nullif(preview#>'{before,connectors}','null'::jsonb),'[]')) old
            JOIN "Connectors" c ON c.id=(old->>0)::integer WHERE c.id=first_connector AND c."evseId" IS DISTINCT FROM (old->>2)::integer${exception}) THEN
            RAISE EXCEPTION 'First outlet must retain its EVSE UID';
          END IF;
          IF EXISTS (SELECT FROM jsonb_array_elements(coalesce(nullif(preview#>'{before,evses}','null'::jsonb),'[]')) old
            WHERE NOT EXISTS (SELECT FROM "Evses" e WHERE e.id=(old->>0)::integer AND e."stationId"=station_id
              AND e."tenantId"=tenant_id AND e."evseId" IS NOT DISTINCT FROM old->>2)) THEN
            RAISE EXCEPTION 'Historical EVSE identity changed';
          END IF;
          -- Concurrent station saves may allocate the same public ID. Serialize the
          -- final collision check in a different advisory-lock namespace from station locks.
          PERFORM pg_advisory_xact_lock(tenant_id::bigint);
          IF charging_mode IS NULL OR charging_mode NOT IN ('SIMULTANEOUS','SINGLE_VEHICLE') THEN
            RAISE EXCEPTION 'Invalid charging mode';
          END IF;
          SELECT count(*),count(DISTINCT c."evseId") INTO outlets,groups FROM "Connectors" c
            WHERE c."tenantId"=tenant_id AND c."stationId"=station_id;
          IF outlets=0 OR (charging_mode='SIMULTANEOUS' AND groups<>outlets)
            OR (charging_mode='SINGLE_VEHICLE' AND groups<>1) THEN RAISE EXCEPTION 'Invalid outlet grouping'; END IF;
          IF EXISTS (SELECT FROM jsonb_array_elements(coalesce(nullif(preview#>'{before,discoveries}','null'::jsonb),'[]')) old
            WHERE NOT EXISTS (SELECT FROM "StationConnectorDiscoveries" d WHERE d.id=(old->>0)::uuid)
              AND NOT EXISTS (
                SELECT FROM "Connectors" c JOIN "Tariffs" t ON t."connectorId"=c.id AND t."tenantId"=tenant_id
                WHERE c."tenantId"=tenant_id AND c."stationId"=station_id AND c."connectorId"=(old->>1)::integer
                  AND nullif(c.type,'') IS NOT NULL AND nullif(c.format,'') IS NOT NULL AND nullif(c."powerType",'') IS NOT NULL
                  AND c."maximumVoltage">0 AND c."maximumAmperage">0
              )) THEN RAISE EXCEPTION 'Discovery approval requires socket, power and tariff'; END IF;
          IF EXISTS (SELECT FROM "Connectors" c LEFT JOIN "Evses" e ON e.id=c."evseId" AND e."stationId"=c."stationId"
            AND e."tenantId"=c."tenantId" WHERE c."tenantId"=tenant_id AND c."stationId"=station_id AND
            (e.id IS NULL OR e.removed IS TRUE OR coalesce(c."connectorId",0)<=0 OR coalesce(c."evseTypeConnectorId",0)<=0))
            OR EXISTS (SELECT FROM "Connectors" c WHERE c."tenantId"=tenant_id AND c."stationId"=station_id
               GROUP BY c."connectorId" HAVING count(*)>1)
            OR EXISTS (SELECT FROM "Connectors" c WHERE c."tenantId"=tenant_id AND c."stationId"=station_id
               GROUP BY c."evseId",c."evseTypeConnectorId" HAVING count(*)>1)
            THEN RAISE EXCEPTION 'Missing or duplicate physical connector address'; END IF;
          IF EXISTS (SELECT FROM "Evses" e WHERE e."tenantId"=tenant_id AND e."stationId"=station_id AND e.removed IS NOT TRUE
            AND (coalesce(e."evseTypeId",0)<=0 OR (nullif(e."evseId",'') IS NULL AND NOT EXISTS (
              SELECT FROM jsonb_array_elements(coalesce(nullif(preview#>'{before,evses}','null'::jsonb),'[]')) old
              WHERE (old->>0)::integer=e.id AND nullif(old->>2,'') IS NULL))
              OR NOT EXISTS (SELECT FROM "Connectors" c WHERE c."evseId"=e.id AND c."stationId"=station_id AND c."tenantId"=tenant_id)
              OR EXISTS (SELECT FROM "Evses" other WHERE other.id<>e.id AND other."tenantId"=tenant_id AND
                (upper(other."evseId")=upper(e."evseId") OR
                 (other."stationId"=station_id AND other."evseTypeId"=e."evseTypeId" AND other.removed IS NOT TRUE)))))
            THEN RAISE EXCEPTION 'Missing or conflicting EVSE identity'; END IF;
          RETURN QUERY SELECT s.* FROM "ChargingStations" s WHERE s."tenantId"=tenant_id AND s.id=station_id;
        END $body$;
      `;

export = {
  up: async (qi: QueryInterface) => {
    await qi.sequelize.query(checkStationTopology(fullSplit));
  },
  down: async (qi: QueryInterface) => {
    await qi.sequelize.query(checkStationTopology(''));
  },
};
