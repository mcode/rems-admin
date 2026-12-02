import type { RemsCase, Requirement } from '../fhir/models';

export function getDispensingRequirementStatuses(
  requirements: readonly Requirement[],
  caseRequirements: RemsCase['metRequirements'],
  matches?: (requirement: Requirement, entry: RemsCase['metRequirements'][number]) => boolean
) {
  return requirements
    .filter(requirement => requirement.requiredToDispense === true)
    .map(requirement => {
      const entry = caseRequirements?.find(
        entry =>
          entry?.requirementName === requirement.name && (!matches || matches(requirement, entry))
      );
      return { requirement, completed: entry?.completed === true };
    });
}
