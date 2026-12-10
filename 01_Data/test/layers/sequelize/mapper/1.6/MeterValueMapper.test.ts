// SPDX-FileCopyrightText: 2025 Contributors to the CitrineOS Project
//
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from '@jest/globals';
import { OCPP1_6 } from '@citrineos/base';
import { MeterValueMapper } from '../../../../../src/layers/sequelize/mapper/1.6';

describe('OCPP 1.6 MeterValueMapper.fromUnitEnumType', () => {
  it.each([
    [OCPP1_6.MeterValuesRequestUnit.Wh, 'Wh'],
    [OCPP1_6.MeterValuesRequestUnit.kWh, 'kWh'],
    [OCPP1_6.MeterValuesRequestUnit.varh, 'varh'],
    [OCPP1_6.MeterValuesRequestUnit.kvarh, 'kvarh'],
    [OCPP1_6.MeterValuesRequestUnit.W, 'W'],
    [OCPP1_6.MeterValuesRequestUnit.Celcius, 'Celsius'],
    [OCPP1_6.MeterValuesRequestUnit.Celsius, 'Celsius'],
    [OCPP1_6.MeterValuesRequestUnit.Percent, 'Percent'],
  ])('maps %s to %s', (unit, expected) => {
    expect(MeterValueMapper.fromUnitEnumType(unit)).toBe(expected);
  });

  it('returns undefined for a missing or unknown unit', () => {
    expect(MeterValueMapper.fromUnitEnumType(undefined)).toBeUndefined();
    expect(MeterValueMapper.fromUnitEnumType(null)).toBeUndefined();
    expect(
      MeterValueMapper.fromUnitEnumType('MWh' as OCPP1_6.MeterValuesRequestUnit),
    ).toBeUndefined();
  });
});
