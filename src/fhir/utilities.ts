import { resolveSchema } from '@projecttacoma/node-fhir-server-core';
import * as moment from 'moment';
import 'moment-timezone';
import * as fs from 'fs';
import crypto from 'crypto';
import { QuestionnaireUtilities } from './questionnaireUtilities';
import { FhirResource } from 'fhir/r4';
import LibraryModel from '../lib/schemas/resources/Library';
import PatientModel from '../lib/schemas/resources/Patient';
import QuestionnaireModel from '../lib/schemas/resources/Questionnaire';
import QuestionnaireResponseModel from '../lib/schemas/resources/QuestionnaireResponse';
import ValueSetModel from '../lib/schemas/resources/ValueSet';
import { Model } from 'mongoose';
import { medicationCollection, metRequirementsCollection } from './models';
import { glob } from 'glob';
import config from '../config';

class ResourceExistsException extends Error {}

export class FhirUtilities {
  static getLibrary(baseVersion: string) {
    return resolveSchema(baseVersion, 'Library');
  }

  static getPatient(baseVersion: string) {
    return resolveSchema(baseVersion, 'Patient');
  }

  static getQuestionnaire(baseVersion: string) {
    return resolveSchema(baseVersion, 'Questionnaire');
  }

  static getQuestionnaireResponse(baseVersion: string) {
    return resolveSchema(baseVersion, 'QuestionnaireResponse');
  }

  static getValueSet(baseVersion: string) {
    return resolveSchema(baseVersion, 'ValueSet');
  }

  static getMeta = (baseVersion: string) => {
    return resolveSchema(baseVersion, 'Meta');
  };

  static async store(resource: FhirResource, model: Model<any>, baseVersion = '4_0_0') {
    // If no resource ID was provided, generate one.
    let id = '';
    if (!resource.id) {
      // If no resource ID was provided, generate one.
      id = crypto.randomUUID();
    } else {
      id = resource.id;
    }
    console.log('    FhirUtilities::store: ' + resource.resourceType + ' -- ' + id);
    const fhirResource = new model(resource);
    // Create the resource's metadata
    const Meta = FhirUtilities.getMeta(baseVersion);
    fhirResource.meta = new Meta({
      versionId: '1',
      lastUpdated: moment.utc().format('YYYY-MM-DDTHH:mm:ssZ')
    });

    const doesExist = await model.exists({ id: fhirResource.id });
    if (!doesExist) {
      return await fhirResource.save();
    } else {
      throw new ResourceExistsException(
        `Resource ${fhirResource.resourceType} with id ${fhirResource.id} already exists`
      );
    }
  }

