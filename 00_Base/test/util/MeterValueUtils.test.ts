// SPDX-FileCopyrightText: 2025 Contributors to the CitrineOS Project
//
// SPDX-License-Identifier: Apache-2.0
import { MeterValueUtils } from '../../src/util/MeterValueUtils';
import { OCPP2_0_1 } from '../../src/ocpp/model';

function makeMeterValue(ts: string, meas: OCPP2_0_1.MeasurandEnumType, value: number) {
  return {
    timestamp: ts,
    sampledValue: [
      {
        measurand: meas,
        unitOfMeasure: { unit: 'KWH' },
        value,
      },
    ],
  } as OCPP2_0_1.MeterValueType;
}

function whRegister(value: number, phase?: OCPP2_0_1.PhaseEnumType) {
  return {
    measurand: OCPP2_0_1.MeasurandEnumType.Energy_Active_Import_Register,
    unitOfMeasure: { unit: 'Wh' },
    value,
    ...(phase ? { phase } : {}),
  } as OCPP2_0_1.SampledValueType;
}

function whMeterValue(ts: string, value: number) {
  return { timestamp: ts, sampledValue: [whRegister(value)] } as OCPP2_0_1.MeterValueType;
}

function phasedWhMeterValue(ts: string, l1: number, l2: number, l3: number) {
  return {
    timestamp: ts,
    sampledValue: [
      whRegister(l1, OCPP2_0_1.PhaseEnumType.L1),
      whRegister(l2, OCPP2_0_1.PhaseEnumType.L2),
      whRegister(l3, OCPP2_0_1.PhaseEnumType.L3),
    ],
  } as OCPP2_0_1.MeterValueType;
}

