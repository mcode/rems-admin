import { createHash } from 'crypto';
import { Router, Response, Request } from 'express';
import { FhirUtilities } from '../fhir/utilities';
import {
  medicationCollection,
  metRequirementsCollection,
  remsCaseCollection,
  Medication,
  RemsCase,
  Requirement,
  MetRequirements
} from '../fhir/models';
import { getDrugCodeFromMedicationRequest, medicationQueryForCoding } from '../hooks/hookResources';
import { uid } from 'uid';
import {
  Bundle,
  HealthcareService,
  MedicationRequest,
  MessageHeader,
  Organization,
  Parameters,
  Patient,
  QuestionnaireResponse,
  QuestionnaireResponseItem
} from 'fhir/r4';
import { FilterQuery, Types } from 'mongoose';
import {
  FABHALTA_PHARMACY_ENROLLMENT_FORM,
  FABHALTA_PHARMACY_NPI_ITEM,
  casePharmacyEnrollmentId,
  getPharmacyNpis,
  isCasePharmacyEnrollment,
  matchesPharmacyEnrollment,
  PharmacyIdentity,
  normalizeNpi,
  normalizePharmacyReference
} from './pharmacyIdentity';

export { normalizePharmacyReference } from './pharmacyIdentity';
const router = Router();

// etasu endpoints
router.get('/:drug', async (req: Request, res: Response) => {
  res.send(await medicationCollection.findOne({ name: req.params.drug }));
});

router.get('/met/:caseId', async (req: Request, res: Response) => {
  console.log('get etasu by caseId: ' + req.params.caseId);
  res.send(await remsCaseCollection.findOne({ case_number: req.params.caseId }));
});

export const getCaseInfo = async (
  remsCaseSearchDict: FilterQuery<RemsCase>,
  medicationSearchDict: FilterQuery<Medication>
): Promise<Pick<
  RemsCase,
  | 'status'
  | 'drugName'
  | 'case_number'
  | 'drugCode'
  | 'patientFirstName'
  | 'patientLastName'
  | 'patientDOB'
  | 'metRequirements'
> | null> => {
  const foundRequirements = await remsCaseCollection.findOne(remsCaseSearchDict);

  // if there are no requirements, then return 'Approved'
  if (!foundRequirements) {
    // look for the medication by name in the medications list
    const drug = await medicationCollection.findOne(medicationSearchDict).exec();

    // iterate through each requirement of the drug
    if (drug?.requirements.length === 0) {
      // create simple rems request to return
      const remsRequest: Pick<
        RemsCase,
        | 'status'
        | 'drugName'
        | 'case_number'
        | 'drugCode'
        | 'patientFirstName'
        | 'patientLastName'
        | 'patientDOB'
        | 'metRequirements'
      > = {
        status: 'Approved',
        drugName: drug?.name,
        case_number: remsCaseSearchDict.case_number || '',
        drugCode: drug?.code,
        patientFirstName: remsCaseSearchDict.patientFirstName || '',
        patientLastName: remsCaseSearchDict.patientLastName || '',
        patientDOB: remsCaseSearchDict.patientDOB || '',
        metRequirements: []
      };
      return remsRequest;
    }
  }

  // not a supported medication or requirements / record not created yet will return null
  return foundRequirements;
};

router.get(
  '/met/patient/:patientFirstName/:patientLastName/:patientDOB/drugCode/:drugCode',
  async (req: Request, res: Response) => {
    console.log(
      'get etasu by drug code and patient: ' +
        req.params.patientFirstName +
        ' ' +
        req.params.patientLastName +
        ' ' +
        req.params.patientDOB +
        ' - ' +
        req.params.drugCode
    );
    const remsCaseSearchDict = {
      patientFirstName: req.params.patientFirstName,
      patientLastName: req.params.patientLastName,
      patientDOB: req.params.patientDOB,
      drugCode: req.params.drugCode
    };
    const medicationSearchDict = {
      code: req.params.drugCode
    };

    res.send(await getCaseInfo(remsCaseSearchDict, medicationSearchDict));
  }
);

router.get(
  '/met/patient/:patientFirstName/:patientLastName/:patientDOB',
  async (req: Request, res: Response) => {
    console.log(
      'get etasu of patient: ' +
        req.params.patientFirstName +
        ' ' +
        req.params.patientLastName +
        ' ' +
        req.params.patientDOB
    );
    const searchDict = {
      patientFirstName: req.params.patientFirstName,
      patientLastName: req.params.patientLastName,
      patientDOB: req.params.patientDOB
    };

    res.send(await remsCaseCollection.find(searchDict));
  }
);

router.get(
  '/met/patient/:patientFirstName/:patientLastName/:patientDOB/drug/:drugName',
  async (req: Request, res: Response) => {
    console.log(
      'get etasu by drug name and patient: ' +
        req.params.patientFirstName +
        ' ' +
        req.params.patientLastName +
        ' ' +
        req.params.patientDOB +
        ' - ' +
        req.params.drugName
    );
    const remsCaseSearchDict = {
      patientFirstName: req.params.patientFirstName,
      patientLastName: req.params.patientLastName,
      patientDOB: req.params.patientDOB,
      drugName: req.params.drugName
    };
    const medicationSearchDict = {
      name: req.params.drugName
    };

    res.send(await getCaseInfo(remsCaseSearchDict, medicationSearchDict));
  }
);

router.post('/reset', async (req: Request, res: Response) => {
  console.log('Dropping collections');
  await medicationCollection.deleteMany({});
  await remsCaseCollection.deleteMany({});
  await metRequirementsCollection.deleteMany({});
  console.log('Resetting the database');
  await FhirUtilities.populateDB();
  res.send('reset etasu database collections');
});

const metRequirementSnapshot = (matchedMetReq: MetRequirements) => ({
  stakeholderId: matchedMetReq?.stakeholderId,
  pharmacyNpi: matchedMetReq?.pharmacyNpi,
  completed: matchedMetReq?.completed,
  metRequirementId: matchedMetReq?._id,
  requirementName: matchedMetReq?.requirementName,
  requirementDescription: matchedMetReq?.requirementDescription
});