  static async loadResources(resourcePath: string, topic = '*') {
    console.log('Loading FHIR Resources from: ' + resourcePath);
    // this assumes the cds-library directory structure of
    // libraries ->  <lib name> -> R4 -> resources -> * json resources
    const files = glob.sync(`${resourcePath}/${topic}/R4/resources/*.json`);
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const jsonString = fs.readFileSync(file, 'utf8');
      try {
        const resource = JSON.parse(jsonString);
        // Build the strings to connect to the collections
        let model;
        switch (resource.resourceType) {
          case 'Library':
            model = LibraryModel;
            await QuestionnaireUtilities.processLibraryCodeFilters(resource);
            break;
          case 'Patient':
            model = PatientModel;
            break;
          case 'Questionnaire':
            model = QuestionnaireModel;
            break;
          case 'QuestionnaireResponse':
            model = QuestionnaireResponseModel;
            break;
          case 'ValueSet':
            model = ValueSetModel;
            break;
        }
        if (model) {
          try {
            await FhirUtilities.store(resource, model);
          } catch (e: any) {
            //catch the resource exist exception and keep going.
            // there are better ways to deal with this but involves
            // a larger rework effort which can happen later
            if (!(e instanceof ResourceExistsException)) {
              throw e;
            }
          }
        } else {
          console.log('    Unsupported FHIR Resource Type');
        }
      } catch (parseError: any) {
        console.warn('Failed to parse json file: ' + file);
        console.warn(parseError);
      }
    }
  }

  static async populateDB() {
    const medications = [
      {
        name: 'Turalio',
        codeSystem: 'http://www.nlm.nih.gov/research/umls/rxnorm',
        code: '2183126',
        ndcCode: '65597-407-20',
        requirements: [
          {
            name: 'Patient Enrollment',
            description: 'Submit Patient Enrollment form to the REMS Administrator',
            stakeholderType: 'patient',
            createNewCase: true,
            resourceId: 'TuralioRemsPatientEnrollment',
            requiredToDispense: true,
            appContext:
              'questionnaire=' +
              config.fhirServerConfig.auth.resourceServer +
              '4_0_0/Questionnaire/TuralioRemsPatientEnrollment',
            questionnaire: null
          },
          {
            name: 'Prescriber Enrollment',
            description: 'Submit Prescriber Enrollment form to the REMS Administrator',
            stakeholderType: 'prescriber',
            createNewCase: false,
            resourceId: 'TuralioPrescriberEnrollmentForm',
            requiredToDispense: true,
            appContext:
              'questionnaire=' +
              config.fhirServerConfig.auth.resourceServer +
              '4_0_0/Questionnaire/TuralioPrescriberEnrollmentForm',
            questionnaire: null
          },
          {
            name: 'Prescriber Knowledge Assessment',
            description: 'Submit Prescriber Knowledge Assessment form to the REMS Administrator',
            stakeholderType: 'prescriber',
            createNewCase: false,
            resourceId: 'TuralioPrescriberKnowledgeAssessment',
            requiredToDispense: true,
            appContext:
              'questionnaire=' +
              config.fhirServerConfig.auth.resourceServer +
              '4_0_0/Questionnaire/TuralioPrescriberKnowledgeAssessment',
            questionnaire: null
          },
          {
            name: 'Pharmacist Enrollment',
            description: 'Submit Pharmacist Enrollment form to the REMS Administrator',
            stakeholderType: 'pharmacist',
            createNewCase: false,
            resourceId: 'TuralioPharmacistEnrollment',
            requiredToDispense: true,
            appContext: null,
            questionnaire: null
          },
          {
            name: 'Patient Status Update',
            description: 'Submit Patient Status Update form to the REMS Administrator',
            stakeholderType: 'patient',
            createNewCase: false,
            resourceId: 'TuralioRemsPatientStatus',
            requiredToDispense: false,
            appContext:
              'questionnaire=' +
              config.fhirServerConfig.auth.resourceServer +
              '4_0_0/Questionnaire/TuralioRemsPatientStatus',
            questionnaire: null
          }
        ]
      },
      {
        name: 'TIRF',
        codeSystem: 'http://www.nlm.nih.gov/research/umls/rxnorm',
        code: '1237051',
        ndcCode: '63459-502-30',
        requirements: [
          {
            name: 'Patient Enrollment',
            description: 'Submit Patient Enrollment form to the REMS Administrator',
            stakeholderType: 'patient',
            createNewCase: true,
            resourceId: 'TIRFRemsPatientEnrollment',
            requiredToDispense: true,
            appContext:
              'questionnaire=' +
              config.fhirServerConfig.auth.resourceServer +
              '4_0_0/Questionnaire/TIRFRemsPatientEnrollment',
            questionnaire: null
          },
          {
            name: 'Prescriber Enrollment',
            description: 'Submit Prescriber Enrollment form to the REMS Administrator',
            stakeholderType: 'prescriber',
            createNewCase: false,
            resourceId: 'TIRFPrescriberEnrollmentForm',
            requiredToDispense: true,
            appContext:
              'questionnaire=' +
              config.fhirServerConfig.auth.resourceServer +
              '4_0_0/Questionnaire/TIRFPrescriberEnrollmentForm',
            questionnaire: null
          },
          {
            name: 'Prescriber Knowledge Assessment',
            description: 'Submit Prescriber Knowledge Assessment form to the REMS Administrator',
            stakeholderType: 'prescriber',
            createNewCase: false,
            resourceId: 'TIRFPrescriberKnowledgeAssessment',
            requiredToDispense: true,
            appContext:
              'questionnaire=' +
              config.fhirServerConfig.auth.resourceServer +
              '4_0_0/Questionnaire/TIRFPrescriberKnowledgeAssessment',
            questionnaire: null
          },
          {
            name: 'Pharmacist Enrollment',
            description: 'Submit Pharmacist Enrollment form to the REMS Administrator',
            stakeholderType: 'pharmacist',
            createNewCase: false,
            resourceId: 'TIRFPharmacistEnrollmentForm',
            requiredToDispense: true,
            appContext: null,
            questionnaire: null
          },
          {
            name: 'Pharmacist Knowledge Assessment',
            description: 'Submit Pharmacist Knowledge Assessment form to the REMS Administrator',
            stakeholderType: 'pharmacist',
            createNewCase: false,
            resourceId: 'TIRFPharmacistKnowledgeAssessment',
            requiredToDispense: true,
            appContext: null,
            questionnaire: null
          }
        ]
      },
      {
        name: 'Pexidartinib Hydrochloride',
        codeSystem: 'http://www.nlm.nih.gov/research/umls/rxnorm',
        code: '2183126',
        ndcCode: '99999-407-20',
        requirements: [
          {
            name: 'Patient Enrollment',
            description: 'Submit Patient Enrollment form to the REMS Administrator',
            stakeholderType: 'patient',
            createNewCase: true,
            resourceId: 'PexidartinibRemsPatientEnrollment',
            requiredToDispense: true,
            appContext:
              'questionnaire=' +
              config.fhirServerConfig.auth.resourceServer +
              '4_0_0/Questionnaire/PexidartinibRemsPatientEnrollment',
            questionnaire: null
          },
          {
            name: 'Prescriber Enrollment',
            description: 'Submit Prescriber Enrollment form to the REMS Administrator',
            stakeholderType: 'prescriber',
            createNewCase: false,
            resourceId: 'PexidartinibPrescriberEnrollmentForm',
            requiredToDispense: true,
            appContext:
              'questionnaire=' +
              config.fhirServerConfig.auth.resourceServer +
              '4_0_0/Questionnaire/PexidartinibPrescriberEnrollmentForm',
            questionnaire: null
          },
          {
            name: 'Prescriber Knowledge Assessment',
            description: 'Submit Prescriber Knowledge Assessment form to the REMS Administrator',
            stakeholderType: 'prescriber',
            createNewCase: false,
            resourceId: 'PexidartinibPrescriberKnowledgeAssessment',
            requiredToDispense: true,
            appContext:
              'questionnaire=' +
              config.fhirServerConfig.auth.resourceServer +
              '4_0_0/Questionnaire/PexidartinibPrescriberKnowledgeAssessment',
            questionnaire: null
          },
          {
            name: 'Pharmacist Enrollment',
            description: 'Submit Pharmacist Enrollment form to the REMS Administrator',
            stakeholderType: 'pharmacist',
            createNewCase: false,
            resourceId: 'PexidartinibPharmacistEnrollment',
            requiredToDispense: true,
            appContext: null,
            questionnaire: null
          },
          {
            name: 'Patient Status Update',
            description: 'Submit Patient Status Update form to the REMS Administrator',
            stakeholderType: 'patient',
            createNewCase: false,
            resourceId: 'PexidartinibRemsPatientStatus',
            requiredToDispense: false,
            appContext:
              'questionnaire=' +
              config.fhirServerConfig.auth.resourceServer +
              '4_0_0/Questionnaire/PexidartinibRemsPatientStatus',
            questionnaire: null
          }
        ]
      },
      {
        name: 'Isotretinoin',
        codeSystem: 'http://www.nlm.nih.gov/research/umls/rxnorm',
        code: '6064',
        ndcCode: '0245-0571-01',
        requirements: [
          {
            name: 'Patient Enrollment',
            description: 'Submit Patient Enrollment form to the REMS Administrator',
            stakeholderType: 'patient',
            createNewCase: true,
            resourceId: 'IPledgeRemsPatientEnrollment',
            requiredToDispense: true,
            appContext:
              'questionnaire=' +
              config.fhirServerConfig.auth.resourceServer +
              '4_0_0/Questionnaire/IPledgeRemsPatientEnrollment',
            questionnaire: null
          },
          {
            name: 'Prescriber Enrollment',
            description: 'Submit Prescriber Enrollment form to the REMS Administrator',
            stakeholderType: 'prescriber',
            createNewCase: false,
            resourceId: 'IPledgeRemsPrescriberEnrollmentForm',
            requiredToDispense: true,
            appContext:
              'questionnaire=' +
              config.fhirServerConfig.auth.resourceServer +
              '4_0_0/Questionnaire/IPledgeRemsPrescriberEnrollmentForm',
            questionnaire: null
          },
          {
            name: 'Pharmacist Enrollment',
            description: 'Submit Pharmacist Enrollment form to the REMS Administrator',
            stakeholderType: 'pharmacist',
            createNewCase: false,
            resourceId: 'IPledgeRemsPharmacistEnrollmentForm',
            requiredToDispense: true,
            appContext: null,
            questionnaire: null
          }
        ]
      },
      {
        name: 'Fabhalta',
        codeSystem: 'http://www.nlm.nih.gov/research/umls/rxnorm',
        code: '2671075',
        ndcCode: '0078-1189-20',
        requirements: [
          {
            name: 'Prescriber Enrollment',
            description: 'Submit the Prescriber Enrollment Form to the REMS Administrator',
            stakeholderType: 'prescriber',
            createNewCase: false,
            resourceId: 'FabhaltaPrescriberEnrollmentForm',
            requiredToDispense: true,
            appContext:
              'questionnaire=' +
              config.fhirServerConfig.auth.resourceServer +
              '4_0_0/Questionnaire/FabhaltaPrescriberEnrollmentForm',
            questionnaire: null
          },
          {
            name: 'Pharmacy Enrollment',
            description:
              'Submit the Outpatient or Inpatient Pharmacy Enrollment Form to the REMS Administrator',
            stakeholderType: 'pharmacist',
            createNewCase: false,
            resourceId: 'FabhaltaPharmacyEnrollmentForm',
            requiredToDispense: true,
            appContext:
              'questionnaire=' +
              config.fhirServerConfig.auth.resourceServer +
              '4_0_0/Questionnaire/FabhaltaPharmacyEnrollmentForm',
            questionnaire: null
          }
        ]
      },
      {
        name: 'Spravato',
        codeSystem: 'http://www.nlm.nih.gov/research/umls/rxnorm',
        code: '2119387',
        ndcCode: '50458-028-00',
        deferCaseUntilEnrollment: true,
        requirements: [
          {
            name: 'Patient Enrollment',
            description: 'Submit the Patient Enrollment Form to the REMS Administrator',
            stakeholderType: 'patient',
            createNewCase: true,
            resourceId: 'SpravatoPatientEnrollmentForm',
            requiredToDispense: true,
            appContext:
              'questionnaire=' +
              config.fhirServerConfig.auth.resourceServer +
              '4_0_0/Questionnaire/SpravatoPatientEnrollmentForm',
            questionnaire: null
          },
          {
            name: 'Healthcare Setting Enrollment',
            description: 'Submit the Healthcare Setting Enrollment Form to the REMS Administrator',
            stakeholderType: 'prescriber',
            createNewCase: false,
            resourceId: 'SpravatoHealthcareSettingEnrollmentForm',
            requiredToDispense: true,
            appContext:
              'questionnaire=' +
              config.fhirServerConfig.auth.resourceServer +
              '4_0_0/Questionnaire/SpravatoHealthcareSettingEnrollmentForm',
            questionnaire: null
          },
          {
            name: 'Pharmacy Enrollment',
            description: 'Submit the Pharmacy Enrollment Form to the REMS Administrator',
            stakeholderType: 'pharmacist',
            createNewCase: false,
            resourceId: 'SpravatoPharmacyEnrollmentForm',
            requiredToDispense: true,
            appContext:
              'questionnaire=' +
              config.fhirServerConfig.auth.resourceServer +
              '4_0_0/Questionnaire/SpravatoPharmacyEnrollmentForm',
            questionnaire: null
          },
          {
            name: 'Patient Monitoring',
            description: 'Submit the Patient Monitoring Form to the REMS Administrator',
            stakeholderType: 'patient',
            createNewCase: false,
            resourceId: 'SpravatoPatientMonitoringForm',
            requiredToDispense: false,
            appContext:
              'questionnaire=' +
              config.fhirServerConfig.auth.resourceServer +
              '4_0_0/Questionnaire/SpravatoPatientMonitoringForm',
            questionnaire: null
          }
        ]
      },
      {
        name: 'Addyi',
        codeSystem: 'http://www.nlm.nih.gov/research/umls/rxnorm',
        code: '1666386',
        ndcCode: '58604-214-30',
        requirements: []
      }
    ];

    const medicationRequirements = [
      {
        stakeholderId: 'HealthcareService/pharm0111',
        completed: true,
        requirementName: 'Pharmacist Enrollment',
        drugName: 'Turalio',
        completedQuestionnaire: null,
        case_numbers: []
      },
      {
        stakeholderId: 'HealthcareService/pharm0111',
        completed: true,
        requirementName: 'Pharmacist Enrollment',
        drugName: 'Pexidartinib Hydrochloride',
        completedQuestionnaire: null,
        case_numbers: []
      },
      {
        stakeholderId: 'HealthcareService/pharm0111',
        completed: true,
        requirementName: 'Pharmacist Enrollment',
        drugName: 'TIRF',
        completedQuestionnaire: null,
        case_numbers: []
      },
      {
        stakeholderId: 'HealthcareService/pharm0111',
        completed: true,
        requirementName: 'Pharmacist Knowledge Assessment',
        drugName: 'TIRF',
        completedQuestionnaire: null,
        case_numbers: []
      },
      {
        stakeholderId: 'HealthcareService/pharm0111',
        completed: true,
        requirementName: 'Pharmacist Enrollment',
        drugName: 'Isotretinoin',
        completedQuestionnaire: null,
        case_numbers: []
      }
    ];
    await medicationCollection.bulkWrite(
      medications.map(med => ({
        updateOne: {
          filter: { name: med.name },
          update: { $set: med },
          upsert: true
        }
      }))
    );

    await metRequirementsCollection.bulkWrite(
      medicationRequirements.map(mr => ({
        updateOne: {
          filter: {
            drugName: mr.drugName,
            requirementName: mr.requirementName,
            stakeholderId: mr.stakeholderId
          },
          update: { $set: mr },
          upsert: true
        }
      }))
    );

    const mockPharmacy = {
      requirementName: 'Pharmacy Enrollment',
      stakeholderId: 'HealthcareService/pharm0111'
    };
    const mockDrugs = ['Fabhalta', 'Spravato'];
    if (config.database.mockPharmacyEnrollment) {
      await metRequirementsCollection.bulkWrite(
        mockDrugs.map(drugName => ({
          updateOne: {
            filter: { ...mockPharmacy, drugName },
            update: {
              $setOnInsert: {
                pharmacyNpi: '1837247346',
                completed: true,
                completedQuestionnaire: null,
                case_numbers: []
              }
            },
            upsert: true
          }
        }))
      );
    } else {
      await metRequirementsCollection.deleteMany({
        ...mockPharmacy,
        drugName: { $in: mockDrugs },
        completedQuestionnaire: { $type: 'null' },
        pharmacyNpi: '1837247346'
      });
    }
  }
}
