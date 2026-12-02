import {
  GuidanceResponse,
  Identifier,
  OperationOutcome,
  Parameters,
  ParametersParameter,
  Patient
} from 'fhir/r4';
import config from '../config';
import type { MedicationDispensingDecision } from '../lib/dispensingAuthorization';
import container from '../lib/winston';
import { dispensingCodes } from './dispensingAuthorizationCodes';
import { MedicationDispensingAuthorization, RemsCase } from './models';

type EtasuCase = Pick<
  RemsCase,
  | 'drugName'
  | 'case_number'
  | 'status'
  | 'drugCode'
  | 'patientFirstName'
  | 'patientLastName'
  | 'patientDOB'
  | 'metRequirements'
  | 'remsPatientId'
>;

interface DispensingResponseDetails {
  decision: MedicationDispensingDecision;
  evaluatedAt: Date;
  requestIdentifier?: Identifier;
  responseId: string;
  patient?: Patient;
  pharmacyReference: string;
  authorization?: Pick<
    MedicationDispensingAuthorization,
    'rda' | 'effectiveDate' | 'expirationDate'
  >;
}

const MODULE_URI = 'https://build.fhir.org/ig/HL7/fhir-medication-rems-ig/';
const DATA_ABSENT_REASON_URL = 'http://hl7.org/fhir/StructureDefinition/data-absent-reason';
const PATIENT_OR_GROUP_REFERENCE = /(?:^|\/)(?:Patient|Group)\/[^/]+(?:\/_history\/[^/]+)?$/;

export class GuidanceResponseUtilities {
  static logger = container.get('application');

  static createEtasuGuidanceResponse(
    etasu: EtasuCase | null,
    patient: Patient | undefined,
    decision?: MedicationDispensingDecision,
    responseMetadata?: {
      evaluatedAt: Date;
      pharmacyReference?: string;
      requestIdentifier?: Identifier;
    }
  ): Parameters {
    const status =
      !etasu && decision?.status === 'success' ? 'success' : this.translateStatus(etasu?.status);
    const guidanceResponse: GuidanceResponse = {
      resourceType: 'GuidanceResponse',
      status,
      moduleUri: MODULE_URI
    };
    if (patient?.id) guidanceResponse.subject = { reference: 'Patient/' + patient.id };

    const outputParameters = this.processEtasuRequirements(etasu);
    const denial = formatDenial(decision);
    if (denial) {
      // Request Generator reads this array. PIMS treats case_number as metadata.
      outputParameters.parameter ??= [formatCaseNumberParameter(etasu)];
      guidanceResponse.evaluationMessage = [{ reference: '#' + denial.outcome.id }];
      guidanceResponse.note = denial.note;
    } else if (etasu?.status === 'Pending' && decision?.status === 'success') {
      guidanceResponse.note = [
        { text: 'The REMS case is pending. No dispensing requirements are outstanding.' }
      ];
    }
    if (outputParameters.parameter) {
      guidanceResponse.outputParameters = { reference: '#' + outputParameters.id };
      guidanceResponse.contained = denial ? [outputParameters, denial.outcome] : [outputParameters];
    }

    const parameter: ParametersParameter[] = [{ name: 'rems-etasu', resource: guidanceResponse }];
    if (responseMetadata) {
      const { evaluatedAt, pharmacyReference, requestIdentifier } = responseMetadata;
      guidanceResponse.occurrenceDateTime = evaluatedAt.toISOString();
      if (requestIdentifier) guidanceResponse.requestIdentifier = requestIdentifier;
      const remsPatientId = caseText(etasu?.remsPatientId);
      if (remsPatientId) {
        parameter.push({ name: 'rems_patient_id', valueString: remsPatientId });
      }
      if (pharmacyReference) {
        parameter.push({ name: 'pharmacy', valueReference: { reference: pharmacyReference } });
      }
    }
    return { resourceType: 'Parameters', parameter };
  }

  static createDispensingGuidanceResponse(details: DispensingResponseDetails): GuidanceResponse {
    const { decision, authorization, responseId, evaluatedAt, requestIdentifier } = details;
    const rdaOutputParameters = formatDispensingOutput(details);
    const denial = formatDenial(decision);
    const patientId = details.patient?.id;
    const hasPatientId = typeof patientId === 'string' && patientId.length > 0;
    const auditPatient =
      authorization && details.patient && !decision.remsCase && !hasPatientId
        ? createContainedPatient(details.patient)
        : undefined;
    const subjectReference = hasPatientId
      ? 'Patient/' + patientId
      : auditPatient
      ? '#' + auditPatient.id
      : undefined;
    const authorizationIdentifier = authorization && {
      type: { coding: [dispensingCodes.identifierType] },
      system: config.dispensingAuthorization.identifierSystem,
      value: authorization.rda
    };

    return {
      resourceType: 'GuidanceResponse',
      id: responseId,
      moduleUri: MODULE_URI,
      status: decision.status,
      occurrenceDateTime: evaluatedAt.toISOString(),
      contained: [
        rdaOutputParameters,
        ...(denial ? [denial.outcome] : []),
        ...(auditPatient ? [auditPatient] : [])
      ],
      outputParameters: { reference: '#' + rdaOutputParameters.id },
      ...(authorizationIdentifier && { identifier: [authorizationIdentifier] }),
      ...(requestIdentifier && { requestIdentifier }),
      ...(subjectReference && { subject: { reference: subjectReference } }),
      ...(denial && {
        evaluationMessage: [{ reference: '#' + denial.outcome.id }],
        note: denial.note
      })
    };
  }

