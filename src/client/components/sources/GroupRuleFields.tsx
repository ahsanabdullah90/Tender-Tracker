import { variantsOf } from '../../../shared/keywordVariants';
import { TokenInput } from './TokenInput';

/** The extra rule lists of a keyword group (MATCH-9), edited below its words in the group dialog. */
export type RuleListKey = 'always_keep_keywords' | 'required_keywords' | 'buyer_keywords';

export interface GroupRuleState {
  lists: Record<RuleListKey, string[]>;
  drafts: Record<RuleListKey, string>;
  useCommonIgnore: boolean;
}

export const emptyRuleState = (): GroupRuleState => ({
  lists: { always_keep_keywords: [], required_keywords: [], buyer_keywords: [] },
  drafts: { always_keep_keywords: '', required_keywords: '', buyer_keywords: '' },
  useCommonIgnore: false
});

const RULE_FIELDS: { key: RuleListKey; label: string; hint: string; tone?: 'accent' }[] = [
  {
    key: 'always_keep_keywords',
    label: 'Always keep (starred words)',
    hint: 'Work like the words above, and no ignore word can stop them.',
    tone: 'accent'
  },
  {
    key: 'required_keywords',
    label: 'Only together with',
    hint: 'Optional. When set, a tender must also mention one of these, for example school, college or university.'
  },
  {
    key: 'buyer_keywords',
    label: 'Buyers',
    hint: "Organizations looked for in the buyer's name only. Any tender from them matches."
  }
];

/** "upgrade also matches upgradation, upgrading", for each wanted word that has spelling variants. */
export function VariantHint({ words }: { words: string[] }) {
  const lines = words
    .map(w => ({ word: w, variants: variantsOf(w) }))
    .filter(l => l.variants.length > 0)
    .slice(0, 6);
  if (lines.length === 0) return null;
  return (
    <p className="text-xs text-ink-muted">
      {lines.map(l => `${l.word} also matches ${l.variants.join(', ')}`).join('; ')}. Words of a phrase may appear in
      any order when they sit close together.
    </p>
  );
}

export function GroupRuleFields({
  state,
  onChange
}: {
  state: GroupRuleState;
  onChange: (update: (prev: GroupRuleState) => GroupRuleState) => void;
}) {
  return (
    <div className="space-y-4">
      {RULE_FIELDS.map(field => (
        <TokenInput
          key={field.key}
          label={field.label}
          hint={field.hint}
          tone={field.tone}
          values={state.lists[field.key]}
          onChange={values => onChange(prev => ({ ...prev, lists: { ...prev.lists, [field.key]: values } }))}
          draft={state.drafts[field.key]}
          onDraftChange={draft => onChange(prev => ({ ...prev, drafts: { ...prev.drafts, [field.key]: draft } }))}
        />
      ))}
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={state.useCommonIgnore}
          onChange={e => {
            const useCommonIgnore = e.target.checked;
            onChange(prev => ({ ...prev, useCommonIgnore }));
          }}
        />
        Also use the common ignore list
      </label>
    </div>
  );
}
