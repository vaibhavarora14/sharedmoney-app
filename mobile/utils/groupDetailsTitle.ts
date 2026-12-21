/**
 * Group screen app bar title: the group name on the group page, or the name
 * of the sub-page (People, Group settings) while one is open.
 */
export function groupDetailsTitle(input: {
  showMembers: boolean;
  showSettings?: boolean;
  group: { name: string; kind?: string | null };
}): string {
  if (input.showMembers) return "People";
  if (input.showSettings) return "Group settings";
  return input.group.kind === "direct" ? `Direct · ${input.group.name}` : input.group.name;
}
