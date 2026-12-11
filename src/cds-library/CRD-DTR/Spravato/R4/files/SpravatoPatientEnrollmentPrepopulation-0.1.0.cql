library SpravatoPatientEnrollmentPrepopulation version '0.1.0'
using FHIR version '4.0.0'
include FHIRHelpers version '4.0.0' called FHIRHelpers

parameter medication_request MedicationRequest

context Patient

// Helpers
define function MatchesReference(reference String, resourceType String, id String):
  reference = resourceType + '/' + id or EndsWith(reference, '/' + resourceType + '/' + id)

define function ContactValue(contacts List<FHIR.ContactPoint>, contactSystem String):
  First(contacts contact where contact.system.value = contactSystem).value.value

// DEA numbers: the CMS OID, or the us-dea system some EHRs use
define function DeaIdentifier(identifiers List<FHIR.Identifier>):
  First(identifiers identifier
    where identifier.system.value in { 'urn:oid:2.16.840.1.113883.4.814', 'http://hl7.org/fhir/sid/us-dea' })

define function CodeText(concept FHIR.CodeableConcept):
  Coalesce(concept.text.value, First(concept.coding).display.value, First(concept.coding).code.value)

// Section 6: patient
define "PatientName":
  Coalesce(First(Patient.name name where name.use.value = 'official'), First(Patient.name))
define FirstName: "PatientName".given[0].value
define MiddleInitial: Substring("PatientName".given[1].value, 0, 1)
define LastName: "PatientName".family.value
define PrintedName: FirstName + ' ' + LastName
define Birthdate: Patient.birthDate.value
define Sex:
  case Patient.gender.value
    when 'male' then 'Male'
    when 'female' then 'Female'
    when 'other' then 'Other'
    else null
  end
define "HomeAddress":
  Coalesce(First(Patient.address address where address.use.value = 'home'), First(Patient.address))
define AddressLine1: "HomeAddress".line[0].value
define AddressLine2: "HomeAddress".line[1].value
define City: "HomeAddress".city.value
define State: "HomeAddress".state.value
define Zip: "HomeAddress".postalCode.value
define Phone: ContactValue(Patient.telecom, 'phone')
define Email: ContactValue(Patient.telecom, 'email')

// Section 5: relevant clinical information
define "ActiveConditions":
  [Condition] condition
    where exists (condition.clinicalStatus.coding coding where coding.code.value = 'active')
define PreExistingConditions:
  Combine("ActiveConditions" condition return CodeText(condition.code), '; ')

// Active orders other than this Spravato order. MedicationStatement is not used:
// the SMART app's MedicationStatement fetch returns only the referenced Medications,
// and Epic mode skips it.
define "OtherActiveMedicationNames":
  [MedicationRequest] request
    where request.status.value = 'active'
      and request.id.value != medication_request.id.value
    return CodeText(request.medication as FHIR.CodeableConcept)
define ConcomitantMedications: Combine("OtherActiveMedicationNames", '; ')

// Section 2: prescriber (lookup copied from the Fabhalta prescriber library)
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
define PrescriberFirstName: "PrescriberName".given[0].value
define PrescriberLastName: "PrescriberName".family.value
define PrescriberDEA: DeaIdentifier("OrderingProvider".identifier).value.value
define "QualificationCodes":
  flatten ("OrderingProvider".qualification q return (q.code.coding c return Upper(c.code.value)))
define PrescriberCredentials:
  if exists ("QualificationCodes" c where c in { 'MD', 'DO' }) then 'Physician'
  else if exists ("QualificationCodes" c where c = 'PA') then 'Physician Assistant'
  else if exists ("QualificationCodes" c where c in { 'RN', 'LPN', 'NP' }) then 'Nurse'
  else if exists ("QualificationCodes" c where c in { 'PHARMD', 'RPH' }) then 'Pharmacist'
  else if exists "QualificationCodes" then 'Other'
  else null
define "SpecialtyText": Lower(CodeText(First("SigningPractitionerRole".specialty)))
define PrescriberSpecialty:
  if "SpecialtyText" is null then null
  else if PositionOf('psychiatr', "SpecialtyText") >= 0 then 'Psychiatry'
  else if PositionOf('internal medicine', "SpecialtyText") >= 0 then 'Internal Medicine'
  else if PositionOf('family', "SpecialtyText") >= 0 then 'Family Practice'
  else 'Other'
define PrescriberPhone:
  Coalesce(ContactValue("SigningPractitionerRole".telecom, 'phone'), ContactValue("OrderingProvider".telecom, 'phone'))
define PrescriberFax:
  Coalesce(ContactValue("SigningPractitionerRole".telecom, 'fax'), ContactValue("OrderingProvider".telecom, 'fax'))
define PrescriberEmail:
  Coalesce(ContactValue("SigningPractitionerRole".telecom, 'email'), ContactValue("OrderingProvider".telecom, 'email'))

// Section 1: healthcare setting
define "SettingOrganization":
  First([Organization] organization
    where MatchesReference("SigningPractitionerRole".organization.reference.value, 'Organization', organization.id.value))
define "SettingLocation":
  First([Location] location
    where exists ("SigningPractitionerRole".location locationReference
      where MatchesReference(locationReference.reference.value, 'Location', location.id.value)))
define SettingName: Coalesce("SettingOrganization".name.value, "SettingLocation".name.value)
define SettingDEA: DeaIdentifier("SettingOrganization".identifier).value.value
define "SettingAddress":
  Coalesce("SettingLocation".address, First("SettingOrganization".address), First("OrderingProvider".address))
define SettingAddressLine1: "SettingAddress".line[0].value
define SettingAddressLine2: "SettingAddress".line[1].value
define SettingCity: "SettingAddress".city.value
define SettingState: "SettingAddress".state.value
define SettingZip: "SettingAddress".postalCode.value
define SettingPhone:
  Coalesce(ContactValue("SettingLocation".telecom, 'phone'), ContactValue("SettingOrganization".telecom, 'phone'))
define SettingFax:
  Coalesce(ContactValue("SettingLocation".telecom, 'fax'), ContactValue("SettingOrganization".telecom, 'fax'))

// Signatures
define SignatureDate: Today()
