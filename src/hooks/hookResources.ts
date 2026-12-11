import { randomUUID } from 'crypto';
import {
  MedicationRequest,
  Coding,
  FhirResource,
  Task,
  Patient,
  Bundle,
  Medication,
  BundleEntry,
  HealthcareService
} from 'fhir/r4';
import Card, { Link, Suggestion, Action } from '../cards/Card';
import { Hook, HookPrefetch, TypedRequestBody } from '../rems-cds-hooks/resources/HookTypes';
import config from '../config';
import { ndcQueryValues } from '../lib/ndc';
import {
  RemsCase,
  Requirement,
  medicationCollection,
  remsCaseCollection,
  Medication as MongooseMedication,
  MetRequirements
} from '../fhir/models';

import axios from 'axios';
import { ServicePrefetch } from '../rems-cds-hooks/resources/CdsService';
import { hydrate } from '../rems-cds-hooks/prefetch/PrefetchHydrator';
import {
  attachPharmacyEnrollments,
  createNewOrderSignRemsCase,
  createNewRemsCaseFromCDSHook,
  createsCaseAtOrderSign,
  findPatientDrugCase,
  normalizePharmacyReference,
  normalizePractitionerReference,
  handleStakeholderChangesAndRecordEvent,
  readCompletedPharmacyEnrollments
} from '../lib/etasu';
import {
  getPharmacyNpis,
  matchesPharmacyEnrollment,
  PharmacyIdentity
} from '../lib/pharmacyIdentity';

type HandleCallback = (
  res: any,
  hydratedPrefetch: HookPrefetch | undefined,
  contextRequest: FhirResource | undefined,
  patient: FhirResource | undefined,
  hook: Hook
) => Promise<void>;

