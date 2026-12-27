/** The pages a merge changes, for whoever has one drawn again. */
export function mergedGroupPaths(groupId: string): readonly string[] {
  return [
    `/groups/${groupId}`,
    `/groups/${groupId}/members`,
    `/groups/${groupId}/activity`,
    "/notifications",
    "/dashboard",
  ];
}
