import { ServerError } from '@projecttacoma/node-fhir-server-core';
import {
  FhirResource,
  HealthcareService,
  Identifier,
  Medication,
  MedicationRequest,
  Parameters,
  ParametersParameter,
  Patient
} from 'fhir/r4';

type RemsOperation = '$rems-rda' | '$rems-etasu';
const FHIR_LOGICAL_ID_PATTERN = /^[A-Za-z0-9.-]{1,64}$/;
const RXNORM_SYSTEM = 'http://www.nlm.nih.gov/research/umls/rxnorm';

export function parseMedicationDispensingRequest(resource?: Parameters) {
  const operation = '$rems-rda';
  const parameters = readRequestParameters(resource, operation);
  const findUniqueParameter = (name: string) => {
    const [parameter, duplicate] = parameters.filter(parameter => parameter?.name === name);
    requireValidInput(!duplicate, `$rems-rda accepts only one '${name}' parameter`, 'invalid');
    return parameter;
  };
  const pharmacy = findUniqueParameter('pharmacy')?.resource;
  requireValidInput(
    isHealthcareServiceWithId(pharmacy),
    "$rems-rda requires a 'pharmacy' parameter (HealthcareService with id)"
  );
  const pharmacyReference = `HealthcareService/${pharmacy.id}`;
  const pharmacyIdentifiers = readPharmacyIdentifiers(pharmacy.identifier);

  const patientResource = findUniqueParameter('patient')?.resource;
  const patient = patientResource?.resourceType === 'Patient' ? patientResource : undefined;
  const medication = findUniqueParameter('medication')?.resource;
  const caseNumberParameter = findUniqueParameter('caseNumber');
  const requestIdentifierParameter = findUniqueParameter('requestIdentifier');
  const requestIdentifier = requestIdentifierParameter?.valueIdentifier;
  if (requestIdentifierParameter) {
    const invalidField = invalidRequestIdentifierField(requestIdentifier);
    requireValidInput(
      !invalidField,
      `'${invalidField}' is invalid in the FHIR request identifier`,
      'invalid'
    );
  }

  const caseNumber = readCaseNumber(caseNumberParameter);
  const requestFields = { patient, requestIdentifier, pharmacyReference, pharmacyIdentifiers };
  if (caseNumber) return { caseLookup: { case_number: caseNumber }, ...requestFields };

  requireValidInput(
    patient &&
      (medication?.resourceType === 'Medication' ||
        medication?.resourceType === 'MedicationRequest'),
    `${operation} requires 'caseNumber' or both 'patient' and 'medication'`
  );
  return {
    caseLookup: {
      ...readPatientDemographics(patient, operation),
      drugCode: readRequiredRxNormCode(medication, operation)
    },
    ...requestFields
  };
}

export function parseEtasuRequest(resource?: Parameters) {
  const operation = '$rems-etasu';
  const parameters = readRequestParameters(resource, operation);
  let patient: Patient | undefined;
  let medication: Medication | MedicationRequest | undefined;
  let caseNumberParameter: ParametersParameter | undefined;
  let pharmacyReference: string | undefined;
  let requestIdentifier: Identifier | undefined;

  for (const parameter of parameters) {
    const resource = parameter?.resource;
    if (parameter?.name === 'patient' && resource?.resourceType === 'Patient') {
      patient = resource;
    } else if (
      parameter?.name === 'medication' &&
      (resource?.resourceType === 'Medication' || resource?.resourceType === 'MedicationRequest')
    ) {
      medication = resource;
    } else if (parameter?.name === 'caseNumber') {
      caseNumberParameter = parameter;
    } else if (parameter?.name === 'pharmacy' && isHealthcareServiceWithId(resource)) {
      pharmacyReference = `HealthcareService/${resource.id}`;
    } else if (parameter?.name === 'requestIdentifier') {
      const identifier = parameter.valueIdentifier;
      if (!invalidRequestIdentifierField(identifier)) requestIdentifier = identifier;
    }
  }

  const caseNumber = readCaseNumber(caseNumberParameter);
  const requestFields = { patient, pharmacyReference, requestIdentifier };
  if (caseNumber) return { caseLookup: { case_number: caseNumber }, ...requestFields };

  requireValidInput(
    patient && medication,
    `${operation} requires 'caseNumber' or both 'patient' and 'medication'`
  );
  return {
    caseLookup: {
      ...readPatientDemographics(patient, operation),
      drugCode: readRequiredRxNormCode(medication, operation)
    },
    ...requestFields
  };
}

function readRequestParameters(resource: Parameters | undefined, operation: RemsOperation) {
  const parameters = resource?.parameter;
  requireValidInput(
    resource?.resourceType === 'Parameters' && Array.isArray(parameters),
    `${operation} requires a FHIR Parameters resource`
  );
  return parameters;
}