describe('MeterValueUtils', () => {
  describe('getTotalKwh', () => {
    it('Sums Interval readings', () => {
      const meterValues = [
        makeMeterValue(
          '2025-05-29T12:01:00Z',
          OCPP2_0_1.MeasurandEnumType.Energy_Active_Import_Interval,
          50,
        ),
        makeMeterValue(
          '2025-05-29T12:02:00Z',
          OCPP2_0_1.MeasurandEnumType.Energy_Active_Import_Interval,
          49,
        ),
        makeMeterValue(
          '2025-05-29T12:03:00Z',
          OCPP2_0_1.MeasurandEnumType.Energy_Active_Import_Interval,
          46,
        ),
        makeMeterValue(
          '2025-05-29T12:04:00Z',
          OCPP2_0_1.MeasurandEnumType.Energy_Active_Import_Interval,
          52,
        ),
      ];
      expect(MeterValueUtils.getTotalKwh(meterValues, 0)).toBe(50 + 49 + 46 + 52);
    });

    it('adds Interval readings to currentTotal', () => {
      const meterValues = [
        makeMeterValue(
          '2025-05-29T12:01:00Z',
          OCPP2_0_1.MeasurandEnumType.Energy_Active_Import_Interval,
          5,
        ),
      ];
      expect(MeterValueUtils.getTotalKwh(meterValues, 10)).toBe(15);
    });

    it('Picks latest Net reading', () => {
      const meterValues = [
        makeMeterValue('2025-05-29T12:01:00Z', OCPP2_0_1.MeasurandEnumType.Energy_Active_Net, 50),
        makeMeterValue('2025-05-29T12:02:00Z', OCPP2_0_1.MeasurandEnumType.Energy_Active_Net, 100),
        makeMeterValue('2025-05-29T12:03:00Z', OCPP2_0_1.MeasurandEnumType.Energy_Active_Net, 153),
        makeMeterValue('2025-05-29T12:04:00Z', OCPP2_0_1.MeasurandEnumType.Energy_Active_Net, 201),
      ];
      expect(MeterValueUtils.getTotalKwh(meterValues, 0)).toBe(201);
    });

    it('measures from meterStart, not from the first meter value (staging session 1749)', () => {
      const meterValues = [
        whMeterValue('2026-12-09T05:15:30Z', 5000),
        whMeterValue('2026-12-09T05:15:40Z', 5000),
      ];
      expect(MeterValueUtils.getTotalKwh(meterValues, 0, 0)).toBe(5);
    });

    it('subtracts a non-zero meterStart from the latest register reading', () => {
      const meterValues = [
        whMeterValue('2026-12-09T05:15:30Z', 1500),
        whMeterValue('2026-12-09T05:15:40Z', 3000),
      ];
      expect(MeterValueUtils.getTotalKwh(meterValues, 0, 1)).toBe(2);
    });

    it('counts a single register reading against meterStart', () => {
      const meterValues = [whMeterValue('2026-12-09T05:15:30Z', 5000)];
      expect(MeterValueUtils.getTotalKwh(meterValues, 0, 0)).toBe(5);
    });

    it('never goes below 0 when the register reads less than meterStart', () => {
      const meterValues = [whMeterValue('2026-12-09T05:15:30Z', 500)];
      expect(MeterValueUtils.getTotalKwh(meterValues, 0, 1)).toBe(0);
    });

    it('still sums phase-tagged register readings', () => {
      const meterValues = [
        phasedWhMeterValue('2026-12-09T05:15:30Z', 1000, 1000, 1000),
        phasedWhMeterValue('2026-12-09T05:15:40Z', 2000, 2000, 2000),
      ];
      expect(MeterValueUtils.getTotalKwh(meterValues, 0, 1)).toBe(5);
      expect(MeterValueUtils.getTotalKwh(meterValues, 0)).toBe(3);
    });

    it('falls back to last-minus-first when there is no meterStart', () => {
      const meterValues = [
        whMeterValue('2026-12-09T05:15:30Z', 1500),
        whMeterValue('2026-12-09T05:15:40Z', 3000),
      ];
      expect(MeterValueUtils.getTotalKwh(meterValues, 0)).toBe(1.5);
      expect(MeterValueUtils.getTotalKwh(meterValues, 0, undefined)).toBe(1.5);
    });
  });

  describe('getTransactionKwh', () => {
    const meterValues = [
      whMeterValue('2026-12-09T05:15:30Z', 1500),
      whMeterValue('2026-12-09T05:15:40Z', 3000),
    ];

    it('measures from the transaction meterStart when it is set', () => {
      expect(MeterValueUtils.getTransactionKwh(meterValues, 1)).toEqual({
        totalKwh: 2,
        meterStart: 1,
      });
    });

    it('accepts a DECIMAL meterStart that the database returns as a string', () => {
      expect(MeterValueUtils.getTransactionKwh(meterValues, '1' as unknown as number)).toEqual({
        totalKwh: 2,
        meterStart: 1,
      });
    });

    it('falls back to the first register reading when meterStart is missing', () => {
      expect(MeterValueUtils.getTransactionKwh(meterValues, null)).toEqual({
        totalKwh: 1.5,
        meterStart: 1.5,
      });
      expect(MeterValueUtils.getTransactionKwh(meterValues, undefined)).toEqual({
        totalKwh: 1.5,
        meterStart: 1.5,
      });
    });

    it('leaves meterStart null when there is no register reading yet', () => {
      const intervals = [
        makeMeterValue(
          '2025-05-29T12:01:00Z',
          OCPP2_0_1.MeasurandEnumType.Energy_Active_Import_Interval,
          5,
        ),
      ];
      expect(MeterValueUtils.getTransactionKwh(intervals, null)).toEqual({
        totalKwh: 5,
        meterStart: null,
      });
    });
  });

  describe('getMeterStart', () => {
    it('returns the earliest register reading in kWh', () => {
      const meterValues = [
        whMeterValue('2026-12-09T05:15:40Z', 3000),
        whMeterValue('2026-12-09T05:15:30Z', 1500),
      ];
      expect(MeterValueUtils.getMeterStart(meterValues)).toBe(1.5);
    });

    it('sums phase-tagged register readings', () => {
      const meterValues = [phasedWhMeterValue('2026-12-09T05:15:30Z', 1000, 1000, 1000)];
      expect(MeterValueUtils.getMeterStart(meterValues)).toBe(3);
    });

    it('returns null when there is no register reading', () => {
      const meterValues = [
        makeMeterValue(
          '2025-05-29T12:01:00Z',
          OCPP2_0_1.MeasurandEnumType.Energy_Active_Import_Interval,
          5,
        ),
      ];
      expect(MeterValueUtils.getMeterStart(meterValues)).toBeNull();
      expect(MeterValueUtils.getMeterStart([])).toBeNull();
    });

    it('ignores readings outside the transaction contexts', () => {
      const clockReading = {
        timestamp: '2026-12-09T05:15:20Z',
        sampledValue: [
          { ...whRegister(100), context: OCPP2_0_1.ReadingContextEnumType.Sample_Clock },
        ],
      } as OCPP2_0_1.MeterValueType;
      const meterValues = [clockReading, whMeterValue('2026-12-09T05:15:30Z', 1500)];
      expect(MeterValueUtils.getMeterStart(meterValues)).toBe(1.5);
    });
  });
});
