CREATE TABLE "TenantPartners" (id integer PRIMARY KEY, "tenantId" integer DEFAULT 1,
  "countryCode" text, "partyId" text, "partnerProfileOCPI" jsonb);
CREATE TABLE "Locations" (id integer PRIMARY KEY, "tenantId" integer DEFAULT 1);
CREATE TABLE "TenantPartnerLocations" ("tenantPartnerId" integer REFERENCES "TenantPartners" ON DELETE CASCADE,
  "locationId" integer REFERENCES "Locations" ON DELETE CASCADE, UNIQUE ("tenantPartnerId","locationId"));
CREATE TABLE "ChargingStations" (id text PRIMARY KEY, "tenantId" integer, "locationId" integer REFERENCES "Locations", protocol text, "isOnline" boolean DEFAULT true, "chargePointVendor" text, "chargePointModel" text);
CREATE TABLE "Evses" (id serial PRIMARY KEY, "tenantId" integer, "stationId" text REFERENCES "ChargingStations",
  "evseTypeId" integer, "evseId" text, removed boolean, "physicalReference" text, UNIQUE ("stationId","evseTypeId"));
CREATE TABLE "Connectors" (id serial PRIMARY KEY, "tenantId" integer, "stationId" text REFERENCES "ChargingStations",
  "evseId" integer REFERENCES "Evses", "connectorId" integer, "evseTypeConnectorId" integer,
  timestamp timestamptz, status text DEFAULT 'Available', type text, format text, "powerType" text, "maximumVoltage" integer, "maximumAmperage" integer, "maximumPowerWatts" integer,
  UNIQUE ("stationId","connectorId"), UNIQUE ("evseId","evseTypeConnectorId"));
CREATE TABLE "Tariffs" (id integer PRIMARY KEY, "tenantId" integer, "connectorId" integer REFERENCES "Connectors");
CREATE TABLE "Transactions" (id integer PRIMARY KEY, "tenantId" integer, "stationId" text REFERENCES "ChargingStations",
  "evseId" integer REFERENCES "Evses", "locationId" integer, "connectorId" integer REFERENCES "Connectors",
  "isActive" boolean, "endTime" timestamptz, "stoppedReason" text, "customData" jsonb);
CREATE TABLE "CdrRecords" ("cdrId" text PRIMARY KEY, "transactionId" integer REFERENCES "Transactions", "cdrData" jsonb);

INSERT INTO "TenantPartners"(id,"tenantId","countryCode","partyId","partnerProfileOCPI") VALUES
 (1,1,'MY','ACO','{"endpoints":[{"identifier":"locations_RECEIVER","url":"https://fixture.invalid"}]}'),
 (2,1,'MY','GHB',NULL),(4,1,'MY','PRK',NULL),(5,2,'ZZ','OTH',NULL);
INSERT INTO "Locations"(id) VALUES (16),(17);
INSERT INTO "TenantPartnerLocations" VALUES (1,16),(2,16);
INSERT INTO "ChargingStations" VALUES ('75250-001',1,16,'ocpp1.6'),('adjacent',1,16,'ocpp1.6');
INSERT INTO "Evses" VALUES (35,1,'75250-001',1,'MY*REX*E1',false),(38,1,'adjacent',1,'MY*REX*E3',false);
INSERT INTO "Connectors"(id,"tenantId","stationId","evseId","connectorId","evseTypeConnectorId")
  VALUES (45,1,'75250-001',35,1,1),(46,1,'75250-001',35,2,2),(48,1,'adjacent',38,1,1);
INSERT INTO "Tariffs" VALUES (1,1,46);
INSERT INTO "Transactions" VALUES (1789,1,'75250-001',35,16,46,false,now(),'Remote','{"unplugTime":"2026-12-01T00:00:00Z"}'),
 (1790,1,'75250-001',35,16,45,false,now(),'EVDisconnected','{}');
INSERT INTO "CdrRecords" VALUES ('synthetic-1790',1790,'{"cdr_location":{"id":"16","evse_uid":"75250-001::35","connector_id":"45"}}');
