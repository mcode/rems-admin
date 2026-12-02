import { getSearchParameters, ServerError } from '@projecttacoma/node-fhir-server-core';
import { randomUUID } from 'crypto';
import type { Request } from 'express';
import { Bundle, GuidanceResponse, Parameters } from 'fhir/r4';
import { omit } from 'lodash';
import config from '../config';
import {
  parseEtasuRequest,
  parseMedicationDispensingRequest,
  requireValidInput
} from '../fhir/guidanceResponseRequests';
import { FhirUtilities } from '../fhir/utilities';
import { GuidanceResponseUtilities } from '../fhir/guidanceResponseUtilities';
import { remsCaseCollection } from '../fhir/models';
import { getPatientDrugCaseFilters } from '../lib/etasu';
import GuidanceResponseModel from '../lib/schemas/resources/GuidanceResponse';
import {
  createMedicationDispensingAuthorization,
  DispensingCaseLookup,
  evaluateMedicationDispensingAuthorization,
  RemsCaseChangedError,
  RemsCaseSnapshot,
  saveMedicationDispensingDecision
} from '../lib/dispensingAuthorization';

const MAX_RDA_ATTEMPTS = 2;
const JSON_FORMATS = ['json', 'application/json', 'application/fhir+json'];
const LENIENT_HANDLING_PREFERENCE = /(?:^|,)\s*handling\s*=\s*(?:lenient|"lenient")\s*(?:[,;]|$)/i;

module.exports.searchById = async (args: any) => {
  const { id } = args;
  console.log('GuidanceResponse >>> searchById: -- ' + id);
  return await GuidanceResponseModel.findOne({ id: id.toString() }, { _id: 0 }).exec();
};

module.exports.create = async (args: any, req: any) => {
  console.log('GuidanceResponse >>> create');
  const resource = omit(
    req.req.body as GuidanceResponse,
    'dispensingPharmacyIdentifiers',
    'dispensingAuthorizationIssued'
  );
  const { base_version } = args;
  return await FhirUtilities.store(resource, GuidanceResponseModel, base_version);
};

module.exports.remsEtasu = async (args: any, context: any, logger: any) => {
  logger.info('Running GuidanceResponse rems-etasu check /$rems-etasu');

  let parsed: Awaited<ReturnType<typeof parseEtasuRequest>>;
  try {
    parsed = await parseEtasuRequest(args?.resource);
  } catch (error) {
    if (
      !(error instanceof ServerError) ||
      typeof error !== 'object' ||
      !error ||
      !('statusCode' in error) ||
      error.statusCode !== 400
    ) {
      throw error;
    }
    return GuidanceResponseUtilities.createEtasuGuidanceResponse(null, undefined, undefined, {
      evaluatedAt: new Date()
    });
  }
  const { caseLookup, patient, pharmacyReference, pharmacyIdentifiers, requestIdentifier } = parsed;
  const remsCase = await findMatchingRemsCase(caseLookup);
  const pharmacy = pharmacyReference
    ? { pharmacyId: pharmacyReference, pharmacyIdentifiers }
    : undefined;
  const decision = await evaluateMedicationDispensingAuthorization(caseLookup, remsCase, pharmacy);
  return GuidanceResponseUtilities.createEtasuGuidanceResponse(remsCase, patient, decision, {
    pharmacyReference,
    requestIdentifier,
    evaluatedAt: new Date()
  });
};

module.exports.remsRda = async ({ resource }: { resource?: Parameters }): Promise<Parameters> => {
  const { caseLookup, pharmacyIdentifiers, ...responseFields } =
    await parseMedicationDispensingRequest(resource);

  for (let attempt = 0; attempt < MAX_RDA_ATTEMPTS; attempt++) {
    const remsCase = await findMatchingRemsCase(caseLookup, true);
    const pharmacy = { pharmacyId: responseFields.pharmacyReference, pharmacyIdentifiers };
    const decision = await evaluateMedicationDispensingAuthorization(
      caseLookup,
      remsCase,
      pharmacy
    );
    const evaluatedAt = new Date();
    const responseId = randomUUID();
    const authorization =
      decision.status === 'success'
        ? createMedicationDispensingAuthorization(pharmacy, responseId, evaluatedAt)
        : undefined;
    const guidanceResponse = GuidanceResponseUtilities.createDispensingGuidanceResponse({
      ...responseFields,
      responseId,
      decision,
      evaluatedAt,
      authorization
    });

    try {
      await saveMedicationDispensingDecision(guidanceResponse, remsCase, authorization);
    } catch (error) {
      if (error instanceof RemsCaseChangedError) continue;
      throw error;
    }
    return {
      resourceType: 'Parameters',
      parameter: [{ name: 'rems-rda', resource: guidanceResponse }]
    };
  }

  const diagnostics = 'The REMS case changed during authorization. Retry the request.';
  throw new ServerError(diagnostics, {
    statusCode: 409,
    issue: [{ severity: 'error', code: 'conflict', diagnostics }]
  });
};

