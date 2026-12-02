import type { Identifier } from 'fhir/r4';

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