export interface CardRule {
  links: Link[];
  summary?: string;
  stakeholderType?: string;
  cardDetails?: string;
}
export const CARD_DETAILS = 'Documentation Required, please complete form via Smart App link.';
// TODO: this codemap should be replaced with a system similar to original CRD questionnaire package operation
// the app doesn't necessarily have to use CQL for this.
export const codeMap: { [key: string]: CardRule[] } = {
  '2183126': [
    {
      links: [
        {
          label: 'Documentation Requirements',
          type: 'absolute',
          url: new URL(
            'https://www.accessdata.fda.gov/drugsatfda_docs/rems/Turalio_2020_08_04_REMS_Full.pdf'
          )
        },
        {
          label: 'Medication Guide',
          type: 'absolute',
          url: new URL(
            'https://daiichisankyo.us/prescribing-information-portlet/getPIContent?productName=Turalio_Med&inline=true'
          )
        },
        {
          label: 'Patient Guide',
          type: 'absolute',
          url: new URL(
            'https://www.accessdata.fda.gov/drugsatfda_docs/rems/Turalio_2020_12_16_Patient_Guide.pdf'
          )
        }
      ],
      stakeholderType: 'patient',
      summary: 'Turalio REMS Patient Requirements',
      cardDetails: CARD_DETAILS
    },
    {
      links: [
        {
          label: 'Documentation Requirements',
          type: 'absolute',
          url: new URL(
            'https://daiichisankyo.us/prescribing-information-portlet/getPIContent?productName=Turalio&inline=true'
          )
        },
        {
          label: 'Program Overview',
          type: 'absolute',
          url: new URL(
            'https://www.accessdata.fda.gov/drugsatfda_docs/rems/Turalio_2020_12_16_Program_Overview.pdf'
          )
        },
        {
          label: 'Prescriber Training',
          type: 'absolute',
          url: new URL(
            'https://www.accessdata.fda.gov/drugsatfda_docs/rems/Turalio_2020_12_16_Prescriber_Training.pdf'
          )
        }
      ],
      stakeholderType: 'prescriber',
      summary: 'Turalio REMS Prescriber Requirements',
      cardDetails: CARD_DETAILS
    }
  ],
  '6064': [
    {
      links: [
        {
          label: 'Documentation Requirements',
          type: 'absolute',
          url: new URL(
            'https://www.accessdata.fda.gov/drugsatfda_docs/rems/Isotretinoin_2021_10_8_REMS_Document.pdf'
          )
        },
        {
          label: 'Fact Sheet',
          type: 'absolute',
          url: new URL(
            'https://www.accessdata.fda.gov/drugsatfda_docs/rems/Isotretinoin_2021_10_8_Fact_Sheet.pdf'
          )
        },
        {
          label: 'Guide For Patients Who Can Get Pregnant',
          type: 'absolute',
          url: new URL(
            'https://www.accessdata.fda.gov/drugsatfda_docs/rems/Isotretinoin_2021_10_8_Guide_for_Patients_Who_Can_Get_pregnant.pdf'
          )
        },
        {
          label: 'Contraceptive Counseling Guide',
          type: 'absolute',
          url: new URL(
            'https://www.accessdata.fda.gov/drugsatfda_docs/rems/Isotretinoin_2021_10_8_Contraception_Counseling_Guide.pdf'
          )
        }
      ],
      stakeholderType: 'patient',
      summary: 'iPledge/Isotretinoin REMS Patient Requirements',
      cardDetails: CARD_DETAILS
    },
    {
      links: [
        {
          label: 'Prescriber Guide',
          type: 'absolute',
          url: new URL(
            'https://www.accessdata.fda.gov/drugsatfda_docs/rems/Isotretinoin_2021_10_8_Prescriber_Guide.pdf'
          )
        },
        {
          label: 'Prescriber Comprehension',
          type: 'absolute',
          url: new URL(
            'https://www.accessdata.fda.gov/drugsatfda_docs/rems/Isotretinoin_2021_10_8_Comprehension_Questions.pdf'
          )
        }
      ],
      stakeholderType: 'prescriber',
      summary: 'iPledge/Isotretinoin REMS Prescriber Requirements',
      cardDetails: CARD_DETAILS
    }
  ],
  '1237051': [
    {
      links: [
        {
          label: 'Documentation Requirements',
          type: 'absolute',
          url: new URL(
            'https://www.accessdata.fda.gov/drugsatfda_docs/rems/TIRF_2022_08_17_REMS_Document.pdf'
          )
        },
        {
          label: 'Patient Counseling Guide',
          type: 'absolute',
          url: new URL(
            'https://www.accessdata.fda.gov/drugsatfda_docs/rems/TIRF_2022_08_17_Patient_Counseling_Guide.pdf'
          )
        },
        {
          label: 'Patient FAQ',
          type: 'absolute',
          url: new URL(
            'https://tirfstorageproduction.blob.core.windows.net/tirf-public/tirf-patientfaq-frequently-asked-questions.pdf?skoid=417a7522-f809-43c4-b6a8-6b192d44b69e&sktid=59fc620e-de8c-4745-abcc-18182d1bf20e&skt=2022-09-20T19%3A06%3A21Z&ske=2022-09-26T19%3A11%3A21Z&sks=b&skv=2020-04-08&sv=2020-04-08&st=2021-03-21T21%3A27%3A00Z&se=2031-03-21T23%3A59%3A59Z&sr=b&sp=rc&sig=owSGAoUBZuCtsLE41F2XC3o12x%2BG%2Bt5ogykOIt796es%3D'
          )
        }
      ],
      stakeholderType: 'patient',
      summary: 'TIRF REMS Patient Requirements',
      cardDetails: CARD_DETAILS
    },
    {
      links: [
        {
          label: 'Prescriber Education',
          type: 'absolute',
          url: new URL(
            'https://www.accessdata.fda.gov/drugsatfda_docs/rems/TIRF_2022_08_17_Prescriber_Education.pdf'
          )
        },
        {
          label: 'Prescriber FAQ',
          type: 'absolute',
          url: new URL(
            'https://tirfstorageproduction.blob.core.windows.net/tirf-public/tirf-prfaq-frequently-asked-questions.pdf?skoid=417a7522-f809-43c4-b6a8-6b192d44b69e&sktid=59fc620e-de8c-4745-abcc-18182d1bf20e&skt=2022-09-20T19%3A06%3A53Z&ske=2022-09-26T19%3A11%3A53Z&sks=b&skv=2020-04-08&sv=2020-04-08&st=2021-03-21T21%3A35%3A43Z&se=2031-03-21T23%3A59%3A59Z&sr=b&sp=rc&sig=fqtDzsm7qi1G8MKau210Y3gNet%2Fi20zw2EThKODdEUM%3D'
          )
        }
      ],
      stakeholderType: 'prescriber',
      summary: 'TIRF REMS Prescriber Requirements',
      cardDetails: CARD_DETAILS
    }
  ],
  '2671075': [
    {
      links: [
        {
          label: 'Documentation Requirements',
          type: 'absolute',
          url: new URL(
            'https://www.accessdata.fda.gov/drugsatfda_docs/rems/Fabhalta_2026_07_16_REMS_Full.pdf'
          )
        },
        {
          label: 'Healthcare Provider Safety Brochure',
          type: 'absolute',
          url: new URL(
            'https://www.accessdata.fda.gov/drugsatfda_docs/rems/Fabhalta_2026_07_16_Healthcare_Provider_Safety_Brochure.pdf'
          )
        }
      ],
      stakeholderType: 'prescriber',
      summary: 'Fabhalta REMS Prescriber Requirements',
      cardDetails: CARD_DETAILS
    },
    {
      links: [
        {
          label: 'Patient Guide',
          type: 'absolute',
          url: new URL(
            'https://www.accessdata.fda.gov/drugsatfda_docs/rems/Fabhalta_2026_07_16_Patient_Guide.pdf'
          )
        },
        {
          label: 'Patient Safety Card',
          type: 'absolute',
          url: new URL(
            'https://www.accessdata.fda.gov/drugsatfda_docs/rems/Fabhalta_2026_07_16_Patient_Safety_Card.pdf'
          )
        }
      ],
      stakeholderType: 'patient',
      summary: 'Fabhalta REMS Patient Resources',
      cardDetails: CARD_DETAILS
    },
    {
      links: [
        {
          label: 'Healthcare Provider Safety Brochure',
          type: 'absolute',
          url: new URL(
            'https://www.accessdata.fda.gov/drugsatfda_docs/rems/Fabhalta_2026_07_16_Healthcare_Provider_Safety_Brochure.pdf'
          )
        }
      ],
      stakeholderType: 'pharmacist',
      summary: 'Fabhalta REMS Pharmacy Requirements',
      cardDetails: CARD_DETAILS
    }
  ],
  '2119387': [
    {
      links: [
        {
          label: 'Outpatient Healthcare Setting Enrollment',
          type: 'absolute',
          url: new URL(
            'https://www.accessdata.fda.gov/drugsatfda_docs/rems/Spravato_2026_06_24_Outpatient_Healthcare_Setting_Enrollment_Form.pdf'
          )
        },
        {
          label: 'Inpatient Healthcare Setting Enrollment',
          type: 'absolute',
          url: new URL(
            'https://www.accessdata.fda.gov/drugsatfda_docs/rems/Spravato_2026_06_24_Inpatient_Healthcare_Setting_Enrollment_Form.pdf'
          )
        }
      ],
      stakeholderType: 'prescriber',
      summary: 'Spravato REMS Healthcare Setting Requirements',
      cardDetails: CARD_DETAILS
    },
    {
      links: [
        {
          label: 'FDA Patient Enrollment PDF',
          type: 'absolute',
          url: new URL(
            'https://www.accessdata.fda.gov/drugsatfda_docs/rems/Spravato_2026_06_24_Patient_Enrollment_Form.pdf'
          )
        },
        {
          label: 'REMS Program Overview',
          type: 'absolute',
          url: new URL(
            'https://www.accessdata.fda.gov/drugsatfda_docs/rems/Spravato_2026_06_24_REMS_Program_Overview.pdf'
          )
        }
      ],
      stakeholderType: 'patient',
      summary: 'Spravato REMS Patient Resources',
      cardDetails: CARD_DETAILS
    },
    {
      links: [
        {
          label: 'FDA Pharmacy Enrollment PDF',
          type: 'absolute',
          url: new URL(
            'https://www.accessdata.fda.gov/drugsatfda_docs/rems/Spravato_2026_06_24_Pharmacy_Enrollment_Form.pdf'
          )
        }
      ],
      stakeholderType: 'pharmacist',
      summary: 'Spravato REMS Pharmacy Requirements',
      cardDetails: CARD_DETAILS
    }
  ],
  '1666386': [
    {
      links: [
        {
          label: 'Medication Guide',
          type: 'absolute',
          url: new URL(
            'https://www.accessdata.fda.gov/drugsatfda_docs/rems/Addyi_2019_10_09_Medication_Guide.pdf'
          )
        }
      ],
      stakeholderType: '',
      summary: 'Addyi REMS Patient Information',
      cardDetails: 'Please review safety documentation'
    }
  ]
};
codeMap['65597-407-20'] = codeMap['2183126'];
codeMap['99999-407-20'] = [
  {
    links: [
      {
        label: 'Documentation Requirements',
        type: 'absolute',
        url: new URL(
          'https://www.accessdata.fda.gov/drugsatfda_docs/rems/Turalio_2020_08_04_REMS_Full.pdf'
        )
      },
      {
        label: 'Medication Guide',
        type: 'absolute',
        url: new URL(
          'https://daiichisankyo.us/prescribing-information-portlet/getPIContent?productName=Turalio_Med&inline=true'
        )
      },
      {
        label: 'Patient Guide',
        type: 'absolute',
        url: new URL(
          'https://www.accessdata.fda.gov/drugsatfda_docs/rems/Turalio_2020_12_16_Patient_Guide.pdf'
        )
      }
    ],
    stakeholderType: 'patient',
    summary: 'Pexidartinib Hydrochloride REMS Patient Requirements',
    cardDetails: CARD_DETAILS
  },
  {
    links: [
      {
        label: 'Documentation Requirements',
        type: 'absolute',
        url: new URL(
          'https://daiichisankyo.us/prescribing-information-portlet/getPIContent?productName=Turalio&inline=true'
        )
      },
      {
        label: 'Program Overview',
        type: 'absolute',
        url: new URL(
          'https://www.accessdata.fda.gov/drugsatfda_docs/rems/Turalio_2020_12_16_Program_Overview.pdf'
        )
      },
      {
        label: 'Prescriber Training',
        type: 'absolute',
        url: new URL(
          'https://www.accessdata.fda.gov/drugsatfda_docs/rems/Turalio_2020_12_16_Prescriber_Training.pdf'
        )
      }
    ],
    stakeholderType: 'prescriber',
    summary: 'Pexidartinib Hydrochloride REMS Prescriber Requirements',
    cardDetails: CARD_DETAILS
  }
];

