import { expect } from 'chai';
import type { Library } from 'fhir/r4';
import nock from 'nock';
import VsacCache from '../src/lib/vsac_cache';
import ValueSetModel from '../src/lib/schemas/resources/ValueSet';
import libraryJson from './fixtures/library.json';
import questionnaire from './fixtures/questionnaire.json';

const testApiKey = 'test-key';
const library: Library = JSON.parse(JSON.stringify(libraryJson));

function createValueSet(id: string) {
  return { resourceType: 'ValueSet', id };
}

describe('VsacCache', () => {
  const client = new VsacCache('./tmp', testApiKey);

  beforeEach(async () => {
    await ValueSetModel.deleteMany({});
    client.onlyVsac = false;
  });

  it('should be able to collect valueset references from Library Resources', async () => {
    const valueSets = client.collectLibraryValueSets(library);
    expect(valueSets).to.deep.equal(
      new Set([
        'http://cts.nlm.nih.gov/fhir/ValueSet/2.16.840.1.113762.1.4.1219.85',
        'http://cts.nlm.nih.gov/fhir/ValueSet/2.16.840.1.113762.1.4.1219.35'
      ])
    );
  });

  it('should be able to collect valueset references from Questionnaire Resources', async () => {
    const valueSets = client.collectQuestionnaireValueSets(questionnaire);
    expect(valueSets).to.deep.equal(
      new Set(['http://terminology.hl7.org/ValueSet/yes-no-unknown-not-asked'])
    );
  });

  it('should collect each Library ValueSet once and skip missing filters', () => {
    const canonical = 'http://example.org/ValueSet/review|1.0';
    const resource: Library = {
      ...library,
      dataRequirement: [
        { type: 'Patient' },
        { type: 'Observation', codeFilter: [{ path: 'code' }, { valueSet: canonical }] },
        { type: 'Condition', codeFilter: [{ valueSet: canonical }] }
      ]
    };

    expect(client.collectLibraryValueSets(resource)).to.deep.equal(new Set([canonical]));
    expect(client.collectLibraryValueSets({ ...resource, dataRequirement: undefined })).to.be.empty;
  });

  it('should fetch HTTP VSAC references over HTTPS and cache the ValueSets', async () => {
    const vsacMock = nock('https://cts.nlm.nih.gov');
    const valueSetUrls = client.collectLibraryValueSets(library);
    for (const url of valueSetUrls) {
      const id = client.getValueSetId(url);
      vsacMock
        .get(`/fhir/ValueSet/${id}/$expand`)
        .basicAuth({ user: 'apikey', pass: testApiKey })
        .reply(200, createValueSet(id));
    }

    await client.cacheLibrary(library);

    vsacMock.done();
    for (const url of valueSetUrls) {
      expect(await client.isCached(url)).to.have.property('id', client.getValueSetId(url));
    }
  });

  it('should cache non-VSAC questionnaire ValueSets without sending credentials', async () => {
    const id = 'yes-no-unknown-not-asked';
    const terminologyMock = nock('http://terminology.hl7.org', { badheaders: ['authorization'] })
      .get(`/ValueSet/${id}`)
      .reply(200, createValueSet(id));

    await client.cacheQuestionnaireItems(questionnaire);

    terminologyMock.done();
    expect(await client.isCached(id)).to.have.property('id', id);
  });

  it.skip('should be not load ValueSets already cached unless forced', async () => {
    const mockRequest = nock('http://terminology.hl7.org');
    const vs = 'http://terminology.hl7.org/ValueSet/yes-no-unknown-not-asked';

    mockRequest
      .get('/ValueSet/yes-no-unknown-not-asked')
      .reply(200, createValueSet('yes-no-unknown-not-asked'));
    try {
      client.collectQuestionnaireValueSets(questionnaire);
      expect(await client.isCached(vs)).to.be.false;

      await client.downloadAndCacheValueSet(vs);
      expect(await client.isCached(vs)).to.be.true;

      mockRequest
        .get('/ValueSet/yes-no-unknown-not-asked')
        .reply(200, createValueSet('yes-no-unknown-not-asked'));
      let update = await client.downloadAndCacheValueSet(vs);

      expect(update).to.be.undefined;

      mockRequest
        .get('/ValueSet/yes-no-unknown-not-asked')
        .reply(200, createValueSet('yes-no-unknown-not-asked'));
      update = await client.downloadAndCacheValueSet(vs, true);

      expect(update).to.be.true;
    } finally {
      mockRequest.done();
    }
  });

  it('should be able to handle errors downloading ValueSets', async () => {
    const mockRequest = nock('http://terminology.hl7.org/');
    const vs = 'http://terminology.hl7.org/ValueSet/yes-no-unknown-not-asked';
    mockRequest.get('/ValueSet/yes-no-unknown-not-asked').reply(404, '');
    expect(await client.isCached(vs)).to.be.null;
    let err;
    try {
      err = await client.downloadAndCacheValueSet(vs);

      expect(err).to.be.undefined;
    } catch (e) {
      console.log('Expected Error to be defined', err);
      throw e;
    } finally {
      mockRequest.done();
    }
  });

  it('Should not attempt to download non-vsac ValueSets if configured to do so', async () => {
    client.onlyVsac = true;
    const err = await client.downloadAndCacheValueSet('http://localhost:9999/vs/1234');
    expect(err).to.be.undefined;
  });
});
