// SPDX-FileCopyrightText: 2026 Contributors to the CitrineOS Project
//
// SPDX-License-Identifier: Apache-2.0
import { QueryInterface } from 'sequelize';

export = {
  up: async (qi: QueryInterface) => {
    await qi.sequelize.transaction(async (transaction) => {
      await qi.sequelize.query(
        `
        CREATE TABLE "TenantPartnerLocationMappingChanges" (
          "tenantPartnerId" integer NOT NULL, "locationId" integer NOT NULL,
          "changeId" uuid NOT NULL DEFAULT gen_random_uuid(), "queuedAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
          PRIMARY KEY ("tenantPartnerId","locationId"),
          FOREIGN KEY ("tenantPartnerId","locationId") REFERENCES "TenantPartnerLocations" ("tenantPartnerId","locationId")
            ON DELETE CASCADE ON UPDATE CASCADE
        );
        CREATE FUNCTION queue_location_mapping_change(tenant_id integer, location_id integer) RETURNS void
        LANGUAGE sql AS $body$
          INSERT INTO "TenantPartnerLocationMappingChanges" ("tenantPartnerId","locationId")
          SELECT p.id, a."locationId" FROM "Locations" l
          JOIN "TenantPartnerLocations" a ON a."locationId"=l.id
          JOIN "TenantPartners" p ON p.id=a."tenantPartnerId" AND p."tenantId"=l."tenantId"
          WHERE l.id=location_id AND l."tenantId"=tenant_id ORDER BY p.id
          ON CONFLICT ("tenantPartnerId","locationId") DO UPDATE
            SET "changeId"=EXCLUDED."changeId","queuedAt"=EXCLUDED."queuedAt";
        $body$;
        CREATE FUNCTION queue_station_mapping_change(tenant_id integer, station_id text) RETURNS void
        LANGUAGE sql AS $body$
          SELECT queue_location_mapping_change(tenant_id,s."locationId") FROM "ChargingStations" s
          WHERE s.id=station_id AND s."tenantId"=tenant_id;
        $body$;
        CREATE FUNCTION on_station_location_change() RETURNS trigger LANGUAGE plpgsql AS $body$
        BEGIN
          PERFORM queue_location_mapping_change(OLD."tenantId", OLD."locationId");
          IF TG_OP='UPDATE' THEN PERFORM queue_location_mapping_change(NEW."tenantId", NEW."locationId"); END IF;
          RETURN NULL;
        END $body$;
        CREATE TRIGGER queue_moved_station AFTER UPDATE OF "tenantId","locationId" ON "ChargingStations"
          FOR EACH ROW WHEN (OLD."locationId" IS DISTINCT FROM NEW."locationId" OR OLD."tenantId" IS DISTINCT FROM NEW."tenantId")
          EXECUTE FUNCTION on_station_location_change();
        CREATE TRIGGER queue_deleted_station AFTER DELETE ON "ChargingStations"
          FOR EACH ROW EXECUTE FUNCTION on_station_location_change();
        CREATE FUNCTION on_station_mapping_change() RETURNS trigger LANGUAGE plpgsql AS $body$
        BEGIN
          IF TG_OP='UPDATE' THEN
            IF ROW(OLD."tenantId",OLD."stationId",OLD."evseId") IS NOT DISTINCT FROM
               ROW(NEW."tenantId",NEW."stationId",NEW."evseId") THEN
              IF TG_TABLE_NAME='Connectors' THEN
                IF OLD."connectorId" IS NOT DISTINCT FROM NEW."connectorId" THEN RETURN NULL; END IF;
              ELSIF OLD.removed IS NOT DISTINCT FROM NEW.removed THEN RETURN NULL;
              END IF;
            END IF;
          END IF;
          IF TG_OP <> 'INSERT' THEN
            PERFORM queue_station_mapping_change(OLD."tenantId",OLD."stationId");
          END IF;
          IF TG_OP='INSERT' OR (TG_OP='UPDATE' AND
             ROW(NEW."tenantId",NEW."stationId") IS DISTINCT FROM ROW(OLD."tenantId",OLD."stationId")) THEN
            PERFORM queue_station_mapping_change(NEW."tenantId",NEW."stationId");
          END IF;
          RETURN NULL;
        END $body$;
        CREATE TRIGGER queue_connector_mapping AFTER INSERT OR DELETE OR UPDATE OF
          "tenantId","stationId","evseId","connectorId" ON "Connectors"
          FOR EACH ROW EXECUTE FUNCTION on_station_mapping_change();
        CREATE TRIGGER queue_evse_mapping AFTER INSERT OR DELETE OR UPDATE OF
          "tenantId","stationId","evseId",removed ON "Evses"
          FOR EACH ROW EXECUTE FUNCTION on_station_mapping_change();
        CREATE FUNCTION queue_changed_partner_location(partner_id integer, location_id integer,
          change_id uuid, request_id uuid, expected_revision text, expected_mapping jsonb)
        RETURNS SETOF "TenantPartnerLocationVerifications" LANGUAGE sql VOLATILE AS $body$
          WITH consumed AS (
            DELETE FROM "TenantPartnerLocationMappingChanges" d
            WHERE d."tenantPartnerId"=partner_id AND d."locationId"=location_id AND d."changeId"=change_id
            RETURNING d."tenantPartnerId", d."locationId"
          )
          INSERT INTO "TenantPartnerLocationVerifications" AS v
            ("tenantPartnerId","locationId","requestId","expectedRevision","expectedMapping",operation,phase)
          SELECT "tenantPartnerId","locationId",request_id,expected_revision,expected_mapping,'RESYNC','PUBLISH' FROM consumed
          ON CONFLICT ("tenantPartnerId","locationId") DO UPDATE SET
            "requestId"=EXCLUDED."requestId","requestedAt"=clock_timestamp(),
            "expectedRevision"=EXCLUDED."expectedRevision","expectedMapping"=EXCLUDED."expectedMapping",
            operation='RESYNC',phase='PUBLISH',status='PENDING',"attemptCount"=0,
            "checkedAt"=NULL,"observedMapping"=NULL,differences=NULL,"httpStatus"=NULL,"ocpiStatusCode"=NULL,
            "receiverRequestId"=NULL,"reasonCode"=NULL,"lastAttemptAt"=NULL,"nextAttemptAt"=NULL,
            "lastAttemptCode"=NULL,"lockedBy"=NULL,"lockedUntil"=NULL
          RETURNING v.*;
        $body$;
      `,
        { transaction },
      );
    });
  },
  down: async (qi: QueryInterface) => {
    await qi.sequelize.transaction(async (transaction) => {
      await qi.sequelize.query(
        `
        DROP FUNCTION queue_changed_partner_location(integer,integer,uuid,uuid,text,jsonb);
        DROP TRIGGER queue_connector_mapping ON "Connectors";
        DROP TRIGGER queue_evse_mapping ON "Evses";
        DROP FUNCTION on_station_mapping_change();
        DROP TRIGGER queue_moved_station ON "ChargingStations";
        DROP TRIGGER queue_deleted_station ON "ChargingStations";
        DROP FUNCTION on_station_location_change();
        DROP FUNCTION queue_station_mapping_change(integer,text);
        DROP FUNCTION queue_location_mapping_change(integer,integer);
        DROP TABLE "TenantPartnerLocationMappingChanges";
      `,
        { transaction },
      );
    });
  },
};
