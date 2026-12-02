import { randomUUID } from 'crypto';
import { Coding, GuidanceResponse, Patient } from 'fhir/r4';
import { isPlainObject } from 'lodash';
import type { FilterQuery, Types } from 'mongoose';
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
import { getPharmacyNpis, matchesPharmacyEnrollment } from './pharmacyIdentity';

export type DispensingMedication = Pick<
  Medication,
  'code' | 'codeSystem' | 'ndcCode' | 'name' | 'requirements'
>;

export type DispensingCaseLookup =
  | { case_number: string }
  | { patient: Patient; medication: DispensingMedication | null; coding: Coding };

export type RemsCaseSnapshot = Pick<
  RemsCase,
  | 'case_number'
  | 'remsPatientId'
  | 'status'
  | 'drugCode'
  | 'drugNdcCode'
  | 'drugName'
  | 'patientFirstName'
  | 'patientLastName'
  | 'patientDOB'
  | 'currentPrescriberId'
  | 'currentPharmacyId'
  | 'metRequirements'
> & { _id: Types.ObjectId };

type PharmacyIdentity = Pick<
  MedicationDispensingAuthorization,
  'pharmacyId' | 'pharmacyIdentifiers'
>;

type DispensingOutcome =
  | { status: 'success' }
  | { status: 'data-required' | 'failure'; denialReasons: MedicationDispensingDenialReason[] };

export type MedicationDispensingDecision = DispensingOutcome & {
  remsCase: RemsCaseSnapshot | null;
  medicationCoding?: Coding;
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
  remsCase: RemsCaseSnapshot | null,
  pharmacy?: PharmacyIdentity
): Promise<MedicationDispensingDecision> {
  if (!remsCase && 'case_number' in caseLookup) {
    const denialReason: MedicationDispensingDenialReason = {
      code: 'case-invalid',
      diagnosticDetail: `Case ${caseLookup.case_number} was not found`
    };
    return { status: 'data-required', remsCase, denialReasons: [denialReason] };
  }

  const medicationRecord = remsCase
    ? await findMedicationRecord(remsCase)
    : 'medication' in caseLookup
    ? caseLookup.medication
    : null;
  const ndc = remsCase?.drugNdcCode || medicationRecord?.ndcCode;
  const medicationCoding =
    'coding' in caseLookup
      ? caseLookup.coding
      : ndc
      ? { system: 'http://hl7.org/fhir/sid/ndc', code: ndc }
      : remsCase?.drugCode
      ? {
          system: medicationRecord?.codeSystem || 'http://www.nlm.nih.gov/research/umls/rxnorm',
          code: remsCase.drugCode
        }
      : undefined;
  const decisionFields = { remsCase, medicationCoding };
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
    return { status: 'failure', ...decisionFields, denialReasons: [denialReason] };
  }

  if (!remsCase) {
    if (!requirements.length) return { status: 'success', ...decisionFields };
    const requiresPatientEnrollment = requirements.some(
      requirement =>
        requirement.requiredToDispense === true && requirement.stakeholderType === 'patient'
    );
    const reason: MedicationDispensingDenialReason = requiresPatientEnrollment
      ? { code: 'patient-not-enrolled' }
      : {
          code: 'case-invalid',
          diagnosticDetail: 'No REMS case found for this patient and medication'
        };
    return { status: 'data-required', ...decisionFields, denialReasons: [reason] };
  }

  if (remsCase.metRequirements != null && !Array.isArray(remsCase.metRequirements)) {
    return {
      status: 'failure',
      ...decisionFields,
      denialReasons: [
        { code: 'program-error', diagnosticDetail: 'REMS case has invalid requirements' }
      ]
    };
  }

  return {
    ...decisionFields,
    ...evaluateMedicationDispensingRequirements(
      requirements,
      remsCase.metRequirements ?? [],
      pharmacy
    )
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
  remsCase: RemsCaseSnapshot
): Promise<Pick<Medication, 'requirements' | 'codeSystem' | 'ndcCode'> | null> {
  const { drugCode, drugNdcCode, drugName } = remsCase;
  const query = drugNdcCode ? { ndcCode: drugNdcCode } : { code: drugCode, name: drugName };
  // Inspect the stored flags before Mongoose can coerce or drop invalid values.
  return medicationCollection.findOne(query, 'requirements codeSystem ndcCode').lean().exec();
}