  static translateStatus(etasuStatus: string | undefined) {
    if (etasuStatus === 'Pending') return 'data-required';
    if (etasuStatus === 'Approved') return 'success';
    return 'failure';
  }

  static processEtasuRequirements(etasu: EtasuCase | null): Parameters {
    const output: Parameters = { resourceType: 'Parameters', id: 'etasuOutputParameters' };
    const requirements = formatRequirementParameters(etasu?.metRequirements);
    if (requirements.length) {
      requirements.push(formatCaseNumberParameter(etasu));
      output.parameter = requirements;
    }
    return output;
  }
}

function createContainedPatient(patient: Patient): Patient {
  const name = patient.name?.[0];
  return {
    resourceType: 'Patient',
    id: 'rdaPatient',
    name: [{ given: name?.given?.slice(0, 1), family: name?.family }],
    birthDate: patient.birthDate
  };
}

function formatDispensingOutput({
  decision: { remsCase, medicationCoding },
  pharmacyReference,
  authorization
}: DispensingResponseDetails): Parameters {
  const parameter: ParametersParameter[] = [];
  if (remsCase) parameter.push(formatCaseNumberParameter(remsCase));
  if (medicationCoding) {
    parameter.push({ name: 'medication', valueCodeableConcept: { coding: [medicationCoding] } });
  }
  const remsPatientId = caseText(remsCase?.remsPatientId);
  if (remsPatientId) {
    parameter.push({ name: 'rems_patient_id', valueString: remsPatientId });
  }
  if (authorization) {
    parameter.push({
      name: 'authorizationPeriod',
      valuePeriod: { start: authorization.effectiveDate, end: authorization.expirationDate }
    });
  }
  parameter.push({ name: 'pharmacy', valueReference: { reference: pharmacyReference } });
  const requirements = formatRequirementParameters(remsCase?.metRequirements, 'patient-or-group');
  return {
    resourceType: 'Parameters',
    id: 'rdaOutputParameters',
    parameter: parameter.concat(requirements)
  };
}

function formatCaseNumberParameter(
  remsCase: Pick<RemsCase, 'case_number'> | null
): ParametersParameter {
  const caseNumber = caseText(remsCase?.case_number);
  if (caseNumber) return { name: 'case_number', valueString: caseNumber };
  return {
    name: 'case_number',
    _valueString: {
      extension: [
        { url: DATA_ABSENT_REASON_URL, valueCode: remsCase ? 'unknown' : 'not-applicable' }
      ]
    }
  };
}

// Imported cases can contain numbers in fields declared as strings by the case schema.
function caseText(value: unknown): string | undefined {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
}

function formatRequirementParameters(
  metRequirements: RemsCase['metRequirements'] | undefined,
  subjects: 'all-stakeholders' | 'patient-or-group' = 'all-stakeholders'
): ParametersParameter[] {
  const parameters: ParametersParameter[] = [];
  if (!Array.isArray(metRequirements)) return parameters;
  for (const requirement of metRequirements) {
    const name = caseText(requirement?.requirementName);
    const reference = caseText(requirement?.stakeholderId);
    const showSubject =
      subjects === 'all-stakeholders' || PATIENT_OR_GROUP_REFERENCE.test(reference ?? '');
    parameters.push({
      name: name || 'requirement' + (parameters.length + 1),
      resource: {
        resourceType: 'GuidanceResponse',
        status: requirement?.completed === true ? 'success' : 'data-required',
        moduleUri: MODULE_URI,
        ...(showSubject && { subject: { reference } }),
        note: [{ text: name || 'unknown' }]
      }
    });
  }
  return parameters;
}

function formatDenial(decision?: MedicationDispensingDecision) {
  if (!decision || decision.status === 'success' || !decision.denialReasons.length) return;

  const reasons = decision.denialReasons;
  const outcome: OperationOutcome = {
    resourceType: 'OperationOutcome',
    id: 'outcome',
    issue: reasons.map(({ code, requirementName, diagnosticDetail }) => {
      const { issueCode, display } = dispensingCodes.denialReasonDefinitions[code];
      const detail = diagnosticDetail || requirementName;
      return {
        severity: 'error',
        code: issueCode,
        details: {
          coding: [{ system: dispensingCodes.denialReasonSystem, code, display }],
          ...(requirementName && { text: requirementName })
        },
        diagnostics: detail ? `${display}: ${detail}` : display
      };
    })
  };
  const summary = dispensingCodes.denialReasonDefinitions[reasons[0].code].display;
  const remaining = reasons.length - 1;
  return { outcome, note: [{ text: remaining ? `${summary} (+${remaining} more)` : summary }] };
}
