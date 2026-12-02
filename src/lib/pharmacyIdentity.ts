import type { Identifier } from 'fhir/r4';

// Only Fabhalta requests an NPI on the enrollment form. Other drugs use the pharmacy resource.
export const FABHALTA_PHARMACY_ENROLLMENT_FORM = 'FabhaltaPharmacyEnrollmentForm';
export const FABHALTA_PHARMACY_NPI_ITEM = '1.3.7';

export interface PharmacyIdentity {
  reference: string;
  npis: readonly string[];
}

const NPI_SYSTEM = 'http://hl7.org/fhir/sid/us-npi';

export function normalizeNpi(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  const npi = value.trim();
  if (/^\d{10}$/.test(npi)) return npi;
}

export function getPharmacyNpis(identifiers: readonly Identifier[] = []): string[] {
  if (!Array.isArray(identifiers)) return [];
  return identifiers.flatMap(identifier => {
    const npi = identifier?.system === NPI_SYSTEM ? normalizeNpi(identifier.value) : undefined;
    return npi ? [npi] : [];
  });
}

export function normalizePharmacyReference(reference = '') {
  const pharmacy = reference.match(
    /(?:^|\/)(HealthcareService|Organization)\/([A-Za-z0-9.-]+)(?:\/_history\/[A-Za-z0-9.-]+)?$/
  );
  return pharmacy ? `${pharmacy[1]}/${pharmacy[2]}` : reference;
}

export function casePharmacyEnrollmentId(caseId: string): string {
  return `urn:rems:case:${caseId}:pharmacy`;
}

export function isCasePharmacyEnrollment(reference?: string): boolean {
  return reference?.startsWith('urn:rems:case:') ?? false;
}

export function matchesPharmacyEnrollment(
  enrollment: { stakeholderId?: string; pharmacyNpi?: string },
  pharmacy: PharmacyIdentity
): boolean {
  return (
    (!!pharmacy.reference &&
      normalizePharmacyReference(enrollment.stakeholderId) ===
        normalizePharmacyReference(pharmacy.reference)) ||
    (!!enrollment.pharmacyNpi && pharmacy.npis.includes(enrollment.pharmacyNpi))
  );
}