function evaluateMedicationDispensingRequirements(
  requirements: readonly Requirement[],
  caseRequirements: RemsCase['metRequirements'],
  pharmacy?: PharmacyIdentity
): DispensingOutcome {
  const completedEntries = caseRequirements.filter(entry => entry?.completed === true);
  const npis = getPharmacyNpis(pharmacy?.pharmacyIdentifiers);
  const requirementStatuses = getDispensingRequirementStatuses(
    requirements,
    completedEntries,
    (requirement, entry) => {
      const stakeholder = requirement.stakeholderType?.toLowerCase();
      if (!pharmacy || (stakeholder !== 'pharmacist' && stakeholder !== 'pharmacy')) return true;
      return matchesPharmacyEnrollment(entry, { reference: pharmacy.pharmacyId, npis });
    }
  );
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
  pharmacy: PharmacyIdentity,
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
  remsCase: RemsCaseSnapshot | null,
  authorization?: MedicationDispensingAuthorization
): Promise<void> {
  const pharmacyIdentifiers = authorization?.pharmacyIdentifiers;
  await GuidanceResponseModel.create({
    ...guidanceResponse,
    dispensingAuthorizationIssued: authorization && !remsCase ? true : undefined,
    dispensingPharmacyIdentifiers:
      !remsCase && pharmacyIdentifiers?.length ? pharmacyIdentifiers : undefined
  });
  if (!remsCase || !authorization) return;

  try {
    await saveAuthorizationInRemsCase(remsCase, authorization);
  } catch (error) {
    const { guidanceResponseId } = authorization;
    // The case update may have succeeded before the connection failed.
    const authorizationSaved =
      !(error instanceof RemsCaseChangedError) &&
      (await remsCaseCollection.exists({
        _id: remsCase._id,
        'dispenseAuthorizations.guidanceResponseId': guidanceResponseId
      }));
    if (!authorizationSaved) {
      await GuidanceResponseModel.deleteOne({ id: guidanceResponseId });
      throw error;
    }
  }

  // Identifier search must only publish authorizations recorded on the case.
  await GuidanceResponseModel.updateOne(
    { id: authorization.guidanceResponseId },
    { $set: { dispensingAuthorizationIssued: true } }
  );
}

async function saveAuthorizationInRemsCase(
  remsCase: RemsCaseSnapshot,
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

function matchRemsCaseDispensingFields(remsCase: RemsCaseSnapshot): FilterQuery<RemsCase> {
  // Compare stored values directly so Mongoose cannot recast identifiers on imported cases.
  const fields = ['drugCode', 'drugNdcCode', 'currentPrescriberId', 'currentPharmacyId'] as const;
  const unchangedFields = fields.map(field => ({
    $eq: [{ $ifNull: ['$' + field, null] }, { $literal: remsCase[field] ?? null }]
  }));
  const evaluatedRequirements = (remsCase.metRequirements ?? []).map(requirement => [
    requirement?.requirementName ?? null,
    requirement?.stakeholderId ?? null,
    requirement?.pharmacyNpi ?? null,
    requirement?.completed === true
  ]);
  const storedRequirements = {
    $map: {
      input: { $ifNull: ['$metRequirements', []] },
      as: 'requirement',
      in: [
        { $ifNull: ['$$requirement.requirementName', null] },
        { $ifNull: ['$$requirement.stakeholderId', null] },
        { $ifNull: ['$$requirement.pharmacyNpi', null] },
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
