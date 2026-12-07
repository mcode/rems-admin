import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import sinon from 'sinon';
import type {
  Bundle,
  Coding,
  GuidanceResponse,
  HealthcareService,
  Medication as FhirMedication,
  MedicationRequest,
  OperationOutcome,
  Organization,
  Parameters,
  ParametersParameter,
  Patient,
  QuestionnaireItem
} from 'fhir/r4';
import type { Card } from '../../src/rems-cds-hooks/resources/HookTypes';
import config from '../../src/config';
import { FhirUtilities } from '../../src/fhir/utilities';
import {
  Medication,
  medicationCollection,
  metRequirementsCollection,
  remsCaseCollection
} from '../../src/fhir/models';
import * as etasu from '../../src/lib/etasu';
import GuidanceResponseModel from '../../src/lib/schemas/resources/GuidanceResponse';
import { initialize } from '../../src/server';
import {
  RemsCaseChangedError,
  RemsCaseSnapshot,
  saveMedicationDispensingDecision
} from '../../src/lib/dispensingAuthorization';
import fixture from '../fixtures/rems-rda.json';
import QuestionnaireModel from '../../src/lib/schemas/resources/Questionnaire';
import LibraryModel from '../../src/lib/schemas/resources/Library';

const patient = fixture.patient as Patient;
const pharmacy = fixture.pharmacy as HealthcareService;
const npi = '1234567893';
const rxNormSystem = 'http://www.nlm.nih.gov/research/umls/rxnorm';
const ndcSystem = 'http://hl7.org/fhir/sid/ndc';
const requestIdentifier = { system: 'urn:local:rda-test', value: 'correlation-id' };

function medicationInput(code: string, system = rxNormSystem): FhirMedication {
  return { resourceType: 'Medication', code: { coding: [{ system, code }] } };
}

function pharmacyInput(resource: HealthcareService | Organization = pharmacy): ParametersParameter {
  return { name: 'pharmacy', resource };
}

function forCase(number: string): ParametersParameter {
  return { name: 'caseNumber', valueString: number };
}

function forPatient(medication: FhirMedication, subject: Patient = patient): ParametersParameter[] {
  return [
    { name: 'patient', resource: subject },
    { name: 'medication', resource: medication }
  ];
}

function guidance(result: Parameters) {
  const resource = result.parameter?.[0]?.resource;
  assert.equal(resource?.resourceType, 'GuidanceResponse');
  return resource as GuidanceResponse;
}

function reasons(result: GuidanceResponse) {
  return (
    result.contained?.find(resource => resource.resourceType === 'OperationOutcome') as
      | OperationOutcome
      | undefined
  )?.issue.map(issue => issue.details?.coding?.[0]?.code);
}

function outputParameter(result: GuidanceResponse, name: string) {
  return (
    result.contained?.find(resource => resource.resourceType === 'Parameters') as
      | Parameters
      | undefined
  )?.parameter?.find(parameter => parameter.name === name);
}

