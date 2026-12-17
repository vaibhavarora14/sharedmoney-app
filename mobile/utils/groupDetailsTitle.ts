/**
 * Group screen app bar title. "History" stays as it is everywhere except the
 * people_home Activity tab, which asks for the group name so a row tap keeps
 * its context.
 */
export function groupDetailsTitle(input: {
  showMembers: boolean;
  listMode: "transactions" | "activity";
  historyTitleShowsGroup?: boolean;
  group: { name: string; kind?: string | null };
}): string {
  if (input.showMembers) return "People";
  const groupTitle = input.group.kind === "direct" ? `Direct · ${input.group.name}` : input.group.name;
  if (input.listMode === "activity") return input.historyTitleShowsGroup ? groupTitle : "History";
  return groupTitle;
}
