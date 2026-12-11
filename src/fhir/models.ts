import { Identifier, Questionnaire, QuestionnaireResponse } from 'fhir/r4';
import { Schema, model, Document } from 'mongoose';

export interface Requirement {
  name: string;
  description: string;
  questionnaire: Questionnaire | null;
  stakeholderType: 'patient' | 'prescriber' | 'pharmacist' | string;
  createNewCase: boolean;
  resourceId: string;
  requiredToDispense: boolean;
  appContext: string | null;
}

export interface Medication extends Document {
  name: string;
  codeSystem: string;
  code: string; // RxNorm code (used for CDS Hooks)
  ndcCode: string; // NDC code (used for NCPDP SCRIPT)
  deferCaseUntilEnrollment?: boolean;
  requirements: Requirement[];
}

export interface MetRequirements extends Document {
  completed: boolean;
  completedQuestionnaire: QuestionnaireResponse | null;
  requirementName: string;
  requirementDescription: string;
  drugName: string;
  stakeholderId: string;
  pharmacyNpi?: string;
  case_numbers: string[];
  metRequirementId: any;
}

export interface PrescriptionEvent {
  medicationRequestReference: string;
  prescriberId: string;
  pharmacyId?: string;
  timestamp: Date;
  originatingFhirServer?: string;
  caseStatusAtTime: string;
}

export interface MedicationDispensingAuthorization {
  rda: string;
  pharmacyId: string;
  pharmacyIdentifiers: Identifier[];
  effectiveDate: string;
  expirationDate: string;
  guidanceResponseId: string;
  issuedAt: Date;
}

export interface RemsCase extends Document {
  case_number: string;
  remsPatientId?: string;
  status: string;
  dispenseStatus: string;
  drugName: string;
  drugCode: string;
  drugNdcCode?: string;
  patientFirstName: string;
  patientLastName: string;
  patientDOB: string;
  currentPrescriberId?: string;
  currentPharmacyId?: string;
  prescriberHistory: string[];
  pharmacyHistory: string[];
  dispenseAuthorizations?: MedicationDispensingAuthorization[];
  prescriptionEvents: PrescriptionEvent[];
  medicationRequestReference?: string;
  originatingFhirServer?: string;
  metRequirements: Partial<MetRequirements>[];
}

const medicationCollectionSchema = new Schema<Medication>({
  name: { type: String },
  codeSystem: { type: String },
  code: { type: String },
  ndcCode: { type: String },
  deferCaseUntilEnrollment: { type: Boolean },
  requirements: [
    {
      name: { type: String },
      description: { type: String },
      questionnaire: { type: Schema.Types.Mixed, default: null },
      stakeholderType: { type: String },
      createNewCase: { type: Boolean },
      resourceId: { type: String },
      requiredToDispense: { type: Boolean },
      appContext: { type: String, default: null }
    }
  ]
});

medicationCollectionSchema.index({ name: 1 }, { unique: true });
medicationCollectionSchema.index({ code: 1 });
medicationCollectionSchema.index({ ndcCode: 1 });

export const medicationCollection = model<Medication>(
  'medicationCollection',
  medicationCollectionSchema
);

const metRequirementsSchema = new Schema<MetRequirements>({
  completed: { type: Boolean },
  completedQuestionnaire: { type: Schema.Types.Mixed, default: null },
  requirementName: { type: String },
  requirementDescription: { type: String },
  drugName: { type: String },
  stakeholderId: { type: String },
  pharmacyNpi: { type: String },
  case_numbers: [{ type: String }]
});

metRequirementsSchema.index(
  { drugName: 1, requirementName: 1, stakeholderId: 1 },
  { unique: true }
);

export const metRequirementsCollection = model<MetRequirements>(
  'metRequirementsCollection',
  metRequirementsSchema
);

// Preserve FHIR metadata such as extensions and assigner references as supplied.
const pharmacyIdentifierSchema = new Schema<Identifier>(
  { system: String, value: String },
  { _id: false, strict: false }
);

const medicationDispensingAuthorizationSchema = new Schema<MedicationDispensingAuthorization>(
  {
    rda: { type: String, required: true },
    pharmacyId: { type: String, required: true },
    pharmacyIdentifiers: { type: [pharmacyIdentifierSchema], required: true },
    effectiveDate: { type: String, required: true },
    expirationDate: { type: String, required: true },
    guidanceResponseId: { type: String, required: true },
    issuedAt: { type: Date, required: true }
  },
  { _id: false }
);

const remsCaseCollectionSchema = new Schema<RemsCase>({
  case_number: { type: String },
  remsPatientId: { type: String },
  status: { type: String },
  dispenseStatus: { type: String },
  drugName: { type: String },
  patientFirstName: { type: String },
  patientLastName: { type: String },
  patientDOB: { type: String },
  drugCode: { type: String },
  drugNdcCode: { type: String },
  currentPrescriberId: { type: String },
  currentPharmacyId: { type: String },
  prescriberHistory: [{ type: String }],
  pharmacyHistory: [{ type: String }],
  dispenseAuthorizations: {
    type: [medicationDispensingAuthorizationSchema],
    default: undefined,
    select: false
  },
  prescriptionEvents: [
    {
      medicationRequestReference: { type: String },
      prescriberId: { type: String },
      pharmacyId: { type: String },
      timestamp: { type: Date },
      originatingFhirServer: { type: String },
      caseStatusAtTime: { type: String }
    }
  ],
  medicationRequestReference: { type: String },
  originatingFhirServer: { type: String },
  metRequirements: [
    {
      metRequirementId: { type: String },
      completed: { type: Boolean },
      stakeholderId: { type: String },
      pharmacyNpi: { type: String },
      requirementName: { type: String },
      requirementDescription: { type: String }
    }
  ]
});

remsCaseCollectionSchema.index({
  patientFirstName: 1,
  patientLastName: 1,
  patientDOB: 1,
  drugNdcCode: 1
});

remsCaseCollectionSchema.index({
  patientFirstName: 1,
  patientLastName: 1,
  patientDOB: 1,
  drugCode: 1
});

export const remsCaseCollection = model<RemsCase>('RemsCaseCollection', remsCaseCollectionSchema);
