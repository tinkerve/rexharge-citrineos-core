// SPDX-FileCopyrightText: 2026 Contributors to the CitrineOS Project
//
// SPDX-License-Identifier: Apache-2.0
import { QueryInterface } from 'sequelize';

// A charger that never answers a start leaves its hold behind. After 15 minutes
// the hold no longer blocks a setup edit. A session that starts later still does.
const recent = ` AND h."requestedAt">now()-interval '15 minutes'`;

// Without an age limit this is exactly the view created by
// 20261215000003-station-topology-guards. The down migration depends on that.
const snapshots = (age: string) => `
        CREATE OR REPLACE VIEW "StationTopologySnapshots" AS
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
          EXISTS (SELECT FROM "StationCommandHolds" h WHERE h."tenantId"=s."tenantId" AND h."stationId"=s.id${age}) AS "pendingCommand",
          EXISTS (SELECT FROM "Transactions" x WHERE x."tenantId"=s."tenantId" AND x."stationId"=s.id AND
            (x."isActive" IS DISTINCT FROM false OR x."endTime" IS NULL)) AS "activeSession",
          EXISTS (SELECT FROM "Transactions" x WHERE x."tenantId"=s."tenantId" AND x."stationId"=s.id AND
            x."isActive" IS FALSE AND x."endTime" IS NOT NULL AND x."stoppedReason" IS DISTINCT FROM 'EVDisconnected'
            AND x."customData"->>'unplugTime' IS NULL) AS "finalizingSession"
        FROM "ChargingStations" s;`;

export = {
  up: async (qi: QueryInterface) => {
    await qi.sequelize.query(snapshots(recent));
  },
  down: async (qi: QueryInterface) => {
    await qi.sequelize.query(snapshots(''));
  },
};