const RXNORM = 'http://www.nlm.nih.gov/research/umls/rxnorm';
const NDC = 'http://hl7.org/fhir/sid/ndc';

const isNdcCoding = (coding: Coding) => coding.system?.toLowerCase().endsWith('/ndc');
const hasCardRules = (code: string) => Object.prototype.hasOwnProperty.call(codeMap, code);

export function medicationQueryForCoding(coding: Coding) {
  return isNdcCoding(coding)
    ? { ndcCode: { $in: coding.code ? ndcQueryValues(coding.code) : [] } }
    : { code: coding.code, codeSystem: coding.system };
}

const getCardRules = (selectedCode: string | undefined, drug: MongooseMedication | null) =>
  codeMap[selectedCode ?? ''] ?? codeMap[drug?.code ?? ''] ?? codeMap[drug?.ndcCode ?? ''] ?? [];

export const validCodes: Coding[] = Object.keys(codeMap).map(code => ({
  code,
  system: /^\d+-\d+-\d+$/.test(code) ? NDC : RXNORM
}));
const source = {
  label: config.server.name,
  url: new URL('https://github.com/mcode/rems-admin')
};

export async function selectMedicationCoding(codings: Coding[] = []): Promise<Coding | null> {
  const usableCodings = Array.isArray(codings)
    ? codings.filter(
        coding =>
          typeof coding?.system === 'string' &&
          typeof coding.code === 'string' &&
          coding.code.trim()
      )
    : [];
  const ndcCodings = usableCodings.filter(isNdcCoding);
  const rxNormCodings = usableCodings.filter(coding => coding.system === RXNORM);
  const uncataloguedNdcs = ndcCodings.flatMap(({ code }) =>
    code && !hasCardRules(code) ? ndcQueryValues(code) : []
  );
  const configured = uncataloguedNdcs.length
    ? await medicationCollection.find({ ndcCode: { $in: uncataloguedNdcs } }, { ndcCode: 1 }).lean()
    : [];

  return (
    ndcCodings.find(
      ({ code }) =>
        code &&
        (hasCardRules(code) ||
          ndcQueryValues(code).some(ndc => configured.some(drug => drug.ndcCode === ndc)))
    ) ??
    rxNormCodings.find(({ code }) => code && hasCardRules(code)) ??
    rxNormCodings[0] ??
    ndcCodings[0] ??
    usableCodings[0] ??
    null
  );
}

function matchesMedicationReference(
  resource: FhirResource | undefined,
  reference: string
): boolean {
  return (
    resource?.resourceType === 'Medication' &&
    !!resource.id &&
    (reference === `Medication/${resource.id}` || reference.endsWith(`/Medication/${resource.id}`))
  );
}

