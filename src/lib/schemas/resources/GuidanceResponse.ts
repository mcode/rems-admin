import { model, Schema } from 'mongoose';
import {
  GuidanceResponse,
  Identifier as FhirIdentifier,
  Reference as FhirReference
} from 'fhir/r4';
import Identifier from '../models/Identifier';
import Reference from '../models/Reference';
import CodeableConcept from '../models/CodeableConcept';
import DomainResource from './DomainResource';
import Annotation from '../models/Annotation';
import DataRequirement from '../models/DataRequirement';

interface StoredGuidanceResponse extends GuidanceResponse {
  occurenceDateTime?: Date;
  dispensingPharmacyIdentifiers?: FhirIdentifier[];
  dispensingAuthorizationIssued?: boolean;
}

// Carry FHIR extensions and nested identifiers through to the stored response.
const elementOptions = { _id: false, strict: false };
const identifierMetadata = new Schema({}, elementOptions);
const responseReference = new Schema<FhirReference>(
  { reference: String, type: { type: String }, display: String },
  elementOptions
);
const requestIdentifier = new Schema<FhirIdentifier>(
  {
    system: String,
    value: String,
    use: String,
    type: identifierMetadata,
    period: identifierMetadata,
    assigner: responseReference
  },
  elementOptions
);

const guidanceResponseSchema = new Schema<StoredGuidanceResponse>(
  {
    ...DomainResource,
    resourceType: {
      type: String,
      default: 'GuidanceResponse' as const,
      set: () => 'GuidanceResponse'
    },
    requestIdentifier: {
      type: requestIdentifier,
      default: void 0
    },
    identifier: {
      type: [Identifier],
      default: void 0
    },
    moduleUri: {
      type: String,
      default: void 0
    },
    status: {
      type: String,
      default: void 0
    },
    subject: {
      type: responseReference,
      default: void 0
    },
    encounter: {
      type: Reference,
      default: void 0
    },
    occurenceDateTime: {
      type: Date,
      default: void 0
    },
    occurrenceDateTime: {
      type: String,
      default: void 0
    },
    performer: {
      type: Reference,
      default: void 0
    },
    reasonCode: {
      type: [CodeableConcept],
      default: void 0
    },
    reasonReference: {
      type: [Reference],
      default: void 0
    },
    note: {
      type: [Annotation],
      default: void 0
    },
    evaluationMessage: {
      type: [responseReference],
      default: void 0
    },
    outputParameters: {
      type: responseReference,
      default: void 0
    },
    result: {
      type: Reference,
      default: void 0
    },
    dataRequirement: {
      type: [DataRequirement],
      default: void 0
    },
    contained: {
      type: [Schema.Types.Mixed],
      default: void 0
    },
    dispensingPharmacyIdentifiers: {
      type: [Schema.Types.Mixed],
      default: void 0,
      select: false
    },
    dispensingAuthorizationIssued: {
      type: Boolean,
      select: false
    }
  },
  {
    versionKey: false,
    toJSON: {
      transform: (_document, resource) => {
        delete resource.dispensingPharmacyIdentifiers;
        delete resource.dispensingAuthorizationIssued;
        return resource;
      }
    }
  }
);
guidanceResponseSchema.index(
  { 'identifier.value': 1, 'identifier.system': 1 },
  { partialFilterExpression: { dispensingAuthorizationIssued: true } }
);
const GuidanceResponseModel = model('GuidanceResponse', guidanceResponseSchema);
export default GuidanceResponseModel;
