import { randomUUID } from 'crypto';
import { GuidanceResponse } from 'fhir/r4';
import { isPlainObject } from 'lodash';
import type { FilterQuery } from 'mongoose';
import config from '../config';
import { MedicationDispensingDenialReason } from '../fhir/dispensingAuthorizationCodes';
import {
  Medication,
  MedicationDispensingAuthorization,
  RemsCase,
  Requirement,
  medicationCollection,
  remsCaseCollection
} from '../fhir/models';
import GuidanceResponseModel from './schemas/resources/GuidanceResponse';
import { getDispensingRequirementStatuses } from './dispensingRequirements';

export type DispensingCaseLookup =
  | { case_number: string }
  | {
      patientFirstName: string;
      patientLastName: string;
      patientDOB: string;
      drugCode: string;
    };

type DispensingOutcome =
  | { status: 'success' }
  | { status: 'data-required' | 'failure'; denialReasons: MedicationDispensingDenialReason[] };

export type MedicationDispensingDecision = DispensingOutcome & {
  remsCase: RemsCase | null;
};

export class RemsCaseChangedError extends Error {}

const denialRulesInPriorityOrder: ReadonlyArray<{
  stakeholderTypes: readonly string[];
  code: MedicationDispensingDenialReason['code'];
}> = [
  { stakeholderTypes: ['patient'], code: 'patient-not-enrolled' },
  { stakeholderTypes: ['prescriber'], code: 'prescriber-not-certified' },
  { stakeholderTypes: ['pharmacist', 'pharmacy'], code: 'pharmacy-not-certified' }
];

export async function evaluateMedicationDispensingAuthorization(
  caseLookup: DispensingCaseLookup,
  remsCase: RemsCase | null
): Promise<MedicationDispensingDecision> {
  if (!remsCase && 'case_number' in caseLookup) {
    const denialReason: MedicationDispensingDenialReason = {
      code: 'case-invalid',
      diagnosticDetail: `Case ${caseLookup.case_number} was not found`
    };
    return { status: 'data-required', remsCase, denialReasons: [denialReason] };
  }

  const rxNormCode =
    remsCase?.drugCode ?? ('drugCode' in caseLookup ? caseLookup.drugCode : undefined);
  const medicationRecord = await findMedicationRecord(rxNormCode, remsCase?.drugNdcCode);
  const { requirements = [] } = medicationRecord ?? {};
  if (
    !medicationRecord ||
    !Array.isArray(requirements) ||
    !requirements.every(hasValidDispensingFields)
  ) {
    const denialReason: MedicationDispensingDenialReason = {
      code: 'program-error',
      diagnosticDetail: medicationRecord
        ? 'Medication has invalid dispensing requirements'
        : 'Medication is not configured in this REMS Admin'
    };
    return { status: 'failure', remsCase, denialReasons: [denialReason] };
  }

  if (!remsCase) {
    return requirements.length === 0
      ? { status: 'success', remsCase }
      : { status: 'data-required', remsCase, denialReasons: [{ code: 'patient-not-enrolled' }] };
  }

  if (remsCase.metRequirements != null && !Array.isArray(remsCase.metRequirements)) {
    return {
      status: 'failure',
      remsCase,
      denialReasons: [
        { code: 'program-error', diagnosticDetail: 'REMS case has invalid requirements' }
      ]
    };
  }

  return {
    remsCase,
    ...evaluateMedicationDispensingRequirements(requirements, remsCase.metRequirements ?? [])
  };
}

function hasValidDispensingFields(requirement: Requirement): boolean {
  if (!isPlainObject(requirement)) return false;

  const { requiredToDispense, name, stakeholderType } = requirement;
  if (requiredToDispense === undefined || requiredToDispense === false) return true;
  return (
    requiredToDispense === true &&
    typeof name === 'string' &&
    name.trim().length > 0 &&
    (stakeholderType === undefined || typeof stakeholderType === 'string')
  );
}

async function findMedicationRecord(
  rxNormCode?: string,
  ndcCode?: string
): Promise<Pick<Medication, 'requirements'> | null> {
  // Inspect the stored flags before Mongoose can coerce them or drop invalid values.
  const medicationRecord = rxNormCode
    ? await medicationCollection.findOne({ code: rxNormCode }, 'requirements').lean().exec()
    : null;
  if (medicationRecord || !ndcCode) return medicationRecord;
  return medicationCollection.findOne({ ndcCode }, 'requirements').lean().exec();
}

