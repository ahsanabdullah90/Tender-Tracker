import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CompaniesPanel } from '../../src/client/components/sources/vault/VaultListPanels.js';
import type { CompanyProfile } from '../../src/shared/types.js';

const company = (id: string, role: 'own_primary' | 'jv_partner') =>
  ({ id, legal_name: `${id} Ltd`, short_name: id, firm_role: role, registrations: [] }) as unknown as CompanyProfile;

const props = {
  selectedCompanyId: '',
  busyDeleteId: null,
  onAdd: () => {},
  onSelect: () => {},
  onEdit: () => {},
  onDelete: () => {}
};

/** P-4b: a JV partner can also be used in another profile; an own firm cannot. */
describe('Also use in <profile> (P-4b)', () => {
  it('offers the button only for a JV partner when another profile exists', async () => {
    const onShare = vi.fn();
    render(
      <CompaniesPanel
        {...props}
        companies={[company('Alpha', 'own_primary'), company('Partner', 'jv_partner')]}
        otherProfiles={[{ id: 'profile-2', name: 'Second' }]}
        onShare={onShare}
      />
    );
    const buttons = screen.getAllByRole('button', { name: 'Also use in Second' });
    expect(buttons).toHaveLength(1);
    await userEvent.setup().click(buttons[0]);
    expect(onShare).toHaveBeenCalledWith(expect.objectContaining({ id: 'Partner' }), 'profile-2');
  });

  it('shows nothing extra with one profile', () => {
    render(<CompaniesPanel {...props} companies={[company('Partner', 'jv_partner')]} onShare={() => {}} />);
    expect(screen.queryByRole('button', { name: /Also use in/ })).toBeNull();
  });
});