function findContainedMedication(request: MedicationRequest, reference: string) {
  return request.contained?.find(
    (resource): resource is Medication =>
      resource.resourceType === 'Medication' &&
      (reference === `#${resource.id}` || matchesMedicationReference(resource, reference))
  );
}

function findMedicationInEntries(entries: BundleEntry[] | undefined, reference: string) {
  return entries?.find(
    entry =>
      matchesMedicationReference(entry.resource, reference) ||
      (entry.fullUrl === reference && entry.resource?.resourceType === 'Medication')
  )?.resource as Medication | undefined;
}

export async function getDrugCodeFromMedicationRequest(
  resource: FhirResource | undefined,
  entries?: BundleEntry[]
): Promise<Coding | null> {
  if (resource?.resourceType !== 'MedicationRequest') {
    return null;
  }

  if (resource.medicationCodeableConcept) {
    return selectMedicationCoding(resource.medicationCodeableConcept.coding);
  }

  const reference = resource.medicationReference?.reference;
  if (!reference) {
    return null;
  }

  const medication =
    findContainedMedication(resource, reference) ??
    (!reference.startsWith('#') ? findMedicationInEntries(entries, reference) : undefined);
  return selectMedicationCoding(medication?.code?.coding);
}

async function getHookMedicationCoding(
  request: MedicationRequest,
  prefetch: HookPrefetch | undefined,
  hook: Hook
): Promise<Coding | null> {
  const reference = request.medicationReference?.reference;
  if (request.medicationCodeableConcept || !reference || reference.startsWith('#')) {
    return getDrugCodeFromMedicationRequest(request);
  }

  const prefetchedEntries = Object.values(prefetch ?? {}).flatMap(resource =>
    resource?.resourceType === 'Bundle' ? resource.entry ?? [] : [{ resource }]
  );
  const draftOrders = hook.context.draftOrders;
  const medication =
    findContainedMedication(request, reference) ??
    findMedicationInEntries(prefetchedEntries, reference) ??
    findMedicationInEntries(
      typeof draftOrders === 'object' && !Array.isArray(draftOrders)
        ? draftOrders.entry
        : undefined,
      reference
    );

  if (medication) {
    return selectMedicationCoding(medication.code?.coding);
  }

  if (hook.fhirServer && hook.fhirAuthorization?.access_token) {
    const base = String(hook.fhirServer).replace(/\/$/, '');
    const relative = reference.startsWith(base + '/')
      ? reference.slice(base.length + 1)
      : reference;
    if (/^Medication\/[A-Za-z0-9.-]+(?:\/_history\/[A-Za-z0-9.-]+)?$/.test(relative)) {
      try {
        const fetched: FhirResource = await getFhirResource(relative, {
          body: { ...hook, fhirServer: base }
        });
        if (fetched.resourceType === 'Medication') {
          return selectMedicationCoding(fetched.code?.coding);
        }
      } catch (error) {
        console.warn('Failed to read the referenced Medication from the hook FHIR server');
      }
    }
  }

  return null;
}

