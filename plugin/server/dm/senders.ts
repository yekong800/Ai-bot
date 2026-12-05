/**
 * Who is talking to a bot-driven agent right now. A bot's agent can be shared by several chats, so the
 * 私信 tools check this before sending as someone: only that person themself may ask.
 */
const current = new Map<string, { senderId: string; senderName: string }>();

export function setTurnSender(agentId: string, sender: { senderId: string; senderName: string } | null) {
  if (sender) current.set(agentId, sender);
  else current.delete(agentId);
}

export function turnSender(agentId: string) {
  return current.get(agentId) ?? null;
}
