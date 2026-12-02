import type { RemsCase, Requirement } from '../fhir/models';

export function getDispensingRequirementStatuses(
  requirements: readonly Requirement[],
  caseRequirements: RemsCase['metRequirements']
) {
  return requirements
    .filter(requirement => requirement.requiredToDispense === true)
    .map(requirement => {
      const entry = caseRequirements?.find(entry => entry.requirementName === requirement.name);
      return { requirement, completed: entry?.completed === true };
    });
}