function readCaseNumber(parameter?: ParametersParameter) {
  const caseNumber = parameter?.valueString;
  requireValidInput(
    !parameter || (typeof caseNumber === 'string' && caseNumber.trim()),
    "'caseNumber' must be a non-empty string",
    'invalid'
  );
  return caseNumber;
}

function readPatientDemographics(patient: Patient, operation: RemsOperation) {
  const name = patient.name?.[0];
  const givenNames = name?.given;
  const patientFirstName = Array.isArray(givenNames) ? givenNames[0] : undefined;
  const patientLastName = name?.family;
  const patientDOB = patient.birthDate;
  requireValidInput(
    typeof patientFirstName === 'string' &&
      patientFirstName.trim() &&
      typeof patientLastName === 'string' &&
      patientLastName.trim() &&
      typeof patientDOB === 'string' &&
      patientDOB.trim(),
    `${operation} requires 'patient' given name, family name and birthDate`
  );

  return { patientFirstName, patientLastName, patientDOB };
}

function readRequiredRxNormCode(
  medication: Medication | MedicationRequest,
  operation: RemsOperation
): string {
  const codings = readMedicationCodings(medication);
  const rxNormCodes = new Set<string>();
  for (const coding of Array.isArray(codings) ? codings : []) {
    if (coding?.system === RXNORM_SYSTEM && typeof coding.code === 'string' && coding.code.trim()) {
      rxNormCodes.add(coding.code);
    }
  }
  requireValidInput(
    rxNormCodes.size <= 1,
    `${operation} requires a single distinct RxNorm code in 'medication'`,
    'invalid'
  );
  const [drugCode] = rxNormCodes;
  requireValidInput(drugCode, `${operation} requires an RxNorm code in 'medication'`);
  return drugCode;
}

function readMedicationCodings(medication: Medication | MedicationRequest) {
  if (medication.resourceType === 'Medication') return medication.code?.coding;
  if (medication.medicationCodeableConcept) return medication.medicationCodeableConcept.coding;

  const reference = medication.medicationReference?.reference;
  const { contained } = medication;
  if (typeof reference !== 'string' || !reference.startsWith('#') || !Array.isArray(contained)) {
    return;
  }

  const id = reference.slice(1);
  const resource = contained.find(resource => resource?.id === id);
  return resource?.resourceType === 'Medication' ? resource.code?.coding : undefined;
}

function readPharmacyIdentifiers(identifiers: unknown = []): Identifier[] {
  requireValidInput(
    Array.isArray(identifiers),
    "The 'pharmacy' identifier field must be an array",
    'invalid'
  );
  requireValidInput(
    identifiers.every(
      identifier =>
        typeof identifier === 'object' &&
        identifier !== null &&
        !Array.isArray(identifier) &&
        isValidStringField(identifier, 'system') &&
        isValidStringField(identifier, 'value')
    ),
    "The 'pharmacy' identifier array must contain FHIR Identifier objects",
    'invalid'
  );
  return identifiers;
}

function isHealthcareServiceWithId(
  resource?: FhirResource
): resource is HealthcareService & { id: string } {
  return (
    resource?.resourceType === 'HealthcareService' &&
    typeof resource.id === 'string' &&
    FHIR_LOGICAL_ID_PATTERN.test(resource.id)
  );
}

function isValidStringField(input: object, field: string): boolean {
  // The field may be omitted. A supplied value must be a nonblank string.
  if (!(field in input)) return true;

  const value: unknown = Reflect.get(input, field);
  return typeof value === 'string' && value.trim().length > 0;
}

function invalidRequestIdentifierField(identifier?: Identifier): string | undefined {
  if (!identifier || typeof identifier !== 'object' || Array.isArray(identifier)) {
    return 'requestIdentifier';
  }

  for (const field of ['system', 'value', 'use']) {
    if (!isValidStringField(identifier, field)) return `requestIdentifier.${field}`;
  }
  for (const field of ['type', 'period', 'assigner'] as const) {
    if (!(field in identifier)) continue;
    const value = identifier[field];
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return `requestIdentifier.${field}`;
    }
  }
  const { assigner } = identifier;
  if (assigner) {
    const field = ['reference', 'type', 'display'].find(
      field => !isValidStringField(assigner, field)
    );
    if (field) return `requestIdentifier.assigner.${field}`;
  }
}

export function requireValidInput(
  condition: unknown,
  diagnostics: string,
  issueCode: 'required' | 'invalid' = 'required'
): asserts condition {
  if (condition) return;
  throw new ServerError(diagnostics, {
    statusCode: 400,
    issue: [{ code: issueCode, severity: 'error', diagnostics }]
  });
}
