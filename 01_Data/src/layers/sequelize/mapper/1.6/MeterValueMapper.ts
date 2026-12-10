// SPDX-FileCopyrightText: 2025 Contributors to the CitrineOS Project
//
// SPDX-License-Identifier: Apache-2.0

import { OCPP1_6 } from '@citrineos/base';

/**
 * OCPP 1.6 meter value mapping. Only the unit mapping of upstream citrineos-core ad1c7f547's
 * mapper/1.6/MeterValueMapper.ts is ported: OCPP 1.6 sends the unit at the top level of a
 * sampled value, and it must reach unitOfMeasure.unit for kWh to be calculated correctly.
 */
export class MeterValueMapper {
  /**
   * Converts an OCPP 1.6 MeterValuesRequestUnit to the native unit string used in
   * unitOfMeasure.unit. Returns undefined for a missing or unknown unit, which MeterValueUtils
   * reads as Wh (the OCPP 1.6 default).
   */
  static fromUnitEnumType(unit?: OCPP1_6.MeterValuesRequestUnit | null): string | undefined {
    if (!unit) return undefined;

    switch (unit) {
      case OCPP1_6.MeterValuesRequestUnit.Wh:
        return 'Wh';
      case OCPP1_6.MeterValuesRequestUnit.kWh:
        return 'kWh';
      case OCPP1_6.MeterValuesRequestUnit.varh:
        return 'varh';
      case OCPP1_6.MeterValuesRequestUnit.kvarh:
        return 'kvarh';
      case OCPP1_6.MeterValuesRequestUnit.W:
        return 'W';
      case OCPP1_6.MeterValuesRequestUnit.kW:
        return 'kW';
      case OCPP1_6.MeterValuesRequestUnit.VA:
        return 'VA';
      case OCPP1_6.MeterValuesRequestUnit.kVA:
        return 'kVA';
      case OCPP1_6.MeterValuesRequestUnit.var:
        return 'var';
      case OCPP1_6.MeterValuesRequestUnit.kvar:
        return 'kvar';
      case OCPP1_6.MeterValuesRequestUnit.A:
        return 'A';
      case OCPP1_6.MeterValuesRequestUnit.V:
        return 'V';
      case OCPP1_6.MeterValuesRequestUnit.K:
        return 'K';
      case OCPP1_6.MeterValuesRequestUnit.Celcius:
      case OCPP1_6.MeterValuesRequestUnit.Celsius:
        return 'Celsius';
      case OCPP1_6.MeterValuesRequestUnit.Fahrenheit:
        return 'Fahrenheit';
      case OCPP1_6.MeterValuesRequestUnit.Percent:
        return 'Percent';
      default:
        return undefined;
    }
  }
}
