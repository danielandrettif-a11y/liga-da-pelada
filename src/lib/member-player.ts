/** Overlay group-specific participation on the shared player identity. */
export function playerInMembership(member: any): any {
  const player = Array.isArray(member?.players) ? member.players[0] : member?.players;
  return player ? { ...player, member_category: member.member_category ?? player.member_category, is_selectable: member.is_selectable ?? player.is_selectable } : null;
}