const pushMetRequirements = (
  matchedMetReq: MetRequirements,
  remsRequest: Pick<RemsCase, 'metRequirements'>
) => {
  remsRequest.metRequirements.push(metRequirementSnapshot(matchedMetReq));
};

export async function readCompletedPharmacyEnrollments(
  drug: Medication,
  pharmacy: PharmacyIdentity,
  remsCase: RemsCase | null
): Promise<MetRequirements[]> {
  const requirements = drug.requirements
    .filter(
      requirement => requirement.stakeholderType === 'pharmacist' && requirement.requiredToDispense
    )
    .map(requirement => requirement.name);
  if (!requirements.length || (!pharmacy.reference && !pharmacy.npis.length)) return [];
  const filters: FilterQuery<MetRequirements>[] = [];
  if (pharmacy.reference) filters.push({ stakeholderId: pharmacy.reference });
  if (pharmacy.npis.length) filters.push({ pharmacyNpi: { $in: pharmacy.npis } });
  const enrollments = await metRequirementsCollection
    .find({
      drugName: drug.name,
      requirementName: { $in: requirements },
      completed: true,
      $or: filters
    })
    .exec();
  const caseIdentity = remsCase && casePharmacyEnrollmentId(remsCase.id);
  return enrollments.filter(
    enrollment =>
      (!isCasePharmacyEnrollment(enrollment.stakeholderId) ||
        enrollment.stakeholderId === caseIdentity) &&
      matchesPharmacyEnrollment(enrollment, pharmacy)
  );
}

export async function attachPharmacyEnrollments(
  remsCase: RemsCase,
  drug: Medication,
  pharmacy: PharmacyIdentity,
  enrollments: readonly MetRequirements[]
): Promise<RemsCase> {
  // The pharmacy's enrollment may have been recorded under its EHR reference
  // while this order names a different reference for the same NPI.
  if (!pharmacy.npis.length) return remsCase;
  const priorRequirements = new Set<string>();
  const linked = new Set<string>();
  for (const enrollment of enrollments) {
    const { requirementName } = enrollment;
    if (
      remsCase.metRequirements.some(
        entry =>
          entry.requirementName === requirementName &&
          entry.completed &&
          matchesPharmacyEnrollment(entry, pharmacy)
      )
    )
      continue;

    const index = remsCase.metRequirements.findIndex(
      entry => entry.requirementName === requirementName
    );
    const priorId = remsCase.metRequirements[index]?.metRequirementId;
    if (priorId) priorRequirements.add(String(priorId));
    const snapshot = metRequirementSnapshot(enrollment);
    if (index < 0) remsCase.metRequirements.push(snapshot);
    else remsCase.metRequirements[index] = snapshot;
    linked.add(enrollment.id);
  }
  if (!linked.size) return remsCase;

  await remsCase.save();
  await metRequirementsCollection.updateMany(
    { _id: { $in: [...linked] } },
    { $addToSet: { case_numbers: remsCase.case_number } }
  );
  const remaining = new Set(remsCase.metRequirements.map(entry => String(entry.metRequirementId)));
  const removed = [...priorRequirements].filter(id => !remaining.has(id));
  if (removed.length) {
    await metRequirementsCollection.updateMany(
      { _id: { $in: removed } },
      { $pull: { case_numbers: remsCase.case_number } }
    );
  }
  await approveCaseIfComplete(remsCase.case_number, drug);
  return (await remsCaseCollection.findById(remsCase._id)) ?? remsCase;
}

const getPatientDemographics = (patient: Patient) => ({
  patientFirstName: patient.name?.[0]?.given?.[0] ?? '',
  patientLastName: patient.name?.[0]?.family ?? '',
  patientDOB: patient.birthDate ?? ''
});

export const getPatientDrugCaseKey = (
  patient: Patient,
  drug: Pick<Medication, 'code' | 'ndcCode'>
) => ({
  ...getPatientDemographics(patient),
  ...(drug.ndcCode ? { drugNdcCode: drug.ndcCode } : { drugCode: drug.code })
});

export function getPatientDrugCaseFilters(
  patient: Patient,
  drug: Pick<Medication, 'code' | 'ndcCode' | 'name'>
) {
  const primary = getPatientDrugCaseKey(patient, drug);
  if (!drug.ndcCode) return [primary];

  // Match legacy cases without crossing between products that share an RxNorm code.
  return [
    primary,
    {
      ...getPatientDemographics(patient),
      drugCode: drug.code,
      drugName: drug.name,
      drugNdcCode: { $in: ['', null] }
    }
  ];
}

export async function findPatientDrugCase(patient: Patient, drug: Medication) {
  for (const filter of getPatientDrugCaseFilters(patient, drug)) {
    const remsCase = await remsCaseCollection.findOne(filter);
    if (remsCase) return remsCase;
  }
  return null;
}

export const createsCaseAtOrderSign = (drug: Medication) =>
  drug.requirements.length > 0 && !drug.requirements.some(requirement => requirement.createNewCase);