function evaluateMedicationDispensingRequirements(
  requirements: readonly Requirement[],
  caseRequirements: RemsCase['metRequirements']
): DispensingOutcome {
  // For FHIR, any completed case entry with the requirement's name counts.
  const completedEntries = caseRequirements.filter(entry => entry?.completed === true);
  const requirementStatuses = getDispensingRequirementStatuses(requirements, completedEntries);
  const denialGroups = denialRulesInPriorityOrder.map(rule => ({
    ...rule,
    reasons: [] as MedicationDispensingDenialReason[]
  }));

  for (const { requirement, completed } of requirementStatuses) {
    if (completed) continue;
    const { name, stakeholderType } = requirement;
    const stakeholder = stakeholderType?.toLowerCase() ?? '';
    const group = denialGroups.find(({ stakeholderTypes }) =>
      stakeholderTypes.includes(stakeholder)
    );
    if (!group) {
      const denialReason: MedicationDispensingDenialReason = {
        code: 'program-error',
        requirementName: name,
        diagnosticDetail: 'Unsupported dispensing requirement stakeholder'
      };
      return { status: 'failure', denialReasons: [denialReason] };
    }
    group.reasons.push({ code: group.code, requirementName: name });
  }

  const denialReasons = denialGroups.flatMap(({ reasons }) => reasons);
  return denialReasons.length ? { status: 'data-required', denialReasons } : { status: 'success' };
}

export function createMedicationDispensingAuthorization(
  pharmacy: Pick<MedicationDispensingAuthorization, 'pharmacyId' | 'pharmacyIdentifiers'>,
  guidanceResponseId: string,
  issuedAt: Date
): MedicationDispensingAuthorization {
  const expiresAt = new Date(issuedAt);
  expiresAt.setUTCDate(expiresAt.getUTCDate() + config.dispensingAuthorization.validityDays);
  return {
    rda: 'RDA-' + randomUUID().replace(/-/g, '').toUpperCase(),
    pharmacyId: pharmacy.pharmacyId,
    pharmacyIdentifiers: pharmacy.pharmacyIdentifiers,
    effectiveDate: issuedAt.toISOString().split('T')[0],
    expirationDate: expiresAt.toISOString().split('T')[0],
    guidanceResponseId,
    issuedAt
  };
}

export async function saveMedicationDispensingDecision(
  guidanceResponse: GuidanceResponse,
  remsCase: RemsCase | null,
  authorization?: MedicationDispensingAuthorization
): Promise<void> {
  const pharmacyIdentifiers = authorization?.pharmacyIdentifiers;
  await GuidanceResponseModel.create({
    ...guidanceResponse,
    dispensingAuthorizationIssued: authorization ? true : undefined,
    dispensingPharmacyIdentifiers:
      !remsCase && pharmacyIdentifiers?.length ? pharmacyIdentifiers : undefined
  });
  if (!remsCase || !authorization) return;

  try {
    await saveAuthorizationInRemsCase(remsCase, authorization);
  } catch (error) {
    const { guidanceResponseId } = authorization;
    if (!(error instanceof RemsCaseChangedError)) {
      // The case update may have succeeded before the connection failed.
      const authorizationSaved = await remsCaseCollection.exists({
        _id: remsCase._id,
        'dispenseAuthorizations.guidanceResponseId': guidanceResponseId
      });
      if (authorizationSaved) return;
    }

    await GuidanceResponseModel.deleteOne({ id: guidanceResponseId });
    throw error;
  }
}

async function saveAuthorizationInRemsCase(
  remsCase: RemsCase,
  authorization: MedicationDispensingAuthorization
): Promise<void> {
  const { pharmacyId } = authorization;
  const { matchedCount } = await remsCaseCollection.updateOne(
    matchRemsCaseDispensingFields(remsCase),
    {
      $set: { currentPharmacyId: pharmacyId },
      $addToSet: { pharmacyHistory: pharmacyId },
      $push: { dispenseAuthorizations: authorization }
    },
    { runValidators: true }
  );
  if (!matchedCount) {
    throw new RemsCaseChangedError('REMS case changed before the authorization could be saved');
  }
}

function matchRemsCaseDispensingFields(remsCase: RemsCase): FilterQuery<RemsCase> {
  // Compare stored values directly so Mongoose cannot recast identifiers on imported cases.
  const fields = ['drugCode', 'drugNdcCode', 'currentPrescriberId', 'currentPharmacyId'] as const;
  const unchangedFields = fields.map(field => ({
    $eq: [{ $ifNull: ['$' + field, null] }, { $literal: remsCase[field] ?? null }]
  }));
  const evaluatedRequirements = (remsCase.metRequirements ?? []).map(requirement => [
    requirement?.requirementName ?? null,
    requirement?.stakeholderId ?? null,
    requirement?.completed === true
  ]);
  const storedRequirements = {
    $map: {
      input: { $ifNull: ['$metRequirements', []] },
      as: 'requirement',
      in: [
        { $ifNull: ['$$requirement.requirementName', null] },
        { $ifNull: ['$$requirement.stakeholderId', null] },
        { $eq: ['$$requirement.completed', true] }
      ]
    }
  };
  return {
    _id: remsCase._id,
    $expr: {
      $and: [...unchangedFields, { $eq: [storedRequirements, { $literal: evaluatedRequirements }] }]
    }
  };
}
