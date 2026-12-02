import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import type {
  Bundle,
  Coding,
  GuidanceResponse,
  HealthcareService,
  Medication as FhirMedication,
  OperationOutcome,
  Organization,
  Parameters,
  ParametersParameter,
  Patient
} from 'fhir/r4';
import config from '../../src/config';
import { FhirUtilities } from '../../src/fhir/utilities';
import {
  Medication,
  medicationCollection,
  metRequirementsCollection,
  remsCaseCollection
} from '../../src/fhir/models';
import GuidanceResponseModel from '../../src/lib/schemas/resources/GuidanceResponse';
import { initialize } from '../../src/server';
import {
  RemsCaseChangedError,
  RemsCaseSnapshot,
  saveMedicationDispensingDecision
} from '../../src/lib/dispensingAuthorization';
import fixture from '../fixtures/rems-rda.json';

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

  async function search(token: string) {
    const result = await fetch(
      base + '/GuidanceResponse?' + new URLSearchParams({ identifier: token })
    );
    assert.equal(result.status, 200);
    return (await result.json()) as Bundle;
  }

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

  it('preserves read-only approval for a configured medication with no requirements', async () => {
    const empty = await medicationCollection.create({
      name: 'Synthetic no-requirements medication',
      codeSystem: rxNormSystem,
      code: '981234568',
      ndcCode: '',
      requirements: []
    });
    const inputs = forPatient(medicationInput(empty.code));
    const result = await operation('$rems-etasu', inputs);
    assert.equal(result.status, 'success');
    assert.equal(result.identifier, undefined);
    assert.equal((await operation('$rems-rda', [...inputs, pharmacyInput()])).status, 'success');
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
        const subject = { ...patient, name: [{ given: ['Pharmacy'], family: randomUUID() }] };
        const enrolled: Organization = {
          resourceType: 'Organization',
          id: 'rda-' + randomUUID(),
          identifier: pharmacy.identifier
        };
        const reference = 'Organization/' + enrolled.id;
        const remsCase = await createCase(fabhalta, ['pharmacist'], subject, {
          pharmacyRef: kind === 'NPI without reference' ? '' : reference
        });
        const parameters: ParametersParameter[] = [
          { name: 'prescription', valueReference: { reference: 'MedicationRequest/rda-order' } },
          { name: 'source-patient', valueReference: { reference: 'Patient/' + subject.id } }
        ];
        if (kind !== 'NPI without reference') {
          parameters.push({ name: 'pharmacy', valueReference: { reference } });
        }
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
          {
            resource: {
              resourceType: 'MedicationRequest',
              id: 'rda-order',
              status: 'active',
              intent: 'order',
              subject: { reference: 'Patient/' + subject.id },
              medicationCodeableConcept: { coding: [{ system: ndcSystem, code: '0078-1189-20' }] }
            }
          },
          {
            resource: {
              resourceType: 'QuestionnaireResponse',
              questionnaire: 'http://example.test/Questionnaire/FabhaltaPharmacyEnrollmentForm',
              status: 'completed',
              ...(kind !== 'resource identifier' && {
                item: [{ linkId: '1', item: [{ linkId: '1.3.7', answer: [{ valueString: npi }] }] }]
              })
            }
          }
        ];
        if (kind === 'resource identifier') parts.push({ resource: enrolled });
        const submitted = await invoke('/QuestionnaireResponse/$submit', {
          resourceType: 'Bundle',
          type: 'message',
          entry: parts
        });
        assert.equal(submitted.status, 201, await submitted.text());
        const completedCase = await remsCaseCollection.findById(remsCase._id).orFail();
        const completion = completedCase.metRequirements.find(
          entry => entry.requirementName === 'Pharmacy Enrollment'
        );
        assert.equal(completion?.pharmacyNpi, npi);
        const recorded = await metRequirementsCollection
          .findById(completion?.metRequirementId)
          .orFail();
        assert.equal(recorded.pharmacyNpi, npi);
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
        const differentReference = { ...pharmacy, id: 'translated-rda-pharmacy' };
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
        const denied = await operation('$rems-rda', [
          forCase(remsCase.case_number),
          pharmacyInput({
            ...differentReference,
            id: 'other-rda-pharmacy',
            identifier: [{ ...pharmacy.identifier?.[0], value: '1098765432' }]
          })
        ]);
        assert.deepEqual(reasons(denied), ['pharmacy-not-certified']);
        assert.equal(denied.identifier, undefined);
        assert.deepEqual(
          await remsCaseCollection.findById(remsCase._id).select('+dispenseAuthorizations').lean(),
          beforeDenial
        );
      }
    );
  }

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
