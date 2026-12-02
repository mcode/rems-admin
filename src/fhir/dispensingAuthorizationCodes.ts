import { OperationOutcomeIssue } from 'fhir/r4';

const medicationRemsCodeSystem = 'http://hl7.org/fhir/us/medication-rems/CodeSystem/';
export const dispensingCodes = {
  identifierType: {
    system: medicationRemsCodeSystem + 'rems-identifier-type',
    code: 'rda',
    display: 'REMS Dispensing Authorization'
  },
  denialReasonSystem: medicationRemsCodeSystem + 'rems-reason',
  denialReasonDefinitions: {
    'patient-not-enrolled': {
      issueCode: 'business-rule',
      display: 'Patient enrollment or certification required'
    },
    'prescriber-not-certified': {
      issueCode: 'business-rule',
      display: 'Prescriber enrollment or certification required'
    },
    'pharmacy-not-certified': {
      issueCode: 'business-rule',
      display: 'Pharmacy enrollment or certification required'
    },
    'case-invalid': { issueCode: 'not-found', display: 'Case information incomplete or invalid' },
    'program-error': { issueCode: 'exception', display: 'REMS program or configuration error' },
    'patient-deactivated': {
      issueCode: 'business-rule',
      display: 'Patient deactivated or decertified'
    },
    'prescriber-deactivated': {
      issueCode: 'business-rule',
      display: 'Prescriber deactivated or decertified'
    },
    'pharmacy-deactivated': {
      issueCode: 'business-rule',
      display: 'Pharmacy deactivated or decertified'
    }
  } satisfies Record<string, { issueCode: OperationOutcomeIssue['code']; display: string }>
};

export interface MedicationDispensingDenialReason {
  code: keyof typeof dispensingCodes.denialReasonDefinitions;
  requirementName?: string;
  diagnosticDetail?: string;
}
