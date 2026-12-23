import { Chip } from '../../../ui';
import { useProfiles } from './ProfileProvider';

/**
 * "Also in <profile>" (P-3, R-0 section 5): a small tag on a tender that another profile also works on. Nothing else
 * crosses between profiles. It renders nothing with one profile, or for a tender no other profile holds.
 */
export function AlsoInTag({ tenderId, className = '' }: { tenderId: string; className?: string }) {
  const { alsoIn } = useProfiles();
  const names = alsoIn[tenderId];
  if (!names || names.length === 0) return null;
  return (
    <span className={className} data-testid="also-in-tag">
      <Chip tone="neutral">Also in {names.join(', ')}</Chip>
    </span>
  );
}