export function getFhirResource(token: string, req: TypedRequestBody) {
  const ehrUrl = `${req.body.fhirServer}/${token}`;
  const access_token = req.body.fhirAuthorization?.access_token;
  const options = {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${access_token}`
    }
  };
  const response = axios(ehrUrl, options);
  return response.then(e => {
    return e.data;
  });
}
function coverageAppContext(request: MedicationRequest | undefined): string {
  const coverage = request?.insurance?.[0]?.reference;
  return coverage ? `&coverage=${coverage}` : '';
}

export function createSmartLink(
  requirementName: string,
  appContext: string | null,
  request: MedicationRequest | undefined
) {
  let order;
  if (config.general.fullResourceInAppContext) {
    order = JSON.stringify(request);
  } else {
    order = request?.resourceType + '/' + request?.id;
  }

  const newLink: Link = {
    label: requirementName + ' Form',
    url: new URL(config.smart.endpoint),
    type: 'smart',
    appContext: `${appContext}&order=${order}${coverageAppContext(request)}`
  };
  return newLink;
}
export function buildErrorCard(reason: string) {
  const errorCard = new Card('Bad Request', reason, source, 'warning');
  const cards = {
    cards: [errorCard.card]
  };
  return cards;
}

const getErrorCard = (
  hydratedPrefetch: HookPrefetch | undefined,
  contextRequest: FhirResource | undefined,
  medicationCode: Coding | null
): { cards: Card[] } | null => {
  if (!contextRequest) {
    return buildErrorCard('DraftOrders does not contain a request');
  }

  if (contextRequest && contextRequest.resourceType !== 'MedicationRequest') {
    return buildErrorCard('DraftOrders does not contain a MedicationRequest');
  }

  const prefetchRequest = hydratedPrefetch?.request;

  if (
    prefetchRequest?.id &&
    contextRequest &&
    contextRequest.id &&
    prefetchRequest.id.replace('MedicationRequest/', '') !==
      contextRequest.id.replace('MedicationRequest/', '')
  ) {
    return buildErrorCard('Context draftOrder does not match prefetch MedicationRequest ID');
  }

  if (!medicationCode?.code) {
    return buildErrorCard('MedicationRequest does not contain a code');
  }

  return null;
};

// handles order-sign and order-select currently
export const handleCardOrder = async (
  res: any,
  hydratedPrefetch: HookPrefetch | undefined,
  contextRequest: FhirResource | undefined,
  resource: FhirResource | undefined,
  hook: Hook,
  orderSign = false
): Promise<void> => {
  const patient = resource?.resourceType === 'Patient' ? resource : undefined;
  const prefetchedPharmacy =
    hydratedPrefetch?.pharmacy?.resourceType === 'HealthcareService'
      ? hydratedPrefetch.pharmacy
      : undefined;
  const request = contextRequest?.resourceType === 'MedicationRequest' ? contextRequest : undefined;
  const coding = request ? await getHookMedicationCoding(request, hydratedPrefetch, hook) : null;
  const errorCard = getErrorCard(hydratedPrefetch, contextRequest, coding);
  if (errorCard || !request || !coding?.code) {
    res.json(errorCard);
    return;
  }

  const { code, system, display } = coding;
  const drug = await medicationCollection.findOne(medicationQueryForCoding(coding)).exec();
  if (
    !drug &&
    !validCodes.some(candidate => candidate.code === code && candidate.system === system)
  ) {
    res.json(buildErrorCard('Unsupported code'));
    return;
  }
  const pharmacy = await getHookPharmacy(prefetchedPharmacy, request, hook);
  const pharmacyReference = pharmacy?.reference ?? '';
  const fhirServer = hook.fhirServer ? String(hook.fhirServer) : undefined;
  const orderSignCreatesCase = drug && createsCaseAtOrderSign(drug);
  const practitionerReference = orderSignCreatesCase
    ? normalizePractitionerReference(hook.context.userId)
    : request.requester?.reference || '';
  const medicationRequestReference = `${request.resourceType}/${request.id}`;

  let remsCase: RemsCase | null = patient && drug ? await findPatientDrugCase(patient, drug) : null;

  if (remsCase && drug && (orderSignCreatesCase ? orderSign : fhirServer)) {
    try {
      remsCase = await handleStakeholderChangesAndRecordEvent(
        remsCase,
        drug,
        practitionerReference,
        pharmacyReference,
        medicationRequestReference,
        fhirServer
      );
    } catch (error) {
      console.error('Failed to handle stakeholder changes:', error);
    }
  } else if (!remsCase && orderSign && orderSignCreatesCase && drug && patient) {
    try {
      remsCase = await createNewOrderSignRemsCase(
        patient,
        drug,
        practitionerReference,
        pharmacyReference,
        hook.context.patientId,
        medicationRequestReference,
        fhirServer
      );
    } catch (error) {
      console.error('Failed to create REMS case from CDS Hook:', error);
    }
  } else if (
    !remsCase &&
    !orderSignCreatesCase &&
    drug &&
    !drug.deferCaseUntilEnrollment &&
    patient &&
    fhirServer &&
    drug.requirements.some(requirement => requirement.requiredToDispense)
  ) {
    try {
      remsCase = await createNewRemsCaseFromCDSHook(
        patient,
        drug,
        practitionerReference,
        prefetchedPharmacy ? pharmacyReference : '',
        `Patient/${patient.id}`,
        medicationRequestReference,
        fhirServer
      );
      console.log(`Created REMS case from CDS Hook with originating server: ${fhirServer}`);
    } catch (error) {
      console.error('Failed to create REMS case from CDS Hook:', error);
    }
  }

  let pharmacyEnrollments: MetRequirements[] = [];
  if (pharmacy && drug) {
    try {
      const enrollments = await readCompletedPharmacyEnrollments(drug, pharmacy, remsCase);
      if (orderSign && remsCase && enrollments.length) {
        // The attachment can mutate its case before a write fails.
        remsCase = await attachPharmacyEnrollments(remsCase.$clone(), drug, pharmacy, enrollments);
      }
      pharmacyEnrollments = enrollments;
    } catch (error) {
      console.error('Failed to look up or attach pharmacy enrollments:', error);
    }
  }

  const patientId = hook.context.patientId?.replace(/^Patient\//, '');
  const suggestionPatient: Patient | undefined =
    patient ?? (patientId ? { resourceType: 'Patient', id: patientId } : undefined);
  const rules = getCardRules(code, drug);
  const cards = (
    await Promise.all(
      rules
        .filter(rule => rule.stakeholderType !== 'pharmacist')
        .map(getCardOrEmptyArrayFromRules(display, drug, remsCase, request, suggestionPatient))
    )
  ).flat();

  const pharmacyCard = createPharmacyStatusCard(
    pharmacy,
    drug,
    display,
    pharmacy ? pharmacyEnrollments : remsCase?.metRequirements ?? [],
    rules.find(rule => rule.stakeholderType === 'pharmacist'),
    request,
    suggestionPatient
  );
  if (pharmacyCard) {
    cards.unshift(pharmacyCard);
  }

  res.json({ cards });
};

type HookPharmacy = PharmacyIdentity & {
  name: string;
  location?: string;
};

async function getHookPharmacy(
  prefetched: HealthcareService | undefined,
  request: MedicationRequest,
  hook: Hook
): Promise<HookPharmacy | undefined> {
  if (prefetched) {
    return {
      reference: prefetched.id ? `HealthcareService/${prefetched.id}` : '',
      name: prefetched.name || 'Selected pharmacy',
      npis: getPharmacyNpis(prefetched.identifier),
      location: prefetched.location?.[0]?.display
    };
  }

  const performer = request.dispenseRequest?.performer;
  const reference = normalizePharmacyReference(performer?.reference);
  if (!/^(HealthcareService|Organization)\/[A-Za-z0-9.-]+$/.test(reference)) return;

  if (hook.fhirServer && hook.fhirAuthorization?.access_token) {
    try {
      const fhirServer = String(hook.fhirServer).replace(/\/$/, '');
      const pharmacy: FhirResource = await getFhirResource(reference, {
        body: { ...hook, fhirServer }
      });
      if (
        pharmacy.resourceType === 'HealthcareService' ||
        pharmacy.resourceType === 'Organization'
      ) {
        return {
          reference,
          name: performer?.display || pharmacy.name || 'The selected pharmacy',
          npis: getPharmacyNpis(pharmacy.identifier),
          location:
            pharmacy.resourceType === 'HealthcareService'
              ? pharmacy.location?.[0]?.display
              : undefined
        };
      }
    } catch {
      console.warn('Failed to read the referenced pharmacy from the hook FHIR server');
    }
  }

  return { reference, name: performer?.display || 'The selected pharmacy', npis: [] };
}

const createPharmacyStatusCard = (
  pharmacy: HookPharmacy | undefined,
  drug: MongooseMedication | null,
  display: string | undefined,
  completed: readonly Partial<MetRequirements>[],
  rule: CardRule | undefined,
  request: MedicationRequest,
  patient: Patient | undefined
): Card | undefined => {
  const requirements =
    drug?.requirements.filter(
      requirement => requirement.stakeholderType === 'pharmacist' && requirement.requiredToDispense
    ) ?? [];

  const unmet = requirements.filter(
    requirement =>
      !completed.some(
        entry =>
          entry.completed &&
          entry.requirementName === requirement.name &&
          (!pharmacy || matchesPharmacyEnrollment(entry, pharmacy))
      )
  );

  const withForm = (requirement: Requirement) => !!requirement.appContext;
  const links = getSmartLinks(unmet, request, withForm);
  if (!pharmacy && !links.length) return;

  const isCertified = !!(pharmacy && drug && !unmet.length);
  const drugDisplay = display || 'this medication';
  let detail = `The dispensing pharmacy is not yet certified for ${drugDisplay} REMS dispensing.`;
  if (pharmacy) {
    const name = pharmacy.location ? `${pharmacy.name} (${pharmacy.location})` : pharmacy.name;
    detail = `${name} **is ${
      isCertified ? 'certified' : 'not yet certified'
    }** for ${drugDisplay} REMS dispensing. This medication **${
      isCertified ? 'can' : 'cannot yet'
    }** be dispensed at this location.`;
  }
  if (links.length) {
    detail += ' The pharmacy must complete the form below.';
  }

  const card = new Card(
    'Pharmacy Certification Status',
    detail,
    source,
    isCertified ? 'info' : 'warning'
  );
  if (links.length) {
    card.addLinks([...(rule?.links ?? []), ...links]);
    card.addSuggestions(getSuggestions(unmet, request, patient, withForm));
  }
  return card;
};

const getCardOrEmptyArrayFromRules =
  (
    display: string | undefined,
    drug: MongooseMedication | null,
    remsCase: RemsCase | null,
    request: MedicationRequest,
    patient: Patient | undefined
  ) =>
  async (rule: CardRule): Promise<Card | never[]> => {
    const card = new Card(
      rule.summary || display || 'Rems',
      rule.cardDetails || CARD_DETAILS,
      source,
      'info'
    );

    // no construction needed
    const absoluteLinks = rule.links.filter(e => e.type === 'absolute');
    card.addLinks(absoluteLinks);

    const requirements =
      drug?.requirements.filter(
        requirement => requirement.stakeholderType === rule.stakeholderType
      ) || [];

    // process the smart links from the medicationCollection
    // TODO: smart links should be built with discovered questionnaires, not hard coded ones
    const predicate = (requirement: Requirement) => {
      const metRequirement =
        remsCase &&
        remsCase.metRequirements.find(
          metRequirement => metRequirement.requirementName === requirement.name
        );
      const formNotProcessed = metRequirement && !metRequirement.completed;
      const notFound = remsCase && !metRequirement;
      const noEtasuToCheckAndRequiredToDispense = !remsCase && requirement.requiredToDispense;

      // Only show forms that are not required to dispense (like patient status) if case is approved
      if (!requirement.requiredToDispense && remsCase && remsCase.status !== 'Approved') {
        return false;
      }

      return formNotProcessed || notFound || noEtasuToCheckAndRequiredToDispense;
    };

    const smartLinks: Link[] = getSmartLinks(requirements, request, predicate);
    card.addLinks(smartLinks);

    const suggestions: Suggestion[] = getSuggestions(requirements, request, patient, predicate);
    card.addSuggestions(suggestions);

    const unmetRequirementSmartLinkCount = smartLinks.length;
    const smartLinkCount = requirements.length;
    const existsSmartLinksToNeededForms = unmetRequirementSmartLinkCount > 0;
    const isInformationOnlyCard = smartLinkCount === 0;

    if (existsSmartLinksToNeededForms || isInformationOnlyCard) {
      return card;
    }

    return [];
  };

const getSmartLinks = (
  requirements: Requirement[],
  request: MedicationRequest,
  predicate: (requirement: Requirement) => boolean
): Link[] => {
  return requirements.map(getLinkOrEmptyArray(request, predicate)).flat() || [];
};

const getSuggestions = (
  requirements: Requirement[],
  request: MedicationRequest,
  patient: Patient | undefined,
  predicate: (requirement: Requirement) => boolean
): Suggestion[] => {
  return (
    (patient && requirements.map(getSuggestionOrEmptyArray(patient, request, predicate)).flat()) ||
    []
  );
};

// handles preliminary card creation.  ALL hooks should go through this function.
// make sure code here is applicable to all supported hooks.
export async function handleCard(
  req: TypedRequestBody,
  res: any,
  hydratedPrefetch: HookPrefetch,
  contextRequest: FhirResource | undefined,
  callback: HandleCallback
) {
  const context = req.body.context;
  const patient = hydratedPrefetch?.patient;
  const practitioner = hydratedPrefetch?.practitioner;

  console.log('    Patient: ' + patient?.id);

  // verify ids
  if (
    patient?.id &&
    patient.id.replace('Patient/', '') !== context.patientId?.replace('Patient/', '')
  ) {
    res.json(buildErrorCard('Context patientId does not match prefetch Patient ID'));
    return;
  }
  if (
    practitioner?.id &&
    practitioner.id.replace('Practitioner/', '') !== context.userId?.replace('Practitioner/', '')
  ) {
    res.json(buildErrorCard('Context userId does not match prefetch Practitioner ID'));
    return;
  }
  return callback(res, hydratedPrefetch, contextRequest, patient, req.body);
}

// handles all hooks, any supported hook should pass through this function
export async function handleHook(
  req: TypedRequestBody,
  res: any,
  hookPrefetch: ServicePrefetch,
  contextRequest: FhirResource | undefined,
  callback: HandleCallback
) {
  try {
    const { fhirServer, fhirAuthorization, prefetch } = req.body;
    const hydratedPrefetch =
      fhirServer && fhirAuthorization?.access_token
        ? await hydrate(getFhirResource, hookPrefetch, req.body)
        : prefetch ?? {};
    await handleCard(req, res, hydratedPrefetch, contextRequest, callback);
  } catch (error) {
    console.error(error);
    res.json(buildErrorCard('Unknown Error'));
  }
}

// process the MedicationRequests to add the Medication into contained resources
const refersToMedication = (entry: BundleEntry<FhirResource>): boolean =>
  entry.resource?.resourceType === 'Medication';

const refersToMedicationRequest = (entry: BundleEntry<FhirResource>): boolean =>
  entry.resource?.resourceType === 'MedicationRequest';

const refersToMedicationWithMedicationReference = (e: BundleEntry<MedicationRequest>): boolean =>
  !!e.resource?.medicationReference;

const isBundleEntryMedicationReferenced =
  (medicationRequestEntry: BundleEntry<MedicationRequest>) =>
  (medicationEntry: BundleEntry<Medication>): boolean =>
    medicationEntry?.resource?.resourceType + '/' + medicationEntry?.resource?.id ===
    medicationRequestEntry.resource?.medicationReference?.reference;

const createBundleEntryWhoseMedicationRequestContainsReferencedMedication =
  (medicationEntries: BundleEntry<Medication>[]) =>
  (medicationRequestEntry: BundleEntry<MedicationRequest>): BundleEntry<MedicationRequest> => {
    if (!medicationRequestEntry.resource) {
      return medicationRequestEntry;
    }
    const referencedMedication = medicationEntries.find(
      isBundleEntryMedicationReferenced(medicationRequestEntry)
    )?.resource;
    const contained = getContained(medicationRequestEntry, referencedMedication);
    const mutatedMedicationRequestEntry: BundleEntry<MedicationRequest> = {
      ...medicationRequestEntry,
      resource: {
        ...medicationRequestEntry.resource,
        contained
      }
    };
    return mutatedMedicationRequestEntry;
  };

const getContained = (
  medicationRequestEntry: BundleEntry<MedicationRequest>,
  referencedMedication: Medication | undefined
): FhirResource[] => {
  const existingContained = medicationRequestEntry.resource?.contained;
  if (existingContained) {
    const foundReferencedMedication = existingContained.find(
      c => c.id === referencedMedication?.id
    );
    if (foundReferencedMedication || !referencedMedication) {
      return existingContained;
    }
    return [...existingContained, referencedMedication];
  }
  if (!referencedMedication) {
    return [];
  }
  return [referencedMedication];
};

const processMedicationRequests = (
  medicationRequestsBundle: Bundle<MedicationRequest | Medication | FhirResource> | undefined
): Bundle<MedicationRequest | Medication | FhirResource> | undefined => {
  if (!medicationRequestsBundle) {
    return undefined;
  }
  const { entry = [], ...rest } = medicationRequestsBundle;
  const medicationRequestEntries = entry.filter(
    refersToMedicationRequest
  ) as BundleEntry<MedicationRequest>[];
  const medicationRequestEntriesWithMedicationReference = medicationRequestEntries.filter(
    refersToMedicationWithMedicationReference
  );
  const medicationEntries = entry.filter(refersToMedication) as BundleEntry<Medication>[];
  const medicationRequestEntriesMutatedWithMedicationReference =
    medicationRequestEntriesWithMedicationReference.map(
      createBundleEntryWhoseMedicationRequestContainsReferencedMedication(medicationEntries)
    );
  const otherEntries = entry.filter(e => !refersToMedication(e) && !refersToMedicationRequest(e));
  const medicationRequestEntriesWithoutMedicationReference = medicationRequestEntries.filter(
    e => !refersToMedicationWithMedicationReference(e)
  );
  return {
    ...rest,
    entry: [
      ...otherEntries,
      ...medicationEntries,
      ...medicationRequestEntriesWithoutMedicationReference,
      ...medicationRequestEntriesMutatedWithMedicationReference
    ]
  };
};

const getCardOrEmptyArrayFromCases =
  (entries: BundleEntry[] | undefined) =>
  async ({
    drugCode,
    drugNdcCode,
    drugName,
    metRequirements,
    status
  }: RemsCase): Promise<Card | never[]> => {
    const drug = await medicationCollection
      .findOne(drugNdcCode ? { ndcCode: drugNdcCode } : { code: drugCode, name: drugName })
      .exec();
    if (!drug) return [];

    // Resolve the order's product before matching it to a case. Turalio and generic
    // pexidartinib share an RxNorm code, so matching by that code alone is ambiguous.
    let request: MedicationRequest | undefined;
    let selectedCode: string | undefined;
    for (const entry of entries ?? []) {
      if (entry.resource?.resourceType !== 'MedicationRequest') continue;
      const coding = await getDrugCodeFromMedicationRequest(entry.resource, entries);
      if (!coding?.code) continue;
      const orderedDrug = await medicationCollection
        .findOne(medicationQueryForCoding(coding))
        .exec();
      if (
        orderedDrug &&
        (drug.ndcCode
          ? orderedDrug.ndcCode === drug.ndcCode
          : orderedDrug.code === drug.code && orderedDrug.name === drug.name)
      ) {
        request = entry.resource;
        selectedCode = coding.code;
        break;
      }
    }

    if (!request) return [];

    const rule = getCardRules(selectedCode, drug).find(rule => rule.stakeholderType === 'patient');
    const card = new Card(rule?.summary || drugName || 'Rems', CARD_DETAILS, source, 'info');
    card.addLinks(rule?.links ?? []);

    // find all of the matching patient forms
    const requirements =
      drug?.requirements.filter(requirement => requirement.stakeholderType === 'patient') || [];

    // loop through all of the ETASU requirements for this drug
    const predicate = (requirement: Requirement) => {
      // match the requirement to the metRequirement of the REMS case
      const metRequirement = metRequirements.find(metRequirement => {
        return metRequirement.requirementName === requirement.name;
      });
      const formNotProcessed = metRequirement && !metRequirement.completed;
      const notFound = !metRequirement;

      // Only show forms that are not required to dispense (like patient status) if case is approved
      if (!requirement.requiredToDispense && status !== 'Approved') {
        return false;
      }

      return formNotProcessed || notFound;
    };

    const smartLinks = getSmartLinks(requirements, request, predicate);
    card.addLinks(smartLinks);

    return card;
  };

const getLinkOrEmptyArray =
  (request: MedicationRequest, predicate: (requirement: Requirement) => boolean) =>
  (requirement: Requirement): Link | [] => {
    const link = createSmartLink(requirement.name, requirement.appContext, request);

    if (predicate(requirement)) {
      return link;
    }

    return [];
  };

const getSuggestionOrEmptyArray =
  (
    patient: Patient,
    request: MedicationRequest,
    predicate: (requirement: Requirement) => boolean
  ) =>
  (requirement: Requirement): Suggestion | [] => {
    const suggestion = getQuestionnaireSuggestion(requirement, patient, request);

    if (suggestion && predicate(requirement)) {
      return suggestion;
    }

    return [];
  };

// handles patient-view and encounter-start currently
export const handleCardEncounter = async (
  res: any,
  hookPrefetch: HookPrefetch | undefined,
  _contextRequest: FhirResource | undefined,
  resource: FhirResource | undefined
): Promise<void> => {
  const patient = resource?.resourceType === 'Patient' ? resource : undefined;
  const medResource = hookPrefetch?.medicationRequests;
  const medicationRequestsBundle =
    medResource?.resourceType === 'Bundle'
      ? // process the MedicationRequests to add the Medication into contained resources
        processMedicationRequests(medResource)
      : undefined;

  // find all matching REMS cases for the patient
  const patientName = patient?.name?.[0];
  const patientBirth = patient?.birthDate;
  const remsCaseList = await remsCaseCollection.find({
    patientFirstName: patientName?.given?.[0],
    patientLastName: patientName?.family,
    patientDOB: patientBirth
  });

  // loop through all the REMS cases in the list
  const promises = remsCaseList.map(getCardOrEmptyArrayFromCases(medicationRequestsBundle?.entry));

  const cards = (await Promise.all(promises)).flat();

  res.json({ cards });
};

export const getQuestionnaireSuggestion = (
  requirement: Requirement,
  patient: Patient,
  request: MedicationRequest
): Suggestion | undefined => {
  if (requirement.appContext && requirement.appContext.includes('=')) {
    const qArr = requirement.appContext.split('='); // break up into parts
    let qUrl = null;
    for (let i = 0; i < qArr.length; i++) {
      if (qArr[i].toLowerCase() === 'questionnaire') {
        if (i + 1 < qArr.length) {
          // not at end of array
          qUrl = qArr[i + 1];
        }
      }
    }
    if (qUrl) {
      const action: Action = {
        type: 'create',
        description: `Create task for "completion of ${requirement.name} Questionnaire"`,
        resource: createQuestionnaireCompletionTask(requirement, patient, qUrl, request)
      };
      const suggestion: Suggestion = {
        uuid: randomUUID(),
        label: `Add "Completion of ${requirement.name} Questionnaire" to task list`,
        actions: [action]
      };
      return suggestion;
    }
  }
  return undefined;
};

export function createQuestionnaireCompletionTask(
  requirement: Requirement,
  patient: Patient,
  questionnaireUrl: string,
  request: MedicationRequest
) {
  const taskResource: Task = {
    resourceType: 'Task',
    status: 'ready',
    intent: 'order',
    code: {
      coding: [
        {
          system: 'http://hl7.org/fhir/uv/sdc/CodeSystem/temp',
          code: 'complete-questionnaire'
        },
        {
          system: 'http://hl7.org/fhir/smart-app-launch/CodeSystem/smart-codes',
          code: 'launch-app-ehr',
          display: 'Launch application using the SMART EHR launch'
        }
      ]
    },
    description: `Complete ${requirement.name} Questionnaire`,
    for: {
      reference: `${patient.resourceType}/${patient.id}`
    },
    requester: {
      reference: `${request.requester?.reference}`
    },
    authoredOn: `${new Date(Date.now()).toISOString()}`,
    input: [
      {
        type: {
          text: 'questionnaire'
        },
        valueCanonical: `${questionnaireUrl}`
      },
      {
        type: {
          coding: [
            {
              system: 'http://hl7.org/fhir/smart-app-launch/CodeSystem/smart-codes',
              code: 'smartonfhir-application',
              display: 'SMART on FHIR application URL.'
            }
          ]
        },
        valueUrl: config.smart.endpoint
      },
      {
        type: {
          coding: [
            {
              system: 'http://hl7.org/fhir/smart-app-launch/CodeSystem/smart-codes',
              code: 'smartonfhir-appcontext',
              display: 'Application context related to this launch.'
            }
          ]
        },
        valueString: `${requirement.appContext}&order=${JSON.stringify(
          request
        )}${coverageAppContext(request)}`
      }
    ]
  };
  return taskResource;
}