module.exports.makeResource = () => {
  const { name, type, definition, description } = getSearchParameters(
    'GuidanceResponse',
    '4_0_0'
  ).find((parameter: { name: string }) => parameter.name === 'identifier');
  return {
    type: 'GuidanceResponse',
    profile: 'http://hl7.org/fhir/StructureDefinition/GuidanceResponse',
    conditionalDelete: 'not-supported',
    searchParam: [{ name, type, definition, documentation: description }]
  };
};

module.exports.search = async (
  args: { identifier?: string },
  { req }: { req: Request }
): Promise<Bundle> => {
  const { query, identifierMatch } = readRdaSearchCriteria(args.identifier, req);
  const responses = await GuidanceResponseModel.find(
    { dispensingAuthorizationIssued: true, identifier: { $elemMatch: identifierMatch } },
    { _id: 0 }
  ).exec();
  const resourceServer = config.fhirServerConfig.auth.resourceServer.replace(/\/$/, '');
  const guidanceResponseUrl = `${resourceServer}/4_0_0/GuidanceResponse`;
  return {
    resourceType: 'Bundle',
    type: 'searchset',
    total: responses.length,
    link: [{ relation: 'self', url: `${guidanceResponseUrl}?${query}` }],
    ...(responses.length > 0 && {
      entry: responses.map(resource => ({
        fullUrl: `${guidanceResponseUrl}/${resource.id}`,
        resource,
        search: { mode: 'match' }
      }))
    })
  };
};

async function findMatchingRemsCase(
  caseLookup: DispensingCaseLookup,
  rejectDuplicates = false
): Promise<RemsCaseSnapshot | null> {
  if ('case_number' in caseLookup) {
    return remsCaseCollection.findOne(caseLookup).lean<RemsCaseSnapshot | null>().exec();
  }
  if (!caseLookup.medication) return null;

  for (const filter of getPatientDrugCaseFilters(caseLookup.patient, caseLookup.medication)) {
    const [remsCase, secondMatch] = await remsCaseCollection
      .find(filter)
      .limit(rejectDuplicates ? 2 : 1)
      .lean<RemsCaseSnapshot[]>()
      .exec();
    requireValidInput(
      !secondMatch,
      "Multiple REMS cases match the patient and medication. Provide 'caseNumber'.",
      'invalid'
    );
    if (remsCase) return remsCase;
  }
  return null;
}

function readRdaSearchCriteria(identifier: string | undefined, req: Request) {
  const criteria = req.method === 'POST' ? { ...req.query, ...req.body } : req.query;
  const format = readSearchResponseFormat(criteria._format);
  if (!LENIENT_HANDLING_PREFERENCE.test(req.get('Prefer') ?? '')) {
    const unsupported = Object.keys(criteria).find(
      name => name !== 'identifier' && name !== '_format'
    );
    requireValidInput(
      !unsupported,
      `Unsupported GuidanceResponse search parameter: ${unsupported}`,
      'invalid'
    );
  }
  requireValidInput(
    typeof identifier === 'string' && identifier.trim(),
    'GuidanceResponse search requires an identifier'
  );

  const [systemOrValue, qualifiedValue, extraToken] = identifier.split('|');
  const value = qualifiedValue ?? systemOrValue;
  requireValidInput(
    value.trim() && extraToken === undefined,
    'GuidanceResponse search requires a single identifier value',
    'invalid'
  );

  return {
    query: new URLSearchParams(format ? { identifier, _format: format } : { identifier }),
    identifierMatch: {
      value,
      ...(qualifiedValue !== undefined && { system: systemOrValue || { $exists: false } })
    }
  };
}

function readSearchResponseFormat(format: unknown): string | undefined {
  if (format === undefined) return;
  if (typeof format === 'string' && JSON_FORMATS.includes(format.toLowerCase())) return format;
  const diagnostics = 'GuidanceResponse search supports JSON responses only';
  throw new ServerError(diagnostics, {
    statusCode: 406,
    issue: [{ severity: 'error', code: 'not-supported', diagnostics }]
  });
}
