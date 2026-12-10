// SPDX-FileCopyrightText: 2025 Contributors to the CitrineOS Project
//
// SPDX-License-Identifier: Apache-2.0
import { expect } from '@jest/globals';
import { MeterValueMapper } from '../../../../../src/layers/sequelize/mapper/2.0.1';
import { aMeterValue } from '../../../../providers/MeterValue';
import { MeterValueUtils } from '@citrineos/base';
import { MeterValue } from '../../../../../src/layers/sequelize/model/TransactionEvent';

describe('MeterValueMapper', () => {
  describe('map MeterValue and MeterValueMapper', () => {
    it('should map between MeterValue and MeterValueMapper successfully', () => {
      const givenMeterValue = aMeterValue();

      const actualMapper = MeterValueMapper.toMeterValueType(givenMeterValue);
      expect(actualMapper).toBeTruthy();
      expect(actualMapper.timestamp).toBe(givenMeterValue.timestamp);
      expect(actualMapper.sampledValue).toEqual(givenMeterValue.sampledValue);
      expect(actualMapper.customData).toEqual(givenMeterValue.customData);
    });
  });

  describe('OCPP 1.6 sampled values stored with a top-level unit', () => {
    const ocpp16MeterValue = (sampledValue: object) =>
      ({
        timestamp: '2026-12-09T05:15:40Z',
        sampledValue: [
          {
            measurand: 'Energy.Active.Import.Register',
            context: 'Sample.Periodic',
            ...sampledValue,
          },
        ],
      }) as unknown as MeterValue;

    it('maps a 1.6 unit of kWh into unitOfMeasure, so a reading of 5 counts as 5 kWh', () => {
      const meterValueType = MeterValueMapper.toMeterValueType(
        ocpp16MeterValue({ value: '5', unit: 'kWh' }),
      );

      expect(meterValueType.sampledValue[0].unitOfMeasure).toEqual({ unit: 'kWh', multiplier: 0 });
      expect(MeterValueUtils.getTotalKwh([meterValueType], 0, 0)).toBe(5);
    });

    it('maps a 1.6 unit of Wh, so a reading of 5000 counts as 5 kWh', () => {
      const meterValueType = MeterValueMapper.toMeterValueType(
        ocpp16MeterValue({ value: '5000', unit: 'Wh' }),
      );

      expect(meterValueType.sampledValue[0].unitOfMeasure).toEqual({ unit: 'Wh', multiplier: 0 });
      expect(MeterValueUtils.getTotalKwh([meterValueType], 0, 0)).toBe(5);
    });

    it('leaves unitOfMeasure out when there is no unit (Wh by default)', () => {
      const meterValueType = MeterValueMapper.toMeterValueType(ocpp16MeterValue({ value: '5000' }));

      expect(meterValueType.sampledValue[0].unitOfMeasure).toBeUndefined();
      expect(MeterValueUtils.getTotalKwh([meterValueType], 0, 0)).toBe(5);
    });

    it('leaves unitOfMeasure out for an unknown unit, so it is read as Wh and does not throw', () => {
      const meterValueType = MeterValueMapper.toMeterValueType(
        ocpp16MeterValue({ value: '5000', unit: 'MWh' }),
      );

      expect(meterValueType.sampledValue[0].unitOfMeasure).toBeUndefined();
      expect(MeterValueUtils.getTotalKwh([meterValueType], 0, 0)).toBe(5);
    });

    it('prefers unitOfMeasure over a top-level unit', () => {
      const meterValueType = MeterValueMapper.toMeterValueType(
        ocpp16MeterValue({ value: '5', unit: 'Wh', unitOfMeasure: { unit: 'kWh' } }),
      );

      expect(meterValueType.sampledValue[0].unitOfMeasure?.unit).toBe('kWh');
    });
  });
});
