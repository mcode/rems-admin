library SpravatoHealthcareSettingEnrollmentPrepopulation version '0.1.0'
using FHIR version '4.0.0'
include FHIRHelpers version '4.0.0' called FHIRHelpers

parameter medication_request MedicationRequest

context Patient

define function MatchesReference(reference String, resourceType String, id String):
  reference = resourceType + '/' + id or EndsWith(reference, '/' + resourceType + '/' + id)

define function ContactValue(contacts List<FHIR.ContactPoint>, contactSystem String):
  First(contacts contact where contact.system.value = contactSystem).value.value

define function DeaIdentifier(identifiers List<FHIR.Identifier>):
  First(identifiers identifier
    where identifier.system.value in { 'urn:oid:2.16.840.1.113883.4.814', 'http://hl7.org/fhir/sid/us-dea' })

define function CodeText(concept FHIR.CodeableConcept):
  Coalesce(concept.text.value, First(concept.coding).display.value, First(concept.coding).code.value)

define "SigningProviderReference": medication_request.requester.reference.value

define "RequestedPractitionerRole":
  First([PractitionerRole] role
    where MatchesReference("SigningProviderReference", 'PractitionerRole', role.id.value))

define "OrderingProvider":
  First([Practitioner] practitioner
    where MatchesReference(
      Coalesce("RequestedPractitionerRole".practitioner.reference.value, "SigningProviderReference"),
      'Practitioner', practitioner.id.value))

define "SigningPractitionerRole":
  Coalesce(
    "RequestedPractitionerRole",
    First([PractitionerRole] role
      where MatchesReference(role.practitioner.reference.value, 'Practitioner', "OrderingProvider".id.value)))

define "PrescriberName":
  Coalesce(First("OrderingProvider".name name where name.use.value = 'official'), First("OrderingProvider".name))

define "QualificationCodes":
  flatten ("OrderingProvider".qualification q return (q.code.coding c return Upper(c.code.value)))

define "SettingOrganization":
  First([Organization] organization
    where MatchesReference("SigningPractitionerRole".organization.reference.value, 'Organization', organization.id.value))

define "SettingLocation":
  First([Location] location
    where exists ("SigningPractitionerRole".location locationReference
      where MatchesReference(locationReference.reference.value, 'Location', location.id.value)))

define SettingName: Coalesce("SettingOrganization".name.value, "SettingLocation".name.value)

define "SettingAddress":
  Coalesce("SettingLocation".address, First("SettingOrganization".address), First("OrderingProvider".address))

define SettingAddressLine1: "SettingAddress".line[0].value

define SettingAddressLine2: "SettingAddress".line[1].value

define SettingCity: "SettingAddress".city.value

define SettingState: "SettingAddress".state.value

define SettingZip: "SettingAddress".postalCode.value

define SettingPhone:
  Coalesce(ContactValue("SettingLocation".telecom, 'phone'), ContactValue("SettingOrganization".telecom, 'phone'))

define SettingType: 'Outpatient'

// Section 2: healthcare setting
define "SettingDeaIdentifier": DeaIdentifier("SettingOrganization".identifier)
define SettingDEA: "SettingDeaIdentifier".value.value
define SettingDEAExpiration: date from "SettingDeaIdentifier".period."end".value
define SettingWebsite:
  Coalesce(ContactValue("SettingOrganization".telecom, 'url'), ContactValue("SettingLocation".telecom, 'url'))

// Section 4: authorized representative (the signing practitioner)
define RepresentativeFirstName: "PrescriberName".given[0].value
define RepresentativeMiddleInitial: Substring("PrescriberName".given[1].value, 0, 1)
define RepresentativeLastName: "PrescriberName".family.value
define RepresentativeCredentials:
  if exists ("QualificationCodes" c where c in { 'MD', 'DO' }) then 'Physician'
  else if exists ("QualificationCodes" c where c = 'PA') then 'Physician Assistant'
  else if exists ("QualificationCodes" c where c = 'NP') then 'Nurse Practitioner'
  else if exists ("QualificationCodes" c where c in { 'RN', 'LPN' }) then 'Nurse'
  else if exists ("QualificationCodes" c where c in { 'PHARMD', 'RPH' }) then 'Pharmacist'
  else if exists "QualificationCodes" then 'Other'
  else null
define RepresentativePhone:
  Coalesce(ContactValue("SigningPractitionerRole".telecom, 'phone'), ContactValue("OrderingProvider".telecom, 'phone'))
define RepresentativeFax:
  Coalesce(ContactValue("SigningPractitionerRole".telecom, 'fax'), ContactValue("OrderingProvider".telecom, 'fax'))
define RepresentativeEmail:
  Coalesce(ContactValue("SigningPractitionerRole".telecom, 'email'), ContactValue("OrderingProvider".telecom, 'email'))

// Section 7: signature
define PrintedName: RepresentativeFirstName + ' ' + RepresentativeLastName
define SignatureDate: Today()
