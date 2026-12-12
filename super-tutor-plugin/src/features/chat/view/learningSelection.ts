export function restoreTopic(
  state: unknown,
  profile: string,
  session: string | null,
  topics: readonly string[],
): string {
  if (!session || !state || typeof state !== 'object' || !('version' in state)
    || state.version !== 1 || !('selection' in state)) return '';
  const selection = state.selection;
  if (!selection || typeof selection !== 'object'
    || !('session' in selection) || selection.session !== session
    || !('profile' in selection) || selection.profile !== profile
    || !('topic' in selection) || typeof selection.topic !== 'string') return '';
  return topics.includes(selection.topic) ? selection.topic : '';
}
