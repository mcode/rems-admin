library SpravatoPatientMonitoringPrepopulation version '0.1.0'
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

define "PatientName":
  Coalesce(First(Patient.name name where name.use.value = 'official'), First(Patient.name))

define FirstName: "PatientName".given[0].value

define MiddleInitial: Substring("PatientName".given[1].value, 0, 1)

define LastName: "PatientName".family.value

define Birthdate: Patient.birthDate.value

define Sex:
  case Patient.gender.value
    when 'male' then 'Male'
    when 'female' then 'Female'
    when 'other' then 'Other'
    else null
  end

define "OtherActiveMedicationNames":
  [MedicationRequest] request
    where request.status.value = 'active'
      and request.id.value != medication_request.id.value
    return CodeText(request.medication as FHIR.CodeableConcept)

define ConcomitantMedications: Combine("OtherActiveMedicationNames", '; ')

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

define PrescriberPhone:
  Coalesce(ContactValue("SigningPractitionerRole".telecom, 'phone'), ContactValue("OrderingProvider".telecom, 'phone'))

define PrescriberEmail:
  Coalesce(ContactValue("SigningPractitionerRole".telecom, 'email'), ContactValue("OrderingProvider".telecom, 'email'))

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

define SettingDEA: DeaIdentifier("SettingOrganization".identifier).value.value

// Section 4: monitoring provider (defaults to the signing practitioner)
define MonitoringProviderFirstName: PrescriberFirstName
define MonitoringProviderLastName: PrescriberLastName
define MonitoringProviderPhone: PrescriberPhone
define MonitoringProviderEmail: PrescriberEmail

// Section 6: treatment session
define TreatmentDate: Today()
define "OrderedDoseMg":
  First(medication_request.dosageInstruction).doseAndRate[0].dose as FHIR.Quantity
define DoseAdministered:
  if "OrderedDoseMg".unit.value = 'mg' and "OrderedDoseMg".value.value = 56 then '56 mg'
  else if "OrderedDoseMg".unit.value = 'mg' and "OrderedDoseMg".value.value = 84 then '84 mg'
  else null
