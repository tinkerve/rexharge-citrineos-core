// SPDX-FileCopyrightText: 2026 Contributors to the CitrineOS Project
//
// SPDX-License-Identifier: Apache-2.0
import { QueryInterface } from 'sequelize';

export = {
  up: async (qi: QueryInterface) => {
    await qi.sequelize.transaction(async (transaction) => {
      await qi.sequelize.query(
        `
        CREATE TABLE "StationCommandHolds" (
          id text PRIMARY KEY, "tenantId" integer NOT NULL, "stationId" text NOT NULL,
          protocol text NOT NULL, action text NOT NULL, "physicalConnectorId" integer,
          "remoteStartId" integer, "tokenFingerprint" text, "requestedAt" timestamptz NOT NULL DEFAULT clock_timestamp()
        );
        CREATE INDEX station_command_holds_station ON "StationCommandHolds" ("tenantId","stationId");
        CREATE TABLE "StationConnectorDiscoveries" (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          "stationId" text NOT NULL REFERENCES "ChargingStations"(id) ON DELETE CASCADE,
          "tenantId" integer NOT NULL, "connectorId" integer NOT NULL CHECK ("connectorId">0),
          "firstSeenAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
          "lastSeenAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
          UNIQUE ("tenantId","stationId","connectorId")
        );
        CREATE FUNCTION guard_discovered_connector() RETURNS trigger LANGUAGE plpgsql AS $body$
        BEGIN
          PERFORM pg_advisory_xact_lock(NEW."tenantId",hashtext(NEW."stationId"));
          IF EXISTS (SELECT FROM "StationConnectorDiscoveries" d WHERE d."tenantId"=NEW."tenantId"
            AND d."stationId"=NEW."stationId" AND d."connectorId"=NEW."connectorId") THEN
            RAISE EXCEPTION 'Discovered outlet requires operator review';
          END IF;
          RETURN NEW;
        END $body$;
        CREATE TRIGGER require_discovery_review BEFORE INSERT OR UPDATE OF "tenantId","stationId","connectorId" ON "Connectors" FOR EACH ROW
          EXECUTE FUNCTION guard_discovered_connector();
        CREATE VIEW "StationTopologySnapshots" AS
        SELECT s."tenantId",s.id AS "stationId",jsonb_build_object(
          'locationId',s."locationId",'protocol',s.protocol,
          'vendor',s."chargePointVendor",'model',s."chargePointModel",
          'evses',(SELECT jsonb_agg(jsonb_build_array(e.id,e."evseTypeId",e."evseId",e.removed,e."physicalReference") ORDER BY e.id)
            FROM "Evses" e WHERE e."tenantId"=s."tenantId" AND e."stationId"=s.id),
          'connectors',(SELECT jsonb_agg(jsonb_build_array(c.id,c."connectorId",c."evseId",c."evseTypeConnectorId",
            c.type,c.format,c."powerType",c."maximumVoltage",c."maximumAmperage",c."maximumPowerWatts",
            (SELECT jsonb_agg(t.id ORDER BY t.id) FROM "Tariffs" t WHERE t."connectorId"=c.id AND t."tenantId"=s."tenantId")
          ) ORDER BY c.id) FROM "Connectors" c WHERE c."tenantId"=s."tenantId" AND c."stationId"=s.id),
          'discoveries',(SELECT jsonb_agg(jsonb_build_array(d.id,d."connectorId") ORDER BY d.id) FROM "StationConnectorDiscoveries" d
            WHERE d."stationId"=s.id AND d."tenantId"=s."tenantId"),
          'partners',(SELECT jsonb_agg(p.id ORDER BY p.id) FROM "TenantPartnerLocations" a
            JOIN "TenantPartners" p ON p.id=a."tenantPartnerId" WHERE p."tenantId"=s."tenantId" AND a."locationId"=s."locationId")
        ) AS snapshot,
          EXISTS (SELECT FROM "StationCommandHolds" h WHERE h."tenantId"=s."tenantId" AND h."stationId"=s.id) AS "pendingCommand",
          EXISTS (SELECT FROM "Transactions" x WHERE x."tenantId"=s."tenantId" AND x."stationId"=s.id AND
            (x."isActive" IS DISTINCT FROM false OR x."endTime" IS NULL)) AS "activeSession",
          EXISTS (SELECT FROM "Transactions" x WHERE x."tenantId"=s."tenantId" AND x."stationId"=s.id AND
            x."isActive" IS FALSE AND x."endTime" IS NOT NULL AND x."stoppedReason" IS DISTINCT FROM 'EVDisconnected'
            AND x."customData"->>'unplugTime' IS NULL) AS "finalizingSession"
        FROM "ChargingStations" s;

        CREATE FUNCTION lock_station_topology(tenant_id integer, station_id text, expected_snapshot jsonb)
        RETURNS SETOF "ChargingStations" LANGUAGE plpgsql VOLATILE AS $body$
        DECLARE current_snapshot jsonb; pending_command boolean; active_session boolean; finalizing_session boolean;
        BEGIN
          PERFORM pg_advisory_xact_lock(tenant_id,hashtext(station_id));
          SELECT s.snapshot,s."pendingCommand",s."activeSession",s."finalizingSession"
            INTO current_snapshot,pending_command,active_session,finalizing_session FROM "StationTopologySnapshots" s
            WHERE s."tenantId"=tenant_id AND s."stationId"=station_id;
          IF current_snapshot IS DISTINCT FROM expected_snapshot THEN
            RAISE EXCEPTION 'Station topology changed; refresh preview';
          END IF;
          IF pending_command THEN
            RAISE EXCEPTION 'Station has a pending start or unlock';
          END IF;
          IF active_session OR finalizing_session THEN
            RAISE EXCEPTION 'Station has an active or unfinished session';
          END IF;
          IF EXISTS (SELECT FROM (
            SELECT count(*) AS plugs FROM "Connectors" WHERE "tenantId"=tenant_id AND "stationId"=station_id
              AND "connectorId">0 GROUP BY "evseId"
          ) groups HAVING count(*)>1 AND max(plugs)>1) THEN
            RAISE EXCEPTION 'Mixed legacy grouping requires review';
          END IF;
          PERFORM set_config('citrine.topology_preview',jsonb_build_object(
            'tenant',tenant_id,'station',station_id,'before',current_snapshot)::text,true);
          RETURN QUERY SELECT s.* FROM "ChargingStations" s WHERE s."tenantId"=tenant_id AND s.id=station_id;
        END $body$;

        CREATE FUNCTION check_station_topology(tenant_id integer, station_id text, charging_mode text)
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
            JOIN "Connectors" c ON c.id=(old->>0)::integer WHERE c.id=first_connector AND c."evseId" IS DISTINCT FROM (old->>2)::integer) THEN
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
      `,
        { transaction },
      );
    });
  },
  down: async (qi: QueryInterface) => {
    await qi.sequelize.transaction(async (transaction) => {
      await qi.sequelize.query(
        `DROP FUNCTION check_station_topology(integer,text,text);
        DROP FUNCTION lock_station_topology(integer,text,jsonb);
        DROP VIEW "StationTopologySnapshots";
        DROP TRIGGER require_discovery_review ON "Connectors";
        DROP FUNCTION guard_discovered_connector();
        DROP TABLE "StationConnectorDiscoveries";
        DROP TABLE "StationCommandHolds"`,
        { transaction },
      );
    });
  },
};
