import { useState } from 'react';
import { DISPLAY_SIZES, type DisplaySize, readDisplaySize, setDisplaySize } from '../../displaySize';
import { DataSection } from './shared';

/** Settings & Data → Appearance: the Display size preference (Compact / Default / Large / Extra large). */
export function AppearanceSection() {
  const [size, setSize] = useState<DisplaySize>(readDisplaySize);

  const choose = (next: DisplaySize) => {
    setDisplaySize(next);
    setSize(next);
  };

  return (
    <DataSection
      title="Appearance"
      description="Display size scales all text and controls. Saved in this browser only."
    >
      <fieldset>
        <legend className="mb-2 text-xs font-semibold text-ink-muted">Display size</legend>
        <div className="inline-grid grid-cols-2 sm:grid-cols-4 gap-0.5 rounded-lg bg-surface-2 p-0.5">
          {DISPLAY_SIZES.map(opt => {
            const on = size === opt.id;
            return (
              <label
                key={opt.id}
                title={opt.hint}
                className={`flex cursor-pointer items-center justify-center rounded-md px-4 py-1.5 text-sm font-semibold has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent ${
                  on ? 'bg-surface text-ink shadow-xs' : 'text-ink-muted hover:text-ink'
                }`}
              >
                <input
                  type="radio"
                  name="display-size"
                  value={opt.id}
                  checked={on}
                  onChange={() => choose(opt.id)}
                  className="sr-only"
                />
                {opt.label}
              </label>
            );
          })}
        </div>
      </fieldset>
    </DataSection>
  );
}