export function normalizePractitionerReference(reference = '') {
  const practitioner = reference.match(
    /^(?:[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/?#]+\/(?:[^?#]*\/)?)?Practitioner\/([A-Za-z0-9.-]+)(?:\/_history\/[A-Za-z0-9.-]+)?$/
  );
  return practitioner ? `Practitioner/${practitioner[1]}` : reference;
}

function stakeholderRequirementKey(
  drug: Medication,
  requirement: Requirement,
  stakeholderId: string
) {
  return { drugName: drug.name, requirementName: requirement.name, stakeholderId };
}

async function registerCaseOnRequirements(remsCase: RemsCase) {
  for (const requirement of remsCase.metRequirements) {
    if (!requirement.metRequirementId) continue;

    const metRequirement = await metRequirementsCollection.findByIdAndUpdate(
      requirement.metRequirementId,
      { $addToSet: { case_numbers: remsCase.case_number } },
      { new: true }
    );
    if (metRequirement?.completed && !requirement.completed) {
      await remsCaseCollection.updateOne(
        { _id: remsCase._id, 'metRequirements.metRequirementId': metRequirement.id },
        { $set: { 'metRequirements.$.completed': true } }
      );
    }
  }
}

async function approveCaseIfComplete(caseNumber: string, drug: Medication) {
  const required = drug.requirements.filter(requirement => requirement.requiredToDispense);
  await remsCaseCollection.updateOne(
    {
      case_number: caseNumber,
      status: 'Pending',
      ...(required.length && {
        $and: required.map(requirement => ({
          metRequirements: { $elemMatch: { requirementName: requirement.name, completed: true } }
        }))
      })
    },
    { $set: { status: 'Approved' } }
  );
}

export const createNewRemsCaseFromCDSHook = async (
  patient: Patient,
  drug: Medication,
  practitionerReference: string,
  pharmacistReference: string,
  patientReference: string,
  medicationRequestReference: string,
  originatingFhirServer?: string
) => {
  const caseKey = getPatientDrugCaseKey(patient, drug);
  const case_number = uid();

  // Extract patientId from the patientReference (e.g., "Patient/pat017" -> "pat017")
  const patientId = patientReference.includes('/')
    ? patientReference.split('/').pop() || patientReference
    : patientReference;

  const existingCase = await findPatientDrugCase(patient, drug);

  if (existingCase) {
    console.log(
      `Case already exists for patient ${caseKey.patientFirstName} ${caseKey.patientLastName} and drug ${drug.name}`
    );
    return existingCase;
  }

  // Create new case with all requirements pending
  const remsRequest: Pick<
    RemsCase,
    | 'case_number'
    | 'remsPatientId'
    | 'status'
    | 'dispenseStatus'
    | 'drugName'
    | 'drugCode'
    | 'drugNdcCode'
    | 'patientFirstName'
    | 'patientLastName'
    | 'patientDOB'
    | 'medicationRequestReference'
    | 'currentPrescriberId'
    | 'currentPharmacyId'
    | 'prescriberHistory'
    | 'pharmacyHistory'
    | 'prescriptionEvents'
    | 'metRequirements'
  > & { originatingFhirServer?: string } = {
    ...caseKey,
    case_number: case_number,
    remsPatientId: patientId,
    status: 'Pending',
    dispenseStatus: 'Pending',
    drugName: drug.name,
    drugCode: drug.code,
    drugNdcCode: drug.ndcCode,

    medicationRequestReference: medicationRequestReference,
    currentPrescriberId: practitionerReference,
    currentPharmacyId: pharmacistReference,
    prescriberHistory: [practitionerReference],
    pharmacyHistory: pharmacistReference ? [pharmacistReference] : [],
    prescriptionEvents: [
      {
        medicationRequestReference: medicationRequestReference,
        prescriberId: practitionerReference,
        pharmacyId: pharmacistReference,
        timestamp: new Date(),
        originatingFhirServer: originatingFhirServer,
        caseStatusAtTime: 'Pending'
      }
    ],
    originatingFhirServer: originatingFhirServer,
    metRequirements: []
  };

  // Iterate through ALL requirements and create as unmet (or link to existing if already completed)
  for (const requirement of drug.requirements) {
    // Only process requirements that are required to dispense
    if (requirement.requiredToDispense) {
      // Figure out which stakeholder the requirement corresponds to
      const stakeholderType = requirement.stakeholderType;
      const stakeholderReference =
        stakeholderType === 'prescriber'
          ? practitionerReference
          : stakeholderType === 'pharmacist'
          ? pharmacistReference
          : patientReference;

      // Check if this stakeholder has already completed this requirement
      const existingMetReq = await metRequirementsCollection
        .findOne({
          stakeholderId: stakeholderReference,
          requirementName: requirement.name,
          drugName: drug.name
        })
        .exec();

      if (existingMetReq) {
        // Requirement already exists (e.g., prescriber or pharmacist enrolled previously)
        pushMetRequirements(existingMetReq, remsRequest);
        existingMetReq.case_numbers.push(case_number);
        await existingMetReq.save();
      } else {
        // Create new unmet requirement
        const newMetReq = {
          completed: false,
          requirementName: requirement.name,
          requirementDescription: requirement.description,
          drugName: drug.name,
          stakeholderId: stakeholderReference,
          case_numbers: [case_number]
        };

        if (!(await createAndPushMetRequirements(newMetReq, remsRequest))) {
          console.log('ERROR: failed to create unmet requirement for new case');
        }
      }
    }
  }

  // Save the new case
  remsRequest.status = remsRequest.metRequirements.every(req => req.completed)
    ? 'Approved'
    : 'Pending';
  const newCase = await remsCaseCollection.create(remsRequest);

  console.log(
    `Created new REMS case ${case_number} with all requirements unmet (or linked to existing)`
  );
  return newCase;
};

export const createNewOrderSignRemsCase = async (
  patient: Patient,
  drug: Medication,
  practitionerReference: string,
  pharmacistReference: string,
  patientReference: string,
  medicationRequestReference: string,
  originatingFhirServer?: string
) => {
  const caseKey = getPatientDrugCaseKey(patient, drug);
  const existingCase = await findPatientDrugCase(patient, drug);
  if (existingCase) {
    return existingCase;
  }

  const snapshot: Pick<RemsCase, 'metRequirements'> = { metRequirements: [] };
  for (const requirement of drug.requirements) {
    if (requirement.stakeholderType === 'pharmacist' && !pharmacistReference) {
      snapshot.metRequirements.push({
        stakeholderId: '',
        completed: false,
        requirementName: requirement.name,
        requirementDescription: requirement.description
      });
      continue;
    }

    const stakeholderId =
      requirement.stakeholderType === 'prescriber'
        ? practitionerReference
        : requirement.stakeholderType === 'pharmacist'
        ? pharmacistReference
        : `Patient/${patientReference.replace(/^Patient\//, '')}`;
    const metRequirement = await metRequirementsCollection.findOneAndUpdate(
      stakeholderRequirementKey(drug, requirement, stakeholderId),
      {
        $setOnInsert: {
          completed: false,
          requirementDescription: requirement.description
        }
      },
      { upsert: true, new: true }
    );
    pushMetRequirements(metRequirement, snapshot);
  }

  const status = drug.requirements.every(
    (requirement, index) =>
      !requirement.requiredToDispense || snapshot.metRequirements[index].completed
  )
    ? 'Approved'
    : 'Pending';
  // Use the unique MongoDB _id to make concurrent first order-signs share one case.
  // Older cases keep their original ids and are found by the demographics lookup above.
  const id = new Types.ObjectId(
    createHash('sha256').update(JSON.stringify(caseKey)).digest('hex').slice(0, 24)
  );
  const { value: remsCase, lastErrorObject } = await remsCaseCollection.findOneAndUpdate(
    { _id: id },
    {
      $setOnInsert: {
        ...caseKey,
        ...snapshot,
        case_number: uid(),
        remsPatientId: patientReference.replace(/^Patient\//, ''),
        status,
        dispenseStatus: 'Pending',
        drugName: drug.name,
        drugCode: drug.code,
        drugNdcCode: drug.ndcCode,
        medicationRequestReference,
        currentPrescriberId: practitionerReference,
        currentPharmacyId: pharmacistReference,
        prescriberHistory: [practitionerReference],
        pharmacyHistory: pharmacistReference ? [pharmacistReference] : [],
        prescriptionEvents: [
          {
            medicationRequestReference,
            prescriberId: practitionerReference,
            pharmacyId: pharmacistReference,
            timestamp: new Date(),
            originatingFhirServer,
            caseStatusAtTime: status
          }
        ],
        originatingFhirServer
      }
    },
    { upsert: true, new: true, includeResultMetadata: true }
  );
  if (!remsCase) {
    throw new Error('Could not create the REMS case');
  }

  if (!lastErrorObject?.updatedExisting && !pharmacistReference) {
    console.warn(`Created REMS case ${remsCase.case_number} without a pharmacy reference`);
  }
  if (lastErrorObject?.updatedExisting) {
    return handleStakeholderChangesAndRecordEvent(
      remsCase,
      drug,
      practitionerReference,
      pharmacistReference,
      medicationRequestReference,
      originatingFhirServer
    );
  }

  await registerCaseOnRequirements(remsCase);
  await approveCaseIfComplete(remsCase.case_number, drug);
  return remsCaseCollection.findById(remsCase._id);
};

export const handleStakeholderChangesAndRecordEvent = async (
  remsCase: RemsCase,
  drug: Medication,
  practitionerReference: string,
  pharmacistReference: string,
  medicationRequestReference: string,
  originatingFhirServer?: string
) => {
  let stakeholdersChanged = false;

  // Record prescription event
  const prescriptionEvent = {
    medicationRequestReference: medicationRequestReference,
    prescriberId: practitionerReference,
    pharmacyId: pharmacistReference,
    timestamp: new Date(),
    originatingFhirServer: originatingFhirServer,
    caseStatusAtTime: remsCase.status
  };
  remsCase.prescriptionEvents.push(prescriptionEvent);
  remsCase.medicationRequestReference = medicationRequestReference;
  if (originatingFhirServer) {
    remsCase.originatingFhirServer = originatingFhirServer;
  }

  // Check if prescriber changed
  if (remsCase.currentPrescriberId !== practitionerReference) {
    console.log(
      `Prescriber changed from ${remsCase.currentPrescriberId} to ${practitionerReference}`
    );
    stakeholdersChanged = true;

    // Remove old prescriber requirements
    remsCase.metRequirements = remsCase.metRequirements.filter(
      req =>
        req.stakeholderId !== remsCase.currentPrescriberId ||
        !drug.requirements.some(
          r => r.name === req.requirementName && r.stakeholderType === 'prescriber'
        )
    );

    // Add new prescriber requirements
    const prescriberRequirements = drug.requirements.filter(
      r => r.stakeholderType === 'prescriber'
    );
    for (const requirement of prescriberRequirements) {
      if (requirement.requiredToDispense) {
        const existingMetReq = await metRequirementsCollection
          .findOne({
            stakeholderId: practitionerReference,
            requirementName: requirement.name,
            drugName: drug?.name
          })
          .exec();

        if (existingMetReq) {
          pushMetRequirements(existingMetReq, remsCase);
          if (!existingMetReq.case_numbers.includes(remsCase.case_number)) {
            existingMetReq.case_numbers.push(remsCase.case_number);
            await existingMetReq.save();
          }
        } else {
          const newMetReq = {
            completed: false,
            requirementName: requirement.name,
            requirementDescription: requirement.description,
            drugName: drug?.name,
            stakeholderId: practitionerReference,
            case_numbers: [remsCase.case_number]
          };
          await createAndPushMetRequirements(newMetReq, remsCase);
        }
      }
    }

    // Update prescriber tracking
    remsCase.currentPrescriberId = practitionerReference;
    if (!remsCase.prescriberHistory.includes(practitionerReference)) {
      remsCase.prescriberHistory.push(practitionerReference);
    }
  }

  // Check if pharmacy changed
  if (pharmacistReference && remsCase.currentPharmacyId !== pharmacistReference) {
    console.log(`Pharmacy changed from ${remsCase.currentPharmacyId} to ${pharmacistReference}`);
    stakeholdersChanged = true;

    // Remove old pharmacy requirements
    remsCase.metRequirements = remsCase.metRequirements.filter(
      req =>
        (req.stakeholderId !== remsCase.currentPharmacyId && !req.pharmacyNpi) ||
        !drug.requirements.some(
          r => r.name === req.requirementName && r.stakeholderType === 'pharmacist'
        )
    );

    // Add new pharmacy requirements
    const pharmacyRequirements = drug.requirements.filter(r => r.stakeholderType === 'pharmacist');
    for (const requirement of pharmacyRequirements) {
      if (requirement.requiredToDispense) {
        const existingMetReq = await metRequirementsCollection
          .findOne({
            stakeholderId: pharmacistReference,
            requirementName: requirement.name,
            drugName: drug?.name
          })
          .exec();

        if (existingMetReq) {
          pushMetRequirements(existingMetReq, remsCase);
          if (!existingMetReq.case_numbers.includes(remsCase.case_number)) {
            existingMetReq.case_numbers.push(remsCase.case_number);
            await existingMetReq.save();
          }
        } else {
          const newMetReq = {
            completed: false,
            requirementName: requirement.name,
            requirementDescription: requirement.description,
            drugName: drug?.name,
            stakeholderId: pharmacistReference,
            case_numbers: [remsCase.case_number]
          };
          await createAndPushMetRequirements(newMetReq, remsCase);
        }
      }
    }

    // Update pharmacy tracking
    remsCase.currentPharmacyId = pharmacistReference;
    if (!remsCase.pharmacyHistory.includes(pharmacistReference)) {
      remsCase.pharmacyHistory.push(pharmacistReference);
    }
  }

  if (stakeholdersChanged) {
    const complete = createsCaseAtOrderSign(drug)
      ? drug.requirements.every(
          requirement =>
            !requirement.requiredToDispense ||
            remsCase.metRequirements.some(
              entry => entry.requirementName === requirement.name && entry.completed
            )
        )
      : remsCase.metRequirements.every(entry => entry.completed);
    remsCase.status = complete ? 'Approved' : 'Pending';
  }

  await remsCase.save();
  if (createsCaseAtOrderSign(drug)) {
    await registerCaseOnRequirements(remsCase);
    await approveCaseIfComplete(remsCase.case_number, drug);
    return remsCaseCollection.findById(remsCase._id);
  }
  return remsCase;
};

const createMetRequirements = async (metReq: Partial<MetRequirements>) => {
  return await metRequirementsCollection.create(metReq);
};

const createAndPushMetRequirements = async (
  metReq: Partial<MetRequirements>,
  remsRequest: Pick<RemsCase, 'metRequirements'>
) => {
  try {
    const matchedMetReq = await createMetRequirements(metReq);
    pushMetRequirements(matchedMetReq, remsRequest);
  } catch (e) {
    console.log('ERROR: failed in createAndPushMetRequirements');
    console.log(e);
    return false;
  }
  return true;
};

const createMetRequirementAndNewCase = async (
  patient: Patient,
  drug: Medication,
  requirement: Requirement,
  questionnaireResponse: QuestionnaireResponse,
  reqStakeholderReference: string,
  practitionerReference: string,
  pharmacistReference: string,
  patientReference: string,
  medicationRequestReference: string,
  originatingFhirServer?: string
) => {
  const caseKey = getPatientDrugCaseKey(patient, drug);
  let message = '';

  const existingCase = await findPatientDrugCase(patient, drug);

  if (existingCase) {
    // Case already exists - check for stakeholder changes before updating requirement
    console.log(
      `Case ${existingCase.case_number} already exists, checking for stakeholder changes`
    );

    // Check if prescriber or pharmacy changed and handle accordingly
    const prescriberChanged = existingCase.currentPrescriberId !== practitionerReference;
    const pharmacyChanged =
      pharmacistReference && existingCase.currentPharmacyId !== pharmacistReference;

    if (prescriberChanged || pharmacyChanged) {
      await handleStakeholderChangesAndRecordEvent(
        existingCase,
        drug,
        practitionerReference,
        pharmacistReference,
        medicationRequestReference,
        originatingFhirServer
      );
    }

    // Find and update the existing MetRequirement
    const matchedMetReq = await metRequirementsCollection
      .findOne({
        stakeholderId: reqStakeholderReference,
        requirementName: requirement.name,
        drugName: drug.name
      })
      .exec();

    if (matchedMetReq) {
      // Update existing MetRequirement
      matchedMetReq.completed = true;
      matchedMetReq.completedQuestionnaire = questionnaireResponse;
      await matchedMetReq.save();

      // Update the case's metRequirements array
      const metReqArray = existingCase.metRequirements || [];
      let foundUncompleted = false;

      for (let i = 0; i < metReqArray.length; i++) {
        const req = existingCase.metRequirements[i];
        if (
          req?.requirementName === matchedMetReq.requirementName &&
          req?.stakeholderId === matchedMetReq.stakeholderId
        ) {
          metReqArray[i].completed = true;
          req.completed = true;
          await remsCaseCollection.updateOne(
            { _id: existingCase._id },
            { $set: { metRequirements: metReqArray } }
          );
        }
        if (!req?.completed) {
          foundUncompleted = true;
        }
      }

      // Update case status if all requirements are now complete
      if (!foundUncompleted && existingCase.status === 'Pending') {
        existingCase.status = 'Approved';
        await existingCase.save();
      }

      return {
        returnedRemsRequestDoc: existingCase
      };
    } else {
      message = 'ERROR: MetRequirement not found for existing case';
      console.log(message);
      throw new Error(message);
    }
  }

  // No existing case - create new one
  const case_number = uid();

  // create new rems request and add the created metReq to it
  let remsRequestCompletedStatus = 'Approved';
  const dispenseStatusDefault = 'Pending';
  const remsRequest: Pick<
    RemsCase,
    | 'case_number'
    | 'status'
    | 'dispenseStatus'
    | 'drugName'
    | 'drugCode'
    | 'drugNdcCode'
    | 'patientFirstName'
    | 'patientLastName'
    | 'patientDOB'
    | 'medicationRequestReference'
    | 'currentPrescriberId'
    | 'currentPharmacyId'
    | 'prescriberHistory'
    | 'pharmacyHistory'
    | 'prescriptionEvents'
    | 'metRequirements'
  > & { originatingFhirServer?: string } = {
    ...caseKey,
    case_number: case_number,
    status: remsRequestCompletedStatus,
    dispenseStatus: dispenseStatusDefault,
    drugName: drug.name,
    drugCode: drug.code,
    drugNdcCode: drug.ndcCode,

    medicationRequestReference: medicationRequestReference,
    currentPrescriberId: practitionerReference,
    currentPharmacyId: pharmacistReference,
    prescriberHistory: [practitionerReference],
    pharmacyHistory: pharmacistReference ? [pharmacistReference] : [],
    prescriptionEvents: [
      {
        medicationRequestReference: medicationRequestReference,
        prescriberId: practitionerReference,
        pharmacyId: pharmacistReference,
        timestamp: new Date(),
        originatingFhirServer: originatingFhirServer,
        caseStatusAtTime: remsRequestCompletedStatus
      }
    ],
    originatingFhirServer: originatingFhirServer,
    metRequirements: []
  };

  // create the metReq that was submitted
  const metReq = {
    completed: true,
    completedQuestionnaire: questionnaireResponse,
    requirementName: requirement.name,
    requirementDescription: requirement.description,
    drugName: drug.name,
    stakeholderId: reqStakeholderReference,
    case_numbers: [case_number]
  };

  if (!(await createAndPushMetRequirements(metReq, remsRequest))) {
    message = 'ERROR: failed to create new met requirement and initial case';
    console.log(message);
    throw new Error(message);
  }

  // iterate through all other requirements again to create corresponding false metRequirements / assign to existing
  for (const requirement2 of drug.requirements) {
    // skip if the req found is the same as in the outer loop and has already been processed
    // && If the requirement is not the patient Status Form (when requiredToDispense == false)
    if (!(requirement2.resourceId === requirement.resourceId) && requirement2.requiredToDispense) {
      // figure out which stakeholder the req corresponds to
      const reqStakeholder2 = requirement2.stakeholderType;
      const reqStakeholder2Reference =
        reqStakeholder2 === 'prescriber'
          ? practitionerReference
          : reqStakeholder2 === 'pharmacist'
          ? pharmacistReference
          : patientReference;

      const matchedMetReq2 = await metRequirementsCollection
        .findOne({
          stakeholderId: reqStakeholder2Reference,
          requirementName: requirement2.name,
          drugName: drug.name
        })
        .exec();
      if (matchedMetReq2) {
        pushMetRequirements(matchedMetReq2, remsRequest);

        if (!matchedMetReq2.completed) {
          remsRequestCompletedStatus = 'Pending';
        }
        matchedMetReq2.case_numbers.push(case_number);
        await matchedMetReq2.save();
      } else {
        // create the metReq that was submitted
        const newMetReq = {
          completed: false,
          requirementName: requirement2.name,
          requirementDescription: requirement2.description,
          drugName: drug.name,
          stakeholderId: reqStakeholder2Reference,
          case_numbers: [case_number]
        };

        remsRequestCompletedStatus = 'Pending';

        if (!(await createAndPushMetRequirements(newMetReq, remsRequest))) {
          message = 'ERROR: failed to create new met requirement for form and initial case';
          console.log(message);
        }
      }
    }
  }

  remsRequest.status = remsRequestCompletedStatus;
  const returnedRemsRequestDoc = await remsCaseCollection.create(remsRequest);

  return {
    returnedRemsRequestDoc
  };
};

async function completeOrderSignCaseRequirement(
  drug: Medication,
  requirement: Requirement,
  response: QuestionnaireResponse,
  stakeholderId: string,
  patient: Patient | null,
  pharmacyNpi?: string
) {
  const patientCase =
    requirement.stakeholderType === 'pharmacist' && patient
      ? await findPatientDrugCase(patient, drug)
      : null;
  // An enrollment without a FHIR reference must be scoped to this case.
  const completionId =
    stakeholderId || (patientCase && pharmacyNpi ? casePharmacyEnrollmentId(patientCase.id) : '');
  if (!completionId) {
    throw new Error(`Missing stakeholder reference for ${requirement.name}`);
  }

  const key = stakeholderRequirementKey(drug, requirement, completionId);
  await metRequirementsCollection.findOneAndUpdate(
    key,
    { $setOnInsert: { requirementDescription: requirement.description } },
    { upsert: true, new: true }
  );
  await metRequirementsCollection.updateOne(
    {
      ...key,
      $or: [
        { completed: { $ne: true } },
        ...(pharmacyNpi ? [{ pharmacyNpi: { $ne: pharmacyNpi } }] : [])
      ]
    },
    {
      $set: {
        completed: true,
        completedQuestionnaire: response,
        ...(pharmacyNpi && { pharmacyNpi })
      }
    }
  );
  const metRequirement = await metRequirementsCollection.findOne(key).orFail();
  const caseNumbers = metRequirement.case_numbers;
  const entry = { requirementName: requirement.name, stakeholderId: completionId };
  const pharmacyFields = metRequirement.pharmacyNpi
    ? { 'metRequirements.$.pharmacyNpi': metRequirement.pharmacyNpi }
    : {};
  if (caseNumbers.length) {
    await remsCaseCollection.updateMany(
      { case_number: { $in: caseNumbers }, metRequirements: { $elemMatch: entry } },
      { $set: { 'metRequirements.$.completed': true, ...pharmacyFields } }
    );
  }

  // Attach enrollment to the submitting patient's case even when the pharmacist
  // requirement did not yet have a linked record.
  if (patientCase) {
    const previousCase = await remsCaseCollection.findOneAndUpdate(
      {
        _id: patientCase._id,
        'metRequirements.requirementName': requirement.name
      },
      {
        $set: {
          ...(stakeholderId && { currentPharmacyId: stakeholderId }),
          'metRequirements.$.stakeholderId': completionId,
          'metRequirements.$.metRequirementId': metRequirement.id,
          'metRequirements.$.completed': true,
          ...pharmacyFields
        },
        ...(!metRequirement.pharmacyNpi && { $unset: { 'metRequirements.$.pharmacyNpi': 1 } }),
        ...(stakeholderId && { $addToSet: { pharmacyHistory: stakeholderId } })
      }
    );
    if (previousCase) {
      const caseNumber = previousCase.case_number;
      await metRequirementsCollection.updateOne(
        { _id: metRequirement._id },
        { $addToSet: { case_numbers: caseNumber } }
      );
      const previousId = previousCase.metRequirements.find(
        entry => entry.requirementName === requirement.name
      )?.metRequirementId;
      if (previousId && previousId !== metRequirement.id) {
        await metRequirementsCollection.updateOne(
          { _id: previousId },
          { $pull: { case_numbers: caseNumber } }
        );
      }
      await approveCaseIfComplete(caseNumber, drug);
    }
  }

  await Promise.all(caseNumbers.map(caseNumber => approveCaseIfComplete(caseNumber, drug)));
  return { returnedMetReqDoc: await metRequirementsCollection.findById(metRequirement._id) };
}

const createMetRequirementAndUpdateCase = async (
  drug: Medication,
  requirement: Requirement,
  questionnaireResponse: QuestionnaireResponse,
  reqStakeholderReference: string,
  patient: Patient | null,
  pharmacyNpi?: string
) => {
  if (createsCaseAtOrderSign(drug)) {
    return completeOrderSignCaseRequirement(
      drug,
      requirement,
      questionnaireResponse,
      reqStakeholderReference,
      patient,
      pharmacyNpi
    );
  }
  let returnedMetReqDoc;

  const matchedMetReq = await metRequirementsCollection
    .findOne({
      stakeholderId: reqStakeholderReference,
      requirementName: requirement.name,
      drugName: drug?.name
    })
    .exec();
  // Has the patient enrollment been submitted?
  if (matchedMetReq) {
    // If the prescriber enrollment form is submitted twice then nothing will be update
    // If this is the first time submitting the prescriber enrollment and there is a case then we set to true the completed status
    if (!matchedMetReq.completed || (pharmacyNpi && pharmacyNpi !== matchedMetReq.pharmacyNpi)) {
      matchedMetReq.completed = true;
      matchedMetReq.completedQuestionnaire = questionnaireResponse;
      if (pharmacyNpi) matchedMetReq.pharmacyNpi = pharmacyNpi;
      await matchedMetReq.save();

      //Getting the update document
      returnedMetReqDoc = await metRequirementsCollection
        .findOne({
          _id: matchedMetReq._id
        })
        .exec();

      for (const case_number of returnedMetReqDoc?.case_numbers || []) {
        // get the rems case to update, search by the case_number
        const remsRequestToUpdate = await remsCaseCollection
          .findOne({
            case_number: case_number
          })
          .exec();

        let foundUncompleted = false;
        const metReqArray = remsRequestToUpdate?.metRequirements || [];
        // Check to see if there are any uncompleted requirements, if all have been completed then set status to approved
        for (let i = 0; i < metReqArray.length; i++) {
          const req4 = remsRequestToUpdate?.metRequirements[i];
          // _id comparison would not work for some reason
          if (req4?.requirementName === matchedMetReq.requirementName) {
            req4.completed = true;
            if (requirement.stakeholderType === 'pharmacist') {
              req4.stakeholderId = normalizePharmacyReference(matchedMetReq.stakeholderId);
              req4.pharmacyNpi = matchedMetReq.pharmacyNpi;
              req4.metRequirementId = matchedMetReq.id;
            }
            await remsCaseCollection.updateOne(
              { _id: remsRequestToUpdate?._id },
              { $set: { metRequirements: metReqArray } }
            );
          }
          if (!req4?.completed) {
            foundUncompleted = true;
          }
        }

        if (!foundUncompleted && remsRequestToUpdate?.status === 'Pending') {
          remsRequestToUpdate.status = 'Approved';
          await remsRequestToUpdate.save();
        }
      }
    }
  } else {
    // submitting the requirement but there is no case, create new met requirement
    // create the metReq that was submitted
    const newMetReq = {
      completed: true,
      completedQuestionnaire: questionnaireResponse,
      requirementName: requirement.name,
      requirementDescription: requirement.description,
      drugName: drug?.name,
      stakeholderId: reqStakeholderReference,
      ...(pharmacyNpi && { pharmacyNpi }),
      case_numbers: []
    };

    returnedMetReqDoc = await createMetRequirements(newMetReq);
  }

  return {
    returnedMetReqDoc
  };
};

const createMetRequirementAndUpdateCaseNotRequiredToDispense = async (
  patient: Patient,
  drug: Medication,
  requirement: Requirement,
  questionnaireResponse: QuestionnaireResponse,
  reqStakeholderReference: string
) => {
  // Find the specific case associated with an individual patient for the patient status form
  // Is it possible for there to be multiple cases for this patient and the same drug?
  let returnRemsRequest = false;
  let message = '';

  const patientFirstName = patient.name?.[0].given?.[0] || '';
  const patientLastName = patient.name?.[0].family || '';
  const patientDOB = patient.birthDate || '';

  const remsRequestToUpdate = await remsCaseCollection
    .findOne({
      patientFirstName: patientFirstName,
      patientLastName: patientLastName,
      patientDOB: patientDOB,
      drugCode: drug?.code
    })
    .exec();

  // If you found a case for the patient status form to update
  if (remsRequestToUpdate) {
    if (remsRequestToUpdate.status === 'Approved') {
      const now = new Date();
      const metReq = {
        completed: true,
        completedQuestionnaire: questionnaireResponse,
        requirementName: requirement.name + ' - ' + now.toLocaleString(),
        requirementDescription: requirement.description,
        drugName: drug?.name,
        stakeholderId: reqStakeholderReference,
        case_numbers: [remsRequestToUpdate.case_number]
      };

      if (!(await createAndPushMetRequirements(metReq, remsRequestToUpdate))) {
        message = 'ERROR: failed to create new met requirement for form not required to dispense';
        console.log(message);
      } else {
        try {
          await remsRequestToUpdate.save();
          returnRemsRequest = true;
        } catch (e) {
          console.log(e);
          message = 'ERROR: failed to update rems case with requirement not needed to dispense';
          console.log(message);
        }
      }
    } else {
      message =
        'ERROR: rems case has not been approved, status form (or other form not required to dispense) submitted before all other ETASU have been met';
      console.log(message);
    }
  } else {
    // should not get here since a form not required for dispensing should not be given to the provider until a case is created
    message =
      'ERROR: no case exists for this form to match status form (or other form not required to dispense) submitted before initial form creating case was sent (patient status form)';
    console.log(message);
  }

  if (returnRemsRequest) {
    return {
      remsRequestToUpdate
    };
  } else {
    return {
      message
    };
  }
};

const getResource = (bundle: Bundle, resourceReference: string) => {
  const temp = resourceReference.split('/');
  const _resourceType = temp[0];
  const _id = temp[1];

  if (bundle.entry) {
    for (let i = 0; i < bundle.entry.length; i++) {
      if (
        bundle.entry[i].resource?.resourceType === _resourceType &&
        bundle.entry[i].resource?.id === _id
      ) {
        return bundle.entry[i].resource;
      }
    }
  }
  return null;
};

const getQuestionnaireResponse = (bundle: Bundle) => {
  const _resourceType = 'QuestionnaireResponse';

  if (bundle.entry) {
    for (let i = 0; i < bundle.entry.length; i++) {
      if (bundle.entry[i].resource?.resourceType === _resourceType) {
        return bundle.entry[i].resource as QuestionnaireResponse;
      }
    }
  }
  return null;
};

function findPharmacyNpiAnswer(
  items: readonly QuestionnaireResponseItem[] = []
): string | undefined {
  for (const item of items) {
    if (item.linkId === FABHALTA_PHARMACY_NPI_ITEM) {
      for (const answer of item.answer ?? []) {
        const npi = normalizeNpi(answer.valueString);
        if (npi) return npi;
      }
    }
    const nested = findPharmacyNpiAnswer(item.item);
    if (nested) return nested;
    for (const answer of item.answer ?? []) {
      const npi = findPharmacyNpiAnswer(answer.item);
      if (npi) return npi;
    }
  }
}

function isPharmacyResource(resource: unknown): resource is HealthcareService | Organization {
  return (
    typeof resource === 'object' &&
    resource !== null &&
    'resourceType' in resource &&
    (resource.resourceType === 'HealthcareService' || resource.resourceType === 'Organization')
  );
}

export const processQuestionnaireResponseSubmission = async (requestBody: Bundle): Promise<any> => {
  // extract params and questionnaire response identifier
  const params = getResource(
    requestBody,
    (requestBody.entry?.[0]?.resource as MessageHeader)?.focus?.[0]?.reference || ''
  ) as Parameters;
  const questionnaireResponse = getQuestionnaireResponse(requestBody) as QuestionnaireResponse;
  const questionnaireStringArray = questionnaireResponse?.questionnaire?.split('/');
  const requirementId = questionnaireStringArray?.[questionnaireStringArray.length - 1];

  // stakeholder and medication references
  let prescriptionReference = '';
  let practitionerReference = '';
  let pharmacistReference = '';
  let submittedPharmacy: HealthcareService | Organization | undefined;
  let patientReference = '';
  for (const param of params.parameter || []) {
    if (param.name === 'prescription') {
      prescriptionReference = param.valueReference?.reference || '';
    } else if (param.name === 'prescriber') {
      practitionerReference = param.valueReference?.reference || '';
    } else if (param.name === 'pharmacy') {
      if (isPharmacyResource(param.resource)) submittedPharmacy = param.resource;
      pharmacistReference =
        param.valueReference?.reference ||
        (submittedPharmacy?.id ? `${submittedPharmacy.resourceType}/${submittedPharmacy.id}` : '');
    } else if (param.name === 'source-patient') {
      patientReference = param.valueReference?.reference || '';
    }
  }

  // obtain drug information from database
  const prescription = getResource(requestBody, prescriptionReference) as MedicationRequest;
  const medicationCode = await getDrugCodeFromMedicationRequest(prescription, requestBody.entry);
  const patient = getResource(requestBody, patientReference) as Patient;
  const normalizedPharmacy = normalizePharmacyReference(pharmacistReference);
  const linkedPharmacy = normalizedPharmacy ? getResource(requestBody, normalizedPharmacy) : null;
  const pharmacy =
    submittedPharmacy &&
    (!normalizedPharmacy ||
      `${submittedPharmacy.resourceType}/${submittedPharmacy.id}` === normalizedPharmacy)
      ? submittedPharmacy
      : linkedPharmacy;

  const drug = medicationCode?.code
    ? await medicationCollection.findOne(medicationQueryForCoding(medicationCode)).exec()
    : null;

  // iterate through each requirement of the drug
  if (drug) {
    const orderSignCreatesCase = createsCaseAtOrderSign(drug);
    for (const requirement of drug.requirements) {
      // figure out which stakeholder the req corresponds to
      const stakeholder = requirement.stakeholderType;
      const stakeholderReference =
        stakeholder === 'prescriber'
          ? orderSignCreatesCase
            ? normalizePractitionerReference(practitionerReference)
            : practitionerReference
          : stakeholder === 'pharmacist'
          ? normalizedPharmacy
          : patientReference;

      // if the requirement is the one submitted continue
      if (requirement.resourceId === requirementId) {
        const pharmacyNpi =
          stakeholder === 'pharmacist'
            ? (requirementId === FABHALTA_PHARMACY_ENROLLMENT_FORM
                ? findPharmacyNpiAnswer(questionnaireResponse.item)
                : undefined) ??
              (isPharmacyResource(pharmacy) ? getPharmacyNpis(pharmacy.identifier)[0] : undefined)
            : undefined;
        // if the req submitted is a patient enrollment form and requires creating a new case
        if (requirement.createNewCase) {
          return await createMetRequirementAndNewCase(
            patient,
            drug,
            requirement,
            questionnaireResponse,
            stakeholderReference,
            practitionerReference,
            pharmacistReference,
            patientReference,
            prescriptionReference
          );
        } else {
          // If it's not the patient status requirement
          if (requirement.requiredToDispense) {
            return await createMetRequirementAndUpdateCase(
              drug,
              requirement,
              questionnaireResponse,
              stakeholderReference,
              patient,
              pharmacyNpi
            );
          } else {
            return await createMetRequirementAndUpdateCaseNotRequiredToDispense(
              patient,
              drug,
              requirement,
              questionnaireResponse,
              stakeholderReference
            );
          }
        }
      }
    }
  }

  throw new Error('No matching requirement found for the submitted questionnaire');
};

export { getResource, getQuestionnaireResponse };

export default router;
