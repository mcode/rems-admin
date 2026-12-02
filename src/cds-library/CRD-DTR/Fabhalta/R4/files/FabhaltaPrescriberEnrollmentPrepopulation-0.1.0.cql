library FabhaltaPrescriberEnrollmentPrepopulation version '0.1.0'
using FHIR version '4.0.0'
include FHIRHelpers version '4.0.0' called FHIRHelpers

parameter medication_request MedicationRequest

context Patient

define function MatchesReference(reference String, resourceType String, id String):
  reference = resourceType + '/' + id or EndsWith(reference, '/' + resourceType + '/' + id)

define function ContactValue(contacts List<FHIR.ContactPoint>, contactSystem String):
  First(contacts contact where contact.system.value = contactSystem).value.value

define "SigningProviderReference": medication_request.requester.reference.value

define "RequestedPractitionerRole":
  First([PractitionerRole] role
    where MatchesReference("SigningProviderReference", 'PractitionerRole', role.id.value))

define "OrderingProvider":
  First(
    [Practitioner] practitioner
      where MatchesReference(Coalesce("RequestedPractitionerRole".practitioner.reference.value, "SigningProviderReference"),
        'Practitioner', practitioner.id.value)
  )

define "SigningPractitionerRole":
  Coalesce(
    "RequestedPractitionerRole",
    First([PractitionerRole] role
      where MatchesReference(role.practitioner.reference.value, 'Practitioner', "OrderingProvider".id.value))
  )

define "PrescriberName":
  Coalesce(
    First("OrderingProvider".name providerName where providerName.use.value = 'official'),
    First("OrderingProvider".name)
  )

define FirstName: "PrescriberName".given[0].value
define MiddleInitial: Substring("PrescriberName".given[1].value, 0, 1)
define LastName: "PrescriberName".family.value
define NPI:
  First("OrderingProvider".identifier identifier where identifier.system.value = 'http://hl7.org/fhir/sid/us-npi').value.value

define "PracticeOrganization":
  First(
    [Organization] organization
      where MatchesReference("SigningPractitionerRole".organization.reference.value, 'Organization', organization.id.value)
  )

define "PracticeLocation":
  First(
    [Location] location
      where exists (
        "SigningPractitionerRole".location locationReference
          where MatchesReference(locationReference.reference.value, 'Location', location.id.value)
      )
  )

define OrgName: Coalesce("PracticeOrganization".name.value, "PracticeLocation".name.value)
define "OfficeAddress":
  Coalesce("PracticeLocation".address, First("PracticeOrganization".address),
    First("OrderingProvider".address address where address.use.value = 'work'))
define AddressLine1: "OfficeAddress".line[0].value
define AddressLine2: "OfficeAddress".line[1].value
define City: "OfficeAddress".city.value
define State: "OfficeAddress".state.value
define Zip: "OfficeAddress".postalCode.value
define Email: Coalesce(ContactValue("SigningPractitionerRole".telecom, 'email'), ContactValue("OrderingProvider".telecom, 'email'),
  ContactValue("PracticeOrganization".telecom, 'email'))
define Phone: Coalesce(ContactValue("SigningPractitionerRole".telecom, 'phone'), ContactValue("PracticeLocation".telecom, 'phone'),
  ContactValue("OrderingProvider".telecom, 'phone'), ContactValue("PracticeOrganization".telecom, 'phone'))
define Fax: Coalesce(ContactValue("SigningPractitionerRole".telecom, 'fax'), ContactValue("PracticeLocation".telecom, 'fax'),
  ContactValue("OrderingProvider".telecom, 'fax'), ContactValue("PracticeOrganization".telecom, 'fax'))

define Today: Today()
