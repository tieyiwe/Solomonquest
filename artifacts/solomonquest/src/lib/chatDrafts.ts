/**
 * Unsent chat messages, per conversation, in this tab's memory. They leave
 * with the person: signing out doesn't reload the page, and the next person
 * to sign in on the same computer used to find the previous person's unsent
 * words in the box of every conversation they share (General).
 */
export const chatDrafts = new Map<string, string>();

export function clearChatDrafts(): void {
  chatDrafts.clear();
}
