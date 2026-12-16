// SPDX-FileCopyrightText: 2025 Contributors to the CitrineOS Project
//
// SPDX-License-Identifier: Apache-2.0

import { CrudRepository, OCPPVersion, BootstrapConfig } from '@citrineos/base';
import { Sequelize } from 'sequelize-typescript';
import { ILogObj, Logger } from 'tslog';
import { ChargingStation, Connector, Location, SequelizeRepository, StatusNotification } from '..';
import { type StationCommand, type ILocationRepository } from '../../..';
import { Op, QueryTypes } from 'sequelize';
import { LatestStatusNotification } from '../model/Location/LatestStatusNotification';

import { hasCommandHolds, lockStationTopology } from './lockStationTopology';

export class SequelizeLocationRepository
  extends SequelizeRepository<Location>
  implements ILocationRepository
{
  chargingStation: CrudRepository<ChargingStation>;
  statusNotification: CrudRepository<StatusNotification>;
  latestStatusNotification: CrudRepository<LatestStatusNotification>;
  connector: CrudRepository<Connector>;

  constructor(
    config: BootstrapConfig,
    logger?: Logger<ILogObj>,
    sequelizeInstance?: Sequelize,
    chargingStation?: CrudRepository<ChargingStation>,
    statusNotification?: CrudRepository<StatusNotification>,
    latestStatusNotification?: CrudRepository<LatestStatusNotification>,
    connector?: CrudRepository<Connector>,
  ) {
    super(config, Location.MODEL_NAME, logger, sequelizeInstance);
    this.chargingStation = chargingStation
      ? chargingStation
      : new SequelizeRepository<ChargingStation>(
          config,
          ChargingStation.MODEL_NAME,
          logger,
          sequelizeInstance,
        );
    this.statusNotification = statusNotification
      ? statusNotification
      : new SequelizeRepository<StatusNotification>(
          config,
          StatusNotification.MODEL_NAME,
          logger,
          sequelizeInstance,
        );
    this.latestStatusNotification = latestStatusNotification
      ? latestStatusNotification
      : new SequelizeRepository<LatestStatusNotification>(
          config,
          LatestStatusNotification.MODEL_NAME,
          logger,
          sequelizeInstance,
        );
    this.connector = connector
      ? connector
      : new SequelizeRepository<Connector>(config, Connector.MODEL_NAME, logger, sequelizeInstance);
  }

  async readLocationById(tenantId: number, id: number): Promise<Location | undefined> {
    return await this.readOnlyOneByQuery(tenantId, {
      where: { id },
      include: [ChargingStation],
    });
  }

  async readChargingStationByStationId(
    tenantId: number,
    stationId: string,
  ): Promise<ChargingStation | undefined> {
    return this.chargingStation.readOnlyOneByQuery(tenantId, {
      where: { tenantId, id: stationId },
    });
  }

  async setChargingStationIsOnlineAndOCPPVersion(
    tenantId: number,
    stationId: string,
    isOnline: boolean,
    ocppVersion: OCPPVersion | null,
  ): Promise<ChargingStation | undefined> {
    return await this.chargingStation.updateByKey(
      tenantId,
      { isOnline: isOnline, protocol: ocppVersion },
      stationId,
    );
  }

  async doesChargingStationExistByStationId(tenantId: number, stationId: string): Promise<boolean> {
    return await this.chargingStation.existsByKey(tenantId, stationId);
  }

  async addStatusNotificationToChargingStation(
    tenantId: number,
    stationId: string,
    statusNotification: StatusNotification,
  ): Promise<void> {
    const savedStatusNotification = await this.statusNotification.create(
      tenantId,
      statusNotification,
    );
    try {
      await this.updateLatestStatusNotification(tenantId, stationId, savedStatusNotification);
    } catch (e: any) {
      this.logger.error(`Failed to update latest status notification with error: ${e.message}`, e);
    }
  }

  async updateLatestStatusNotification(
    tenantId: number,
    stationId: string,
    statusNotification: StatusNotification,
  ): Promise<void> {
    const evseId = statusNotification.evseId;
    const connectorId = statusNotification.connectorId;
    const statusNotificationId = statusNotification.id;
    // delete operation doesn't support "include" in query
    // so we need to find them at first and then delete
    const existingLatestStatusNotifications: LatestStatusNotification[] =
      await this.latestStatusNotification.readAllByQuery(tenantId, {
        where: {
          stationId,
        },
        include: [
          {
            model: StatusNotification,
            where: {
              evseId,
              connectorId,
            },
            require: true,
          },
        ],
      });
    const idsToDelete = existingLatestStatusNotifications.map((l) => l.id);
    await this.latestStatusNotification.deleteAllByQuery(tenantId, {
      where: {
        stationId,
        id: {
          [Op.in]: idsToDelete,
        },
      },
    });
    await this.latestStatusNotification.create(
      tenantId,
      LatestStatusNotification.build({
        tenantId,
        stationId,
        statusNotificationId,
      }),
    );
  }

  async getChargingStationsByIds(
    tenantId: number,
    stationIds: string[],
  ): Promise<ChargingStation[]> {
    const query = {
      where: {
        id: {
          [Op.in]: stationIds,
        },
      },
    };

    return this.chargingStation.readAllByQuery(tenantId, query);
  }

  async createOrUpdateLocationWithChargingStations(
    tenantId: number,
    location: Partial<Location>,
  ): Promise<Location> {
    location.tenantId = tenantId;
    let savedLocation;
    if (location.id) {
      const result = await this.readOrCreateByQuery(tenantId, {
        where: {
          tenantId,
          id: location.id,
        },
        defaults: {
          name: location.name,
          address: location.address,
          city: location.city,
          postalCode: location.postalCode,
          state: location.state,
          country: location.country,
          coordinates: location.coordinates,
        },
      });

      savedLocation = result[0];
      const locationCreated = result[1];

      if (!locationCreated) {
        const values: Partial<Location> = {};
        values.name = location.name ?? undefined;
        values.address = location.address ?? undefined;
        values.city = location.city ?? undefined;
        values.postalCode = location.postalCode ?? undefined;
        values.state = location.state ?? undefined;
        values.country = location.country ?? undefined;
        values.coordinates = location.coordinates ?? undefined;

        await this.updateByKey(tenantId, { ...values }, savedLocation.id);
      }
    } else {
      savedLocation = await this.create(tenantId, Location.build({ ...location }));
    }

    if (location.chargingPool && location.chargingPool.length > 0) {
      for (const chargingStation of location.chargingPool) {
        chargingStation.locationId = savedLocation.id;
        await this.createOrUpdateChargingStation(tenantId, chargingStation);
      }
    }

    return savedLocation.reload({ include: ChargingStation });
  }

  async createOrUpdateChargingStation(
    tenantId: number,
    chargingStation: ChargingStation,
  ): Promise<ChargingStation> {
    chargingStation.tenantId = tenantId;
    if (chargingStation.id) {
      const [savedChargingStation, chargingStationCreated] =
        await this.chargingStation.readOrCreateByQuery(tenantId, {
          where: {
            tenantId,
            id: chargingStation.id,
          },
          defaults: {
            locationId: chargingStation.locationId,
            chargePointVendor: chargingStation.chargePointVendor,
            chargePointModel: chargingStation.chargePointModel,
            chargePointSerialNumber: chargingStation.chargePointSerialNumber,
            chargeBoxSerialNumber: chargingStation.chargeBoxSerialNumber,
            firmwareVersion: chargingStation.firmwareVersion,
            iccid: chargingStation.iccid,
            imsi: chargingStation.imsi,
            meterType: chargingStation.meterType,
            meterSerialNumber: chargingStation.meterSerialNumber,
          },
        });
      if (!chargingStationCreated) {
        await this.chargingStation.updateByKey(
          tenantId,
          {
            locationId: chargingStation.locationId,
            chargePointVendor: chargingStation.chargePointVendor,
            chargePointModel: chargingStation.chargePointModel,
            chargePointSerialNumber: chargingStation.chargePointSerialNumber,
            chargeBoxSerialNumber: chargingStation.chargeBoxSerialNumber,
            firmwareVersion: chargingStation.firmwareVersion,
            iccid: chargingStation.iccid,
            imsi: chargingStation.imsi,
            meterType: chargingStation.meterType,
            meterSerialNumber: chargingStation.meterSerialNumber,
          },
          savedChargingStation.id,
        );
      }

      return savedChargingStation;
    } else {
      return await this.chargingStation.create(
        tenantId,
        ChargingStation.build({ ...chargingStation }),
      );
    }
  }

  async holdStationCommand(command: StationCommand): Promise<void> {
    const { tenantId, stationId, expected } = command;
    await this.s.transaction(async (transaction) => {
      await lockStationTopology(this.s, transaction, tenantId, stationId);
      if (!(await hasCommandHolds(this.s, transaction))) {
        if (expected) throw new Error('Partner assignment guards are not installed');
        return;
      }
      if (expected) {
        const wide = expected.expectedStationWide === true;
        if (
          expected.expectedLocationId == null ||
          !expected.expectedEvseUid ||
          (wide
            ? expected.expectedConnectorRowId != null ||
              command.physicalConnectorId != null ||
              command.protocol !== OCPPVersion.OCPP1_6 ||
              command.action !== 'RemoteStartTransaction'
            : expected.expectedConnectorRowId == null) ||
          expected.expectedTenantPartnerId == null
        ) {
          throw new Error('Incomplete expected station assignment');
        }
        const rows = await this.s.query<{
          connectorId: number;
          evseTypeId: number;
          evseTypeConnectorId: number;
          plugs: string;
        }>(
          `
          SELECT c."connectorId",e."evseTypeId",c."evseTypeConnectorId",
            (SELECT count(*) FROM "Connectors" sibling WHERE sibling."evseId"=e.id AND sibling."tenantId"=s."tenantId"
              AND sibling."stationId"=s.id) AS plugs
          FROM "ChargingStations" s JOIN "Locations" l ON s."locationId"=l.id AND l."tenantId"=s."tenantId"
          JOIN "Evses" e ON e."stationId"=s.id AND e."tenantId"=s."tenantId" AND e.removed IS NOT TRUE
          JOIN "Connectors" c ON c."evseId"=e.id AND c."stationId"=s.id AND c."tenantId"=s."tenantId"
          CROSS JOIN LATERAL (
            SELECT s.protocol='ocpp1.6'
              AND NOT EXISTS (SELECT FROM "Evses" other WHERE other."stationId"=s.id
                AND other.removed IS NOT TRUE AND other.id<>e.id)
              AND (SELECT count(*)>1 AND bool_and(other."tenantId"=s."tenantId"
                AND other."evseId" IS NOT DISTINCT FROM e.id AND other."connectorId">0)
                FROM "Connectors" other WHERE other."stationId"=s.id)
              AND NOT EXISTS (SELECT FROM "StationConnectorDiscoveries" d
                WHERE d."stationId"=s.id AND d."tenantId"=s."tenantId") AS allowed
          ) shared
          WHERE s."tenantId"=$1 AND s.id=$2 AND l.id=$3 AND (s.id || '::' || e.id)=$4
            AND ($8 OR c.id=$5) AND c."connectorId">0
            AND s."isOnline" IS TRUE AND s.protocol=$7
            AND ($9 OR c.status NOT IN ('Faulted','Unavailable','Unknown'))
            AND (NOT $8 OR (shared.allowed AND c.status IN ('Available','Preparing')))
            AND EXISTS
              (SELECT FROM "TenantPartnerLocations" a JOIN "TenantPartners" p ON p.id=a."tenantPartnerId"
               WHERE a."locationId"=l.id AND p.id=$6 AND p."tenantId"=s."tenantId")`,
          {
            bind: [
              tenantId,
              stationId,
              expected.expectedLocationId,
              expected.expectedEvseUid,
              expected.expectedConnectorRowId ?? null,
              expected.expectedTenantPartnerId,
              command.protocol,
              wide,
              command.action === 'UnlockConnector',
            ],
            transaction,
            type: QueryTypes.SELECT,
          },
        );
        const outlet = rows[0];
        const matches =
          outlet &&
          (command.protocol === OCPPVersion.OCPP1_6
            ? wide || command.physicalConnectorId === outlet.connectorId
            : command.physicalEvseId === outlet.evseTypeId &&
              (command.action === 'UnlockConnector'
                ? command.physicalConnectorId === outlet.evseTypeConnectorId
                : Number(outlet.plugs) === 1));
        if (!matches) throw new Error('Station assignment is unavailable or has changed');
      }
      await this.s.query(
        `INSERT INTO "StationCommandHolds" (id,"tenantId","stationId",protocol,action,
        "physicalConnectorId","remoteStartId","tokenFingerprint") VALUES ($1,$2,$3,$4,$5,$6,$7,
          encode(sha256(convert_to($1::text || $8::text,'UTF8')),'hex'))`,
        {
          bind: [
            command.id,
            tenantId,
            stationId,
            command.protocol,
            command.action,
            command.physicalConnectorId ?? null,
            command.remoteStartId ?? null,
            command.idTag ?? null,
          ],
          transaction,
        },
      );
    });
  }

  async releaseStationCommand(tenantId: number, stationId: string, id: string): Promise<void> {
    if (!(await hasCommandHolds(this.s))) return;
    await this.s.query(
      'DELETE FROM "StationCommandHolds" WHERE "tenantId"=$1 AND "stationId"=$2 AND id=$3',
      { bind: [tenantId, stationId, id] },
    );
  }

  async recordOcpp16ConnectorStatus(
    tenantId: number,
    connector: Connector,
    allowDiscovery: boolean,
  ): Promise<void> {
    const { stationId, connectorId } = connector;
    if (!Number.isInteger(connectorId) || connectorId <= 0) return;
    if (!(await hasCommandHolds(this.s))) {
      await this.createOrUpdateConnector(tenantId, connector);
      return;
    }
    await this.s.transaction(async (transaction) => {
      await lockStationTopology(this.s, transaction, tenantId, stationId);
      const existing = await this.connector.readOnlyOneByQuery(tenantId, {
        where: { tenantId, stationId, connectorId },
        transaction,
      });
      if (existing) {
        await this.connector.updateAllByQuery(tenantId, connector, {
          where: { id: existing.id, tenantId, stationId },
          transaction,
        });
      } else if (allowDiscovery) {
        await this.s.query(
          `INSERT INTO "StationConnectorDiscoveries" ("tenantId","stationId","connectorId")
          SELECT "tenantId",id,$3 FROM "ChargingStations" WHERE "tenantId"=$1 AND id=$2
          ON CONFLICT ("tenantId","stationId","connectorId") DO UPDATE SET "lastSeenAt"=clock_timestamp()`,
          { bind: [tenantId, stationId, connectorId], transaction },
        );
      }
    });
  }

  async createOrUpdateConnector(
    tenantId: number,
    connector: Connector,
    physicalEvseId?: number,
  ): Promise<Connector | undefined> {
    let result;
    await this.s.transaction(async (sequelizeTransaction) => {
      if (physicalEvseId !== undefined) {
        await lockStationTopology(this.s, sequelizeTransaction, tenantId, connector.stationId);
        // 2.0.1 connector numbers restart at each EVSE. Never overwrite the
        // station-wide 1.6 address with an EVSE-local number.
        const evses = await this.s.query<{ id: number; evseTypeId: number }>(
          'SELECT id,"evseTypeId" FROM "Evses" WHERE "tenantId"=$1 AND "stationId"=$2 AND removed IS NOT TRUE',
          {
            bind: [tenantId, connector.stationId],
            transaction: sequelizeTransaction,
            type: QueryTypes.SELECT,
          },
        );
        if (evses.length) {
          const matches = evses.filter((evse) => evse.evseTypeId === physicalEvseId);
          if (matches.length !== 1) return;
          const existing = await this.connector.readOnlyOneByQuery(tenantId, {
            where: {
              tenantId,
              stationId: connector.stationId,
              evseId: matches[0].id,
              evseTypeConnectorId: connector.connectorId,
            },
            transaction: sequelizeTransaction,
          });
          if (!existing) return;
          [result] = await this.connector.updateAllByQuery(
            tenantId,
            { status: connector.status, timestamp: connector.timestamp },
            {
              where: { tenantId, stationId: connector.stationId, id: existing.id },
              transaction: sequelizeTransaction,
            },
          );
          return;
        }
      }
      const [savedConnector, connectorCreated] = await this.connector.readOrCreateByQuery(
        tenantId,
        {
          where: {
            tenantId,
            stationId: connector.stationId,
            connectorId: connector.connectorId,
          },
          defaults: {
            ...connector,
          },
          transaction: sequelizeTransaction,
        },
      );
      if (!connectorCreated) {
        const updatedConnectors = await this.connector.updateAllByQuery(tenantId, connector, {
          where: {
            id: savedConnector.id,
          },
          transaction: sequelizeTransaction,
        });
        result = updatedConnectors.length > 0 ? updatedConnectors[0] : undefined;
      } else {
        result = savedConnector;
      }
    });
    return result;
  }
}
