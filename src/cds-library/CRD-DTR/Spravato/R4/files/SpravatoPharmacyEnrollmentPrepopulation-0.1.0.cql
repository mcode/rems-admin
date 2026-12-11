library SpravatoPharmacyEnrollmentPrepopulation version '0.1.0'
using FHIR version '4.0.0'
include FHIRHelpers version '4.0.0' called FHIRHelpers

parameter medication_request MedicationRequest

context Patient

define function MatchesReference(reference String, resourceType String, id String):
  reference = resourceType + '/' + id or EndsWith(reference, '/' + resourceType + '/' + id)

define function NpiValue(identifiers List<FHIR.Identifier>):
  First(identifiers identifier where identifier.system.value = 'http://hl7.org/fhir/sid/us-npi').value.value

define function ContactValue(contacts List<FHIR.ContactPoint>, contactSystem String):
  First(contacts contact where contact.system.value = contactSystem).value.value

define "DispensingPerformer": medication_request.dispenseRequest.performer.reference.value

define "PharmacyService":
  if "DispensingPerformer" is null and Count([HealthcareService]) = 1 then First([HealthcareService])
  else First(
    [HealthcareService] service
      where MatchesReference("DispensingPerformer", 'HealthcareService', service.id.value)
  )

define "PharmacyOrganization":
  First(
    [Organization] organization
      where MatchesReference(Coalesce("PharmacyService".providedBy.reference.value, "DispensingPerformer"),
        'Organization', organization.id.value)
  )

define "PharmacyLocation":
  First(
    [Location] location
      where exists (
        "PharmacyService".location locationReference
          where MatchesReference(locationReference.reference.value, 'Location', location.id.value)
      )
  )

define PharmacyName: Coalesce("PharmacyService".name.value, "PharmacyOrganization".name.value)
define "PharmacyAddress": Coalesce("PharmacyLocation".address, First("PharmacyOrganization".address))
define AddressLine1: "PharmacyAddress".line[0].value
define AddressLine2: "PharmacyAddress".line[1].value
define City: "PharmacyAddress".city.value
define State: "PharmacyAddress".state.value
define Zip: "PharmacyAddress".postalCode.value
define NPI: Coalesce(NpiValue("PharmacyService".identifier), NpiValue("PharmacyOrganization".identifier))
define Phone: Coalesce(ContactValue("PharmacyService".telecom, 'phone'), ContactValue("PharmacyOrganization".telecom, 'phone'))
define Fax: Coalesce(ContactValue("PharmacyService".telecom, 'fax'), ContactValue("PharmacyOrganization".telecom, 'fax'))

define function DeaIdentifier(identifiers List<FHIR.Identifier>):
  First(identifiers identifier
    where identifier.system.value in { 'urn:oid:2.16.840.1.113883.4.814', 'http://hl7.org/fhir/sid/us-dea' })

define function CodeText(concept FHIR.CodeableConcept):
  Coalesce(concept.text.value, First(concept.coding).display.value, First(concept.coding).code.value)

// Section 1: DEA number and expiration
define "PharmacyDeaIdentifier":
  Coalesce(DeaIdentifier("PharmacyService".identifier), DeaIdentifier("PharmacyOrganization".identifier))
define DEANumber: "PharmacyDeaIdentifier".value.value
define DEAExpiration: date from "PharmacyDeaIdentifier".period."end".value

// Section 1: pharmacy type, from the HealthcareService or dispensing Organization
define "PharmacyTypeText":
  Lower(Coalesce(
    CodeText(First("PharmacyService".specialty)),
    CodeText(First("PharmacyService".type)),
    CodeText(First("PharmacyOrganization".type))
  ))
define PharmacyType:
  if "PharmacyTypeText" is null then null
  else if PositionOf('specialty', "PharmacyTypeText") >= 0 then 'Specialty'
  else if PositionOf('retail', "PharmacyTypeText") >= 0 or PositionOf('community', "PharmacyTypeText") >= 0
    then 'Community/Retail'
  else null

// Section 6: signature
define SignatureDate: Today()
