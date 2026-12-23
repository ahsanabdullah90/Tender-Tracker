/** Plain-words messages the Proposal Studio shows after generating or promoting a draft. */

export function generatedMessage(
  draft: { version: number; title: string },
  reusedBlocks: Array<{ title: string }> = []
): string {
  const reused = reusedBlocks.length > 0 ? ` Reused approved text: ${reusedBlocks.map(b => b.title).join(', ')}.` : '';
  return `Generated v${draft.version} of "${draft.title}".${reused}`;
}

/** `block` when the section went to the approved text library (S4), `card` when it went to a Vault card. */
export function promotedMessage(res: { card?: { title: string }; block?: { title: string } }): string {
  return res.block
    ? `Saved "${res.block.title}" to the approved text library (not approved yet). Read it and approve it in Sources → Firm Vault.`
    : `Promoted "${res.card?.title}" to Firm Vault (unverified). Review and verify in Sources → Firm Vault.`;
}
