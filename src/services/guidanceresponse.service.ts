import { FhirUtilities } from '../fhir/utilities';
import { GuidanceResponseUtilities } from '../fhir/guidanceResponseUtilities';
import GuidanceResponseModel from '../lib/schemas/resources/GuidanceResponse';
import { Parameters, Medication, Patient, MedicationRequest } from 'fhir/r4';
import { getCaseInfo, getPatientDrugCaseInfo } from '../lib/etasu';
import { medicationCollection } from '../fhir/models';
import {
  getDrugCodeFromMedicationRequest,
  medicationQueryForCoding,
  selectMedicationCoding
} from '../hooks/hookResources';

module.exports.searchById = async (args: any) => {
  const { id } = args;
  console.log('GuidanceResponse >>> searchById: -- ' + id);
  return await GuidanceResponseModel.findOne({ id: id.toString() }, { _id: 0 }).exec();
};

module.exports.create = async (args: any, req: any) => {
  console.log('GuidanceResponse >>> create');
  const resource = req.req.body;
  const { base_version } = args;
  return await FhirUtilities.store(resource, GuidanceResponseModel, base_version);
};

const getMedicationCode = (medication: Medication | MedicationRequest | undefined) =>
  medication?.resourceType === 'Medication'
    ? selectMedicationCoding(medication.code?.coding)
    : getDrugCodeFromMedicationRequest(medication);

async function getPatientEtasu(
  patient: Patient,
  medication: Medication | MedicationRequest | undefined
) {
  const coding = await getMedicationCode(medication);
  if (!coding?.code) return null;

  const drug = await medicationCollection.findOne(medicationQueryForCoding(coding)).exec();
  return drug ? getPatientDrugCaseInfo(patient, drug) : null;
}

module.exports.remsEtasu = async (args: any, context: any, logger: any) => {
  logger.info('Running GuidanceResponse rems-etasu check /$rems-etasu');

  const parameters: Parameters = args?.resource;
  let patient: Patient | undefined;
  let medication: Medication | MedicationRequest | undefined;
  let caseNumber: string | undefined;

  parameters?.parameter?.forEach(param => {
    if (param?.name === 'patient' && param?.resource?.resourceType === 'Patient') {
      patient = param.resource;
    } else if (
      param?.name === 'medication' &&
      (param?.resource?.resourceType === 'Medication' ||
        param.resource?.resourceType === 'MedicationRequest')
    ) {
      medication = param.resource;
    } else if (param?.name === 'caseNumber') {
      caseNumber = param.valueString;
    }
  });

  const etasu = caseNumber
    ? await getCaseInfo({ case_number: caseNumber }, {})
    : patient
    ? await getPatientEtasu(patient, medication)
    : null;

  return GuidanceResponseUtilities.createEtasuGuidanceResponse(etasu, patient);
};
