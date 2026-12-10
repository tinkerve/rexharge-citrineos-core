// SPDX-FileCopyrightText: 2025 Contributors to the CitrineOS Project
//
// SPDX-License-Identifier: Apache-2.0

import { OCPP1_6, OCPP2_0_1 } from '@citrineos/base';
import { MeterValue } from '../../model/TransactionEvent';
import { MeterValueMapper as Ocpp16MeterValueMapper } from '../1.6/MeterValueMapper';

export class MeterValueMapper {
  static toMeterValueType(meterValue: MeterValue): OCPP2_0_1.MeterValueType {
    return {
      timestamp: meterValue.timestamp,
      sampledValue: MeterValueMapper.toSampledValueTypes(meterValue.sampledValue),
      customData: meterValue.customData,
    };
  }

  static toSampledValueTypes(
    sampledValues: any,
  ): [OCPP2_0_1.SampledValueType, ...OCPP2_0_1.SampledValueType[]] {
    if (!(sampledValues instanceof Array) || sampledValues.length === 0) {
      throw new Error(`Invalid sampledValues: ${JSON.stringify(sampledValues)}`);
    }

    const sampledValueTypes: OCPP2_0_1.SampledValueType[] = [];
    for (const sampledValue of sampledValues) {
      sampledValueTypes.push({
        value: sampledValue.value,
        context: sampledValue.context,
        measurand: sampledValue.measurand,
        phase: sampledValue.phase,
        location: sampledValue.location,
        signedMeterValue: sampledValue.signedMeterValue
          ? {
              signedMeterData: sampledValue.signedMeterValue.signedMeterData,
              signingMethod: sampledValue.signedMeterValue.signingMethod,
              encodingMethod: sampledValue.signedMeterValue.encodingMethod,
              publicKey: sampledValue.signedMeterValue.publicKey,
              customData: sampledValue.signedMeterValue.customData,
            }
          : undefined,
        unitOfMeasure: sampledValue.unitOfMeasure
          ? {
              unit: sampledValue.unitOfMeasure.unit,
              multiplier: sampledValue.unitOfMeasure.multiplier,
              customData: sampledValue.unitOfMeasure.customData,
            }
          : MeterValueMapper.fromOcpp16Unit(sampledValue.unit),
        customData: sampledValue.customData,
      });
    }
    return sampledValueTypes as [OCPP2_0_1.SampledValueType, ...OCPP2_0_1.SampledValueType[]];
  }

  /**
   * OCPP 1.6 meter values are stored as received, with the unit at the top level of the sampled
   * value. Map it into unitOfMeasure as upstream citrineos-core ad1c7f547 does (multiplier 0:
   * OCPP 1.6 has no multiplier). A missing or unknown unit gives no unitOfMeasure (read as Wh).
   */
  private static fromOcpp16Unit(unit: unknown): OCPP2_0_1.UnitOfMeasureType | undefined {
    const nativeUnit = Ocpp16MeterValueMapper.fromUnitEnumType(
      unit as OCPP1_6.MeterValuesRequestUnit | undefined,
    );
    return nativeUnit ? { unit: nativeUnit, multiplier: 0 } : undefined;
  }
}