describe('GuidanceResponse REMS operations over HTTP', function () {
  this.timeout(15000);

  let listener: Server;
  let base: string;
  let drug: Medication;
  let fabhalta: Medication;
  const trackedCases: string[] = [];

  before(async () => {
    await FhirUtilities.populateDB();
    fabhalta = await medicationCollection.findOne({ name: 'Fabhalta' }).orFail();
    drug = await medicationCollection.create({
      name: 'Synthetic RDA test medication',
      code: '981234567',
      codeSystem: rxNormSystem,
      ndcCode: '',
      requirements: ['patient', 'prescriber', 'pharmacist'].map(stakeholderType => ({
        name: stakeholderType + ' enrollment',
        stakeholderType,
        requiredToDispense: true
      }))
    });
    listener = initialize(config).app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve, reject) => {
      listener.once('listening', resolve);
      listener.once('error', reject);
    });
    const address = listener.address();
    assert.ok(address && typeof address !== 'string');
    base = 'http://127.0.0.1:' + address.port + '/4_0_0';
  });

  after(async () => {
    if (listener) {
      await new Promise<void>((resolve, reject) =>
        listener.close(error => (error ? reject(error) : resolve()))
      );
    }
    await remsCaseCollection.deleteMany({ case_number: { $in: trackedCases } });
    await medicationCollection.deleteOne({ name: 'Synthetic RDA test medication' });
    await medicationCollection.deleteOne({ name: 'Synthetic no-requirements medication' });
    await metRequirementsCollection.deleteMany({
      stakeholderId: /^HealthcareService\/legacy-rda-/
    });
    await metRequirementsCollection.deleteMany({
      drugName: 'Fabhalta',
      stakeholderId: { $regex: '^(Organization/rda-|urn:rems:case:)' }
    });
  });

  function invoke(path: string, body: Parameters | Bundle) {
    return fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/fhir+json' },
      body: JSON.stringify(body)
    });
  }

  async function operation(name: '$rems-rda' | '$rems-etasu', parameter: ParametersParameter[]) {
    const response = await invoke('/GuidanceResponse/' + name, {
      resourceType: 'Parameters',
      parameter
    });
    assert.equal(response.status, 200, response.statusText);
    return guidance((await response.json()) as Parameters);
  }

  async function createCase(
    medication = drug,
    incomplete: string[] = [],
    subject = patient,
    options: { pharmacyRef?: string; drugNdcCode?: string; status?: string } = {}
  ) {
    const number = randomUUID();
    trackedCases.push(number);
    const pharmacyRef = options.pharmacyRef ?? 'HealthcareService/' + pharmacy.id;
    return remsCaseCollection.create({
      case_number: number,
      remsPatientId: subject.id,
      patientFirstName: subject.name?.[0]?.given?.[0],
      patientLastName: subject.name?.[0]?.family,
      patientDOB: subject.birthDate,
      drugName: medication.name,
      drugCode: medication.code,
      drugNdcCode: options.drugNdcCode ?? medication.ndcCode,
      status: options.status ?? (incomplete.length ? 'Pending' : 'Approved'),
      currentPharmacyId: pharmacyRef,
      currentPrescriberId: 'Practitioner/rda-test',
      metRequirements: medication.requirements
        .filter(requirement => requirement.requiredToDispense)
        .map(requirement => ({
          requirementName: requirement.name,
          stakeholderId:
            requirement.stakeholderType === 'pharmacist'
              ? pharmacyRef
              : requirement.stakeholderType === 'patient'
              ? 'Patient/' + subject.id
              : 'Practitioner/rda-test',
          completed: !incomplete.includes(requirement.stakeholderType)
        }))
    });
  }

  function draftOrder(subject: Patient, ndc: string): MedicationRequest {
    return {
      resourceType: 'MedicationRequest',
      id: 'rda-order',
      status: 'draft',
      intent: 'order',
      subject: { reference: 'Patient/' + subject.id },
      medicationCodeableConcept: { coding: [{ system: ndcSystem, code: ndc }] }
    };
  }

  async function orderSignCards(
    subject: Patient,
    ndc: string,
    selectedPharmacy?: HealthcareService,
    fhirServer?: string
  ) {
    const result = await fetch(new URL('/cds-services/rems-order-sign', base), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hook: 'order-sign',
        hookInstance: randomUUID(),
        fhirServer,
        context: {
          patientId: subject.id,
          userId: 'Practitioner/rda-test',
          draftOrders: {
            resourceType: 'Bundle',
            type: 'collection',
            entry: [{ resource: draftOrder(subject, ndc) }]
          }
        },
        prefetch: { patient: subject, pharmacy: selectedPharmacy }
      })
    });
    assert.equal(result.status, 200, result.statusText);
    const { cards } = (await result.json()) as { cards: Card[] };
    return cards;
  }

  async function signOrder(subject: Patient, selectedPharmacy?: HealthcareService) {
    const cards = await orderSignCards(subject, fabhalta.ndcCode, selectedPharmacy);
    assert.equal(cards[0]?.summary, 'Pharmacy Certification Status');
    return cards[0];
  }

  async function submitEnrollment(
    subject: Patient,
    ndc: string,
    form: string,
    reference?: string,
    pharmacyResource?: Organization | HealthcareService,
    answerNpi?: string,
    stakeholder: 'pharmacy' | 'prescriber' = 'pharmacy',
    additionalParameters: ParametersParameter[] = []
  ) {
    const parameters: ParametersParameter[] = [
      { name: 'prescription', valueReference: { reference: 'MedicationRequest/rda-order' } },
      { name: 'source-patient', valueReference: { reference: 'Patient/' + subject.id } },
      ...additionalParameters
    ];
    if (reference) parameters.push({ name: stakeholder, valueReference: { reference } });
    const parts: Bundle['entry'] = [
      {
        resource: {
          resourceType: 'MessageHeader',
          eventCoding: { code: 'test' },
          source: { endpoint: 'urn:test' },
          focus: [{ reference: 'Parameters/enrollment' }]
        }
      },
      { resource: { resourceType: 'Parameters', id: 'enrollment', parameter: parameters } },
      { resource: subject },
      { resource: { ...draftOrder(subject, ndc), status: 'active' } },
      {
        resource: {
          resourceType: 'QuestionnaireResponse',
          questionnaire: 'http://example.test/Questionnaire/' + form,
          status: 'completed',
          ...(answerNpi && {
            item: [
              {
                linkId: '1',
                item: [
                  {
                    linkId: '1.3',
                    item: [{ linkId: '1.3.7', answer: [{ valueString: answerNpi }] }]
                  }
                ]
              }
            ]
          })
        }
      }
    ];
    if (pharmacyResource) parts.push({ resource: pharmacyResource });
    const submitted = await invoke('/QuestionnaireResponse/$submit', {
      resourceType: 'Bundle',
      type: 'message',
      entry: parts
    });
    assert.equal(submitted.status, 201, await submitted.text());
  }

  async function search(token: string) {
    const result = await fetch(
      base + '/GuidanceResponse?' + new URLSearchParams({ identifier: token })
    );
    assert.equal(result.status, 200);
    return (await result.json()) as Bundle;
  }

  const spravatoNdc = '50458002800';
  const enrollmentForms = [
    'Patient Enrollment Form',
    'Healthcare Setting Enrollment Form',
    'Pharmacy Enrollment Form'
  ];
  const smartLabels = (cards: Card[]) =>
    cards.flatMap(card =>
      (card.links ?? []).filter(link => link.type === 'smart').map(link => link.label)
    );

  it('loads each Spravato questionnaire and resolves its initial expressions in the ELM', async () => {
    await FhirUtilities.loadResources(config.general.resourcePath, 'Spravato');
    const drug = await medicationCollection.findOne({ name: 'Spravato' }).orFail();
    assert.equal(drug.requirements.length, 4);
    for (const requirement of drug.requirements) {
      const questionnaire = await QuestionnaireModel.findOne({ id: requirement.resourceId })
        .lean()
        .orFail();
      const url = questionnaire.extension?.find(ext =>
        ext.url.endsWith('/cqf-library')
      )?.valueCanonical;
      assert.ok(url);
      const library = await LibraryModel.findOne({ url }).lean().orFail();
      const content = library.content?.find(
        attachment => attachment.contentType === 'application/elm+json'
      );
      assert.ok(content?.data);
      const elm = JSON.parse(Buffer.from(content.data, 'base64').toString()).library;
      const names = new Set(
        elm.statements.def.map((definition: { name: string }) => definition.name)
      );
      const checkItems = (items: QuestionnaireItem[] = []) => {
        for (const item of items) {
          const expression = item.extension?.find(ext =>
            ext.url.endsWith('/sdc-questionnaire-initialExpression')
          )?.valueExpression?.expression;
          if (expression) {
            const [libraryId, define] = expression.split('.');
            assert.equal(libraryId, JSON.stringify(elm.identifier.id));
            assert.ok(names.has(define), expression);
          }
          checkItems(item.item);
        }
      };
      checkItems(questionnaire.item);
    }
  });

  it('authorizes Spravato after three enrollments and exposes monitoring only after approval', async () => {
    const subject = {
      ...patient,
      id: 'spravato-pilot',
      name: [{ given: ['Spravato'], family: randomUUID() }]
    };
    const pharmacyRef = 'HealthcareService/' + pharmacy.id;
    const prescriberRef = 'Practitioner/rda-test';
    const cvs: Organization = {
      resourceType: 'Organization',
      id: 'spravato-cvs',
      identifier: [{ system: 'http://hl7.org/fhir/sid/us-npi', value: '1837247346' }]
    };
    const lookup = [
      ...forPatient(medicationInput(spravatoNdc, ndcSystem), subject),
      pharmacyInput(cvs)
    ];
    const cards = () =>
      orderSignCards(subject, spravatoNdc, pharmacy, 'http://ehr.example.test/fhir');
    try {
      assert.deepEqual(smartLabels(await cards()).sort(), [...enrollmentForms].sort());
      assert.equal(
        await remsCaseCollection.countDocuments({
          drugName: 'Spravato',
          patientLastName: subject.name[0].family
        }),
        0
      );
      const before = await operation('$rems-rda', lookup);
      assert.equal(before.status, 'data-required');
      assert.deepEqual(reasons(before), ['patient-not-enrolled']);
      await submitEnrollment(
        subject,
        spravatoNdc,
        'SpravatoPatientEnrollmentForm',
        pharmacyRef,
        pharmacy,
        undefined,
        'pharmacy',
        [{ name: 'prescriber', valueReference: { reference: prescriberRef } }]
      );
      const pending = await remsCaseCollection
        .findOne({ drugName: 'Spravato', patientLastName: subject.name[0].family })
        .orFail();
      trackedCases.push(pending.case_number);
      assert.equal(pending.status, 'Pending');
      assert.deepEqual(reasons(await operation('$rems-rda', lookup))?.sort(), [
        'pharmacy-not-certified',
        'prescriber-not-certified'
      ]);
      assert.ok(!smartLabels(await cards()).includes('Patient Monitoring Form'));
      await submitEnrollment(
        subject,
        spravatoNdc,
        'SpravatoHealthcareSettingEnrollmentForm',
        prescriberRef,
        undefined,
        undefined,
        'prescriber'
      );
      assert.deepEqual(reasons(await operation('$rems-rda', lookup)), ['pharmacy-not-certified']);
      await submitEnrollment(
        subject,
        spravatoNdc,
        'SpravatoPharmacyEnrollmentForm',
        pharmacyRef,
        pharmacy,
        '1837247346'
      );
      const record = await metRequirementsCollection
        .findOne({
          drugName: 'Spravato',
          requirementName: 'Pharmacy Enrollment',
          stakeholderId: pharmacyRef
        })
        .orFail();
      assert.equal(record.pharmacyNpi, '1837247346');
      assert.equal((await remsCaseCollection.findById(pending._id).orFail()).status, 'Approved');
      assert.deepEqual(smartLabels(await cards()), ['Patient Monitoring Form']);
      const approved = await operation('$rems-rda', lookup);
      assert.equal(approved.status, 'success');
      assert.ok(approved.identifier?.[0]?.value);
      const period = outputParameter(approved, 'authorizationPeriod')?.valuePeriod;
      assert.ok(period?.start && period.end);
      assert.equal(Date.parse(period.end) - Date.parse(period.start), 7 * 86_400_000);
      assert.equal(
        (
          await operation('$rems-rda', [
            ...forPatient(medicationInput('50458-028-00', ndcSystem), subject),
            pharmacyInput(cvs)
          ])
        ).status,
        'success'
      );

      const response = await fetch(new URL('/ncpdp/script', base), {
        method: 'POST',
        headers: { 'Content-Type': 'application/xml' },
        body: `<Message><Header/><Body><REMSInitiationRequest>
          <Patient><HumanPatient><Names><Name><FirstName>Spravato</FirstName><LastName>${subject.name[0].family}</LastName></Name></Names>
          <DateOfBirth><Date>${subject.birthDate}</Date></DateOfBirth></HumanPatient></Patient>
          <MedicationPrescribed><DrugCoded><NDC>${spravatoNdc}</NDC></DrugCoded></MedicationPrescribed>
        </REMSInitiationRequest></Body></Message>`
      });
      assert.equal(response.status, 200);
      assert.match(await response.text(), /<REMSPatientID>.+<\/REMSPatientID>/);
    } finally {
      await metRequirementsCollection.deleteMany({ drugName: 'Spravato' });
    }
  });

  it('seeds and removes test pharmacy enrollment while preserving a submitted form', async () => {
    const sandbox = sinon.createSandbox();
    const testPharmacy = {
      ...pharmacy,
      id: 'pharm0111',
      identifier: [{ system: 'http://hl7.org/fhir/sid/us-npi', value: '1837247346' }]
    };
    const filter = {
      stakeholderId: 'HealthcareService/pharm0111',
      requirementName: 'Pharmacy Enrollment',
      drugName: { $in: ['Fabhalta', 'Spravato'] }
    };
    const subject = {
      ...patient,
      id: 'spravato-mock',
      name: [{ given: ['Mock'], family: randomUUID() }]
    };
    const cards = (ndc: string) => orderSignCards(subject, ndc, testPharmacy);
    try {
      sandbox.stub(config.database, 'mockPharmacyEnrollment').get(() => true);
      await FhirUtilities.populateDB();
      assert.equal(await metRequirementsCollection.countDocuments(filter), 2);
      for (const ndc of [spravatoNdc, fabhalta.ndcCode]) {
        assert.ok(!smartLabels(await cards(ndc)).includes('Pharmacy Enrollment Form'));
      }
      const mockCase = await remsCaseCollection
        .findOne({ drugName: 'Fabhalta', patientLastName: subject.name[0].family })
        .orFail();
      trackedCases.push(mockCase.case_number);
      const etasuResult = await operation('$rems-etasu', [
        forCase(mockCase.case_number),
        pharmacyInput(testPharmacy)
      ]);
      assert.ok(!reasons(etasuResult)?.includes('pharmacy-not-certified'));
      await submitEnrollment(
        subject,
        spravatoNdc,
        'SpravatoPharmacyEnrollmentForm',
        filter.stakeholderId,
        testPharmacy,
        '1837247346'
      );
      await FhirUtilities.populateDB();
      const completed = await metRequirementsCollection
        .findOne({ ...filter, drugName: 'Spravato' })
        .orFail();
      assert.ok(completed.completedQuestionnaire);
      assert.equal(completed.pharmacyNpi, '1837247346');
      sandbox.restore();
      sandbox.stub(config.database, 'mockPharmacyEnrollment').get(() => false);
      await FhirUtilities.populateDB();
      assert.equal(await metRequirementsCollection.countDocuments(filter), 1);
      assert.ok(await metRequirementsCollection.exists({ _id: completed._id }));
      assert.ok(smartLabels(await cards(fabhalta.ndcCode)).includes('Pharmacy Enrollment Form'));
      await metRequirementsCollection.deleteOne({ _id: completed._id });
      assert.ok(smartLabels(await cards(spravatoNdc)).includes('Pharmacy Enrollment Form'));
    } finally {
      sandbox.restore();
      await metRequirementsCollection.deleteMany(filter);
    }
  });

  it('issues and persists an authorization with the default seven-day period', async () => {
    const remsCase = await createCase();
    const configuredDays = process.env.RDA_VALIDITY_DAYS;
    delete process.env.RDA_VALIDITY_DAYS;
    try {
      const result = await operation('$rems-rda', [forCase(remsCase.case_number), pharmacyInput()]);
      assert.equal(result.status, 'success');
      assert.equal(result.identifier?.[0].type?.coding?.[0].code, 'rda');
      assert.equal(outputParameter(result, 'case_number')?.valueString, remsCase.case_number);
      const period = outputParameter(result, 'authorizationPeriod')?.valuePeriod;
      assert.ok(period?.start && period.end);
      assert.equal(Date.parse(period.end) - Date.parse(period.start), 7 * 86400000);
      assert.equal(
        (await remsCaseCollection.findById(remsCase._id).select('+dispenseAuthorizations'))
          ?.dispenseAuthorizations?.length,
        1
      );
      assert.ok(await GuidanceResponseModel.exists({ id: result.id }));
      assert.equal((await fetch(base + '/GuidanceResponse/' + result.id)).status, 200);
    } finally {
      if (configuredDays !== undefined) process.env.RDA_VALIDITY_DAYS = configuredDays;
    }
  });

  it('persists a prescriber denial without issuing an RDA', async () => {
    const remsCase = await createCase(drug, ['prescriber']);
    const result = await operation('$rems-rda', [forCase(remsCase.case_number), pharmacyInput()]);
    assert.equal(result.status, 'data-required');
    assert.deepEqual(reasons(result), ['prescriber-not-certified']);
    assert.equal(result.identifier, undefined);
    assert.ok(await GuidanceResponseModel.exists({ id: result.id }));
    assert.equal(
      (await remsCaseCollection.findById(remsCase._id).select('+dispenseAuthorizations'))
        ?.dispenseAuthorizations?.length ?? 0,
      0
    );
  });

  it('orders denial reasons by stakeholder and summarizes the additional reasons', async () => {
    const remsCase = await createCase(drug, ['patient', 'prescriber', 'pharmacist']);
    const result = await operation('$rems-rda', [forCase(remsCase.case_number), pharmacyInput()]);
    assert.deepEqual(reasons(result), [
      'patient-not-enrolled',
      'prescriber-not-certified',
      'pharmacy-not-certified'
    ]);
    assert.match(result.note?.[0]?.text ?? '', /\(\+2 more\)$/);
  });

  it('denies a missing pharmacy completion', async () => {
    const remsCase = await createCase();
    await remsCaseCollection.updateOne(
      { _id: remsCase._id },
      {
        $pull: { metRequirements: { requirementName: 'pharmacist enrollment' } }
      }
    );
    assert.deepEqual(
      reasons(await operation('$rems-rda', [forCase(remsCase.case_number), pharmacyInput()])),
      ['pharmacy-not-certified']
    );
  });

  it('returns case-invalid for an unknown case number', async () => {
    const result = await operation('$rems-rda', [forCase(randomUUID()), pharmacyInput()]);
    assert.equal(result.status, 'data-required');
    assert.deepEqual(reasons(result), ['case-invalid']);
  });

  it('requires patient enrollment only where the configured program requires it', async () => {
    const subject = { ...patient, name: [{ given: ['No'], family: 'Case' }] };
    const noCase = await operation('$rems-rda', [
      ...forPatient(medicationInput(drug.code), subject),
      pharmacyInput()
    ]);
    const noFabhalta = await operation('$rems-rda', [
      ...forPatient(medicationInput(fabhalta.ndcCode, ndcSystem), subject),
      pharmacyInput()
    ]);
    assert.deepEqual(reasons(noCase), ['patient-not-enrolled']);
    assert.deepEqual(reasons(noFabhalta), ['case-invalid']);
    assert.match(
      (
        noFabhalta.contained?.find(
          resource => resource.resourceType === 'OperationOutcome'
        ) as OperationOutcome
      ).issue[0].diagnostics ?? '',
      /No REMS case found for this patient and medication/
    );
  });

  it('returns failure with program-error for a valid unconfigured medication', async () => {
    const result = await operation('$rems-rda', [
      ...forPatient(medicationInput('981234999')),
      pharmacyInput()
    ]);
    assert.equal(result.status, 'failure');
    assert.deepEqual(reasons(result), ['program-error']);
  });

  it('returns HTTP 400 with an OperationOutcome for missing pharmacy', async () => {
    const result = await invoke('/GuidanceResponse/$rems-rda', {
      resourceType: 'Parameters',
      parameter: [forCase(randomUUID())]
    });
    assert.equal(result.status, 400);
    const outcome = (await result.json()) as OperationOutcome;
    assert.equal(outcome.resourceType, 'OperationOutcome');
    assert.equal(outcome.issue[0].code, 'required');
  });

  it('generates a distinct RDA for each approval and supports identifier search', async () => {
    const remsCase = await createCase();
    const inputs = [forCase(remsCase.case_number), pharmacyInput()];
    const first = await operation('$rems-rda', inputs);
    const second = await operation('$rems-rda', inputs);
    const id = first.identifier?.[0];
    assert.ok(id?.value && id.system);
    assert.notEqual(id.value, second.identifier?.[0].value);
    for (const token of [id.value, id.system + '|' + id.value]) {
      const found = await search(token);
      assert.equal(found.type, 'searchset');
      assert.equal(found.total, 1);
      assert.equal(found.entry?.[0]?.resource?.id, first.id);
    }
  });

  it('adds ETASU denial reasons and metadata without creating a dispensing authorization', async () => {
    const remsCase = await createCase(drug, ['prescriber']);
    const count = await GuidanceResponseModel.countDocuments();
    const response = await invoke('/GuidanceResponse/$rems-etasu', {
      resourceType: 'Parameters',
      parameter: [
        forCase(remsCase.case_number),
        { name: 'requestIdentifier', valueIdentifier: requestIdentifier }
      ]
    });
    assert.equal(response.status, 200);
    const parameters = (await response.json()) as Parameters;
    const result = guidance(parameters);
    assert.equal(result.status, 'data-required');
    assert.deepEqual(reasons(result), ['prescriber-not-certified']);
    assert.equal(result.identifier, undefined);
    assert.deepEqual(result.requestIdentifier, requestIdentifier);
    assert.equal(
      parameters.parameter?.find(param => param.name === 'rems_patient_id')?.valueString,
      patient.id
    );
    assert.equal(outputParameter(result, 'case_number')?.valueString, remsCase.case_number);
    assert.ok(result.occurrenceDateTime);
    const fields = (
      result.contained?.find(resource => resource.resourceType === 'Parameters') as Parameters
    ).parameter;
    assert.equal(
      fields?.filter(field => field.resource?.resourceType === 'GuidanceResponse').length,
      3
    );
    assert.equal(await GuidanceResponseModel.countDocuments(), count);
  });

  it('keeps HTTP 200 for malformed ETASU operation parameters', async () => {
    const result = await operation('$rems-etasu', []);
    assert.equal(result.status, 'failure');
  });

  it('reports a missing case with failure and a coded denial in ETASU', async () => {
    const subject = { ...patient, name: [{ given: ['Missing'], family: randomUUID() }] };
    const lookup = forPatient(medicationInput(fabhalta.ndcCode, ndcSystem), subject);
    const etasu = await operation('$rems-etasu', lookup);
    assert.equal(etasu.status, 'failure');
    assert.deepEqual(reasons(etasu), ['case-invalid']);
    assert.ok(etasu.note?.[0]?.text);
    assert.equal(
      outputParameter(etasu, 'case_number')?._valueString?.extension?.[0]?.valueCode,
      'not-applicable'
    );
    const rda = await operation('$rems-rda', [...lookup, pharmacyInput()]);
    assert.equal(rda.status, 'data-required');
    assert.deepEqual(reasons(rda), reasons(etasu));
  });

  it('reports dispensing denials for an Approved ETASU case without writing', async () => {
    const remsCase = await createCase(drug, ['pharmacist'], patient, { status: 'Approved' });
    const inputs = [forCase(remsCase.case_number), pharmacyInput()];
    const count = await GuidanceResponseModel.countDocuments();
    const before = await remsCaseCollection
      .findById(remsCase._id)
      .select('+dispenseAuthorizations')
      .lean();
    const etasu = await operation('$rems-etasu', inputs);
    assert.equal(etasu.status, 'success');
    assert.equal(etasu.identifier, undefined);
    assert.deepEqual(reasons(etasu), ['pharmacy-not-certified']);
    assert.equal(await GuidanceResponseModel.countDocuments(), count);
    assert.deepEqual(
      await remsCaseCollection.findById(remsCase._id).select('+dispenseAuthorizations').lean(),
      before
    );
    const rda = await operation('$rems-rda', inputs);
    assert.equal(rda.status, 'data-required');
    assert.equal(rda.identifier, undefined);
    assert.deepEqual(reasons(rda), reasons(etasu));
  });

  it('keeps case-less ETASU read-only and stores the medication and a minimal Patient on the RDA', async () => {
    const empty = await medicationCollection.create({
      name: 'Synthetic no-requirements medication',
      codeSystem: rxNormSystem,
      code: '981234568',
      ndcCode: '',
      requirements: []
    });
    const subject: Patient = {
      resourceType: 'Patient',
      name: [{ given: ['Synthetic', 'Middle'], family: 'Audit', prefix: ['Dr'] }],
      birthDate: patient.birthDate,
      telecom: [{ value: 'unused' }]
    };
    const inputs = forPatient(medicationInput(empty.code), subject);
    const result = await operation('$rems-etasu', inputs);
    assert.equal(result.status, 'success');
    assert.equal(result.identifier, undefined);
    const approved = await operation('$rems-rda', [...inputs, pharmacyInput()]);
    assert.equal(approved.status, 'success');
    const identifier = approved.identifier?.[0]?.value;
    assert.ok(identifier);
    const found = (await search(identifier)).entry?.[0]?.resource as GuidanceResponse;
    assert.equal(found.id, approved.id);
    assert.deepEqual(outputParameter(found, 'medication')?.valueCodeableConcept?.coding, [
      { system: rxNormSystem, code: empty.code }
    ]);
    const demographics = found.contained?.find(resource => resource.resourceType === 'Patient');
    assert.ok(demographics?.id);
    assert.equal(found.subject?.reference, '#' + demographics.id);
    assert.deepEqual(demographics, {
      resourceType: 'Patient',
      id: demographics.id,
      name: [{ given: ['Synthetic'], family: 'Audit' }],
      birthDate: subject.birthDate
    });
  });

  it('accepts the UCSF five-code list and an NDC-only Fabhalta request', async () => {
    const subject = { ...patient, name: [{ given: ['Mixed'], family: 'Coding' }] };
    const remsCase = await createCase(fabhalta, [], subject);
    const codings: Coding[] = ['2671061', '2671062', '2671074', '2671075', '2671080'].map(code => ({
      system: rxNormSystem,
      code
    }));
    for (const resource of [
      { resourceType: 'Medication', code: { coding: codings } } as FhirMedication,
      medicationInput('0078-1189-20', ndcSystem)
    ]) {
      const parameters = [
        ...forPatient(resource, subject),
        pharmacyInput(),
        { name: 'requestIdentifier', valueIdentifier: requestIdentifier }
      ];
      const result = await operation('$rems-rda', parameters);
      assert.equal(result.status, 'success');
      assert.equal(outputParameter(result, 'case_number')?.valueString, remsCase.case_number);
      assert.deepEqual(result.requestIdentifier, requestIdentifier);
    }
  });

  it('separates brand and generic products that share an RxNorm code', async () => {
    const brand = await medicationCollection.findOne({ ndcCode: '65597-407-20' }).orFail();
    const generic = await medicationCollection.findOne({ ndcCode: '99999-407-20' }).orFail();
    assert.equal(brand.code, generic.code);
    const brandCase = await createCase(brand);
    const genericCase = await createCase(generic, ['prescriber']);
    for (const remsCase of [brandCase, genericCase]) {
      const inputs = [
        ...forPatient(medicationInput(remsCase.drugNdcCode ?? '', ndcSystem)),
        pharmacyInput()
      ];
      const result = await operation('$rems-rda', inputs);
      assert.equal(outputParameter(result, 'case_number')?.valueString, remsCase.case_number);
      assert.equal(result.status, remsCase === brandCase ? 'success' : 'data-required');
      const byNumber = await operation('$rems-rda', [
        forCase(remsCase.case_number),
        pharmacyInput()
      ]);
      assert.deepEqual(outputParameter(byNumber, 'medication')?.valueCodeableConcept?.coding, [
        { system: ndcSystem, code: remsCase.drugNdcCode }
      ]);
    }
  });

  it('rejects duplicate case matches for RDA and preserves the first-match ETASU behavior', async () => {
    await createCase(fabhalta);
    await createCase(fabhalta);
    const parameter = [...forPatient(medicationInput('0078-1189-20', ndcSystem)), pharmacyInput()];
    const response = await invoke('/GuidanceResponse/$rems-rda', {
      resourceType: 'Parameters',
      parameter
    });
    assert.equal(response.status, 400);
    assert.equal((await operation('$rems-etasu', parameter)).status, 'success');
  });

  for (const kind of ['form answer', 'resource identifier', 'NPI without reference']) {
    it(
      'records the pharmacy NPI from ' + kind + ' and matches only the enrolled pharmacy',
      async () => {
        const withoutReference = kind === 'NPI without reference';
        const enrolledNpi = withoutReference ? '1111111112' : npi;
        const subject = { ...patient, name: [{ given: ['Pharmacy'], family: randomUUID() }] };
        const enrolled: Organization = {
          resourceType: 'Organization',
          id: 'rda-' + randomUUID(),
          identifier: pharmacy.identifier
        };
        const reference = 'Organization/' + enrolled.id;
        let remsCase;
        if (withoutReference) {
          assert.equal((await signOrder(subject)).indicator, 'warning');
          remsCase = await remsCaseCollection
            .findOne({ patientLastName: subject.name?.[0]?.family, drugNdcCode: fabhalta.ndcCode })
            .orFail();
          trackedCases.push(remsCase.case_number);
          await submitEnrollment(
            subject,
            fabhalta.ndcCode,
            'FabhaltaPrescriberEnrollmentForm',
            'Practitioner/rda-test',
            undefined,
            undefined,
            'prescriber'
          );
        } else {
          remsCase = await createCase(fabhalta, ['pharmacist'], subject, {
            pharmacyRef: reference
          });
        }
        await submitEnrollment(
          subject,
          fabhalta.ndcCode,
          'FabhaltaPharmacyEnrollmentForm',
          withoutReference ? undefined : reference,
          kind === 'resource identifier' ? enrolled : undefined,
          kind === 'resource identifier' ? undefined : enrolledNpi
        );
        const completedCase = await remsCaseCollection.findById(remsCase._id).orFail();
        const completion = completedCase.metRequirements.find(
          entry => entry.requirementName === 'Pharmacy Enrollment'
        );
        assert.equal(completion?.pharmacyNpi, enrolledNpi);
        const recorded = await metRequirementsCollection
          .findById(completion?.metRequirementId)
          .orFail();
        assert.equal(recorded.pharmacyNpi, enrolledNpi);
        assert.ok(recorded.stakeholderId);
        if (kind !== 'NPI without reference') {
          assert.equal(
            (
              await operation('$rems-rda', [
                forCase(remsCase.case_number),
                pharmacyInput({ resourceType: 'Organization', id: enrolled.id })
              ])
            ).status,
            'success'
          );
        }
        const differentReference = {
          ...pharmacy,
          id: 'translated-rda-pharmacy',
          identifier: [{ ...pharmacy.identifier?.[0], value: enrolledNpi }]
        };
        if (withoutReference) {
          const card = await signOrder(subject, differentReference);
          assert.equal(card.indicator, 'info');
          assert.ok(!card.links?.some(link => link.type === 'smart'));
          const unrelated = {
            ...subject,
            id: randomUUID(),
            name: [{ given: ['Other'], family: randomUUID() }]
          };
          const unrelatedCase = await createCase(fabhalta, ['pharmacist'], unrelated);
          assert.equal((await signOrder(unrelated, differentReference)).indicator, 'warning');
          const unrelatedRda = await operation('$rems-rda', [
            forCase(unrelatedCase.case_number),
            pharmacyInput(differentReference)
          ]);
          assert.deepEqual(reasons(unrelatedRda), ['pharmacy-not-certified']);
        }
        const optionalIdentity = pharmacyInput({
          ...differentReference,
          identifier: [
            { system: '', value: 'invalid-system' },
            ...(differentReference.identifier ?? [])
          ]
        });
        const etasu = await operation('$rems-etasu', [
          forCase(remsCase.case_number),
          optionalIdentity
        ]);
        assert.equal(etasu.status, 'success');
        assert.equal(reasons(etasu), undefined);
        const malformedRda = await invoke('/GuidanceResponse/$rems-rda', {
          resourceType: 'Parameters',
          parameter: [forCase(remsCase.case_number), optionalIdentity]
        });
        assert.equal(malformedRda.status, 400);
        assert.equal(
          (
            await operation('$rems-rda', [
              forCase(remsCase.case_number),
              pharmacyInput(differentReference)
            ])
          ).status,
          'success'
        );

        const beforeDenial = await remsCaseCollection
          .findById(remsCase._id)
          .select('+dispenseAuthorizations')
          .lean()
          .orFail();
        const otherPharmacy = {
          ...differentReference,
          id: 'other-rda-pharmacy',
          identifier: [{ ...pharmacy.identifier?.[0], value: '1098765432' }]
        };
        const denied = await operation('$rems-rda', [
          forCase(remsCase.case_number),
          pharmacyInput(otherPharmacy)
        ]);
        assert.deepEqual(reasons(denied), ['pharmacy-not-certified']);
        assert.equal(denied.identifier, undefined);
        assert.deepEqual(
          await remsCaseCollection.findById(remsCase._id).select('+dispenseAuthorizations').lean(),
          beforeDenial
        );
        const wrongPharmacyEtasu = await operation('$rems-etasu', [
          forCase(remsCase.case_number),
          pharmacyInput(otherPharmacy)
        ]);
        assert.deepEqual(reasons(wrongPharmacyEtasu), reasons(denied));
        if (withoutReference)
          assert.equal((await signOrder(subject, otherPharmacy)).indicator, 'warning');
      }
    );
  }

  it('still returns patient and prescriber cards when pharmacy attachment throws', async () => {
    const turalio = await medicationCollection.findOne({ name: 'Turalio' }).orFail();
    const subject = { ...patient, name: [{ given: ['PharmacyError'], family: randomUUID() }] };
    await createCase(turalio, ['patient', 'prescriber', 'pharmacist'], subject);
    const sandbox = sinon.createSandbox();
    try {
      const enrollment = new metRequirementsCollection({
        drugName: turalio.name,
        requirementName: 'Pharmacist Enrollment',
        stakeholderId: 'HealthcareService/other-reference',
        pharmacyNpi: npi,
        completed: true
      });
      sandbox.stub(etasu, 'readCompletedPharmacyEnrollments').resolves([enrollment]);
      const attach = sandbox.stub(etasu, 'attachPharmacyEnrollments').callsFake(async remsCase => {
        for (const requirement of remsCase.metRequirements) requirement.completed = true;
        throw new Error('Pharmacy attachment failed');
      });

      const cards = await orderSignCards(subject, turalio.ndcCode, pharmacy);
      sinon.assert.calledOnce(attach);
      assert.equal(cards[0]?.summary, 'Pharmacy Certification Status');
      assert.equal(cards[0]?.indicator, 'warning');
      assert.ok(cards.some(card => card.summary === 'Turalio REMS Patient Requirements'));
      assert.ok(cards.some(card => card.summary === 'Turalio REMS Prescriber Requirements'));
    } finally {
      sandbox.restore();
    }
  });

  it('updates legacy Turalio enrollment by requirement name and authorizes only the completing pharmacy', async () => {
    const turalio = await medicationCollection.findOne({ name: 'Turalio' }).orFail();
    const requirement = turalio.requirements.find(
      item => item.resourceId === 'TuralioPharmacistEnrollment'
    );
    assert.ok(requirement?.requiredToDispense);
    const subject = { ...patient, name: [{ given: ['Legacy'], family: randomUUID() }] };
    const previous = { ...pharmacy, id: 'legacy-previous', identifier: undefined };
    const completing = { ...pharmacy, id: 'legacy-rda-' + randomUUID() };
    const reference = 'HealthcareService/' + completing.id;
    const remsCase = await createCase(turalio, ['pharmacist'], subject, {
      pharmacyRef: 'HealthcareService/' + previous.id
    });
    const enrollment = await metRequirementsCollection.create({
      drugName: turalio.name,
      requirementName: requirement.name,
      stakeholderId: reference,
      completed: false,
      case_numbers: [remsCase.case_number]
    });
    await submitEnrollment(subject, turalio.ndcCode, requirement.resourceId, reference, completing);
    const stored = await remsCaseCollection.findById(remsCase._id).orFail();
    const completed = stored.metRequirements.find(
      item => item.requirementName === requirement.name
    );
    assert.equal(completed?.completed, true);
    assert.equal(completed?.stakeholderId, reference);
    assert.equal(completed?.pharmacyNpi, npi);
    assert.equal(String(completed?.metRequirementId), enrollment.id);
    assert.equal(
      (await metRequirementsCollection.findById(enrollment._id).orFail()).pharmacyNpi,
      npi
    );
    const denied = await operation('$rems-rda', [
      forCase(remsCase.case_number),
      pharmacyInput(previous)
    ]);
    assert.deepEqual(reasons(denied), ['pharmacy-not-certified']);
    assert.equal(denied.identifier, undefined);
    const allowed = await operation('$rems-rda', [
      forCase(remsCase.case_number),
      pharmacyInput(completing)
    ]);
    assert.equal(allowed.status, 'success');
  });

  it('leaves no searchable authorization when the case write fails', async () => {
    const remsCase = await createCase();
    const snapshot = await remsCaseCollection
      .findById(remsCase._id)
      .lean<RemsCaseSnapshot>()
      .orFail();
    await remsCaseCollection.deleteOne({ _id: remsCase._id });
    const id = randomUUID();
    const rda = 'RDA-' + id;
    await assert.rejects(
      saveMedicationDispensingDecision(
        {
          resourceType: 'GuidanceResponse',
          status: 'success',
          moduleUri: 'http://example.test/module',
          id,
          identifier: [{ system: 'urn:test', value: rda }]
        },
        snapshot,
        {
          rda,
          pharmacyId: 'HealthcareService/' + pharmacy.id,
          pharmacyIdentifiers: [],
          effectiveDate: '2026-12-02',
          expirationDate: '2026-12-09',
          guidanceResponseId: id,
          issuedAt: new Date()
        }
      ),
      RemsCaseChangedError
    );
    assert.equal((await search('urn:test|' + rda)).total, 0);
  });
});
