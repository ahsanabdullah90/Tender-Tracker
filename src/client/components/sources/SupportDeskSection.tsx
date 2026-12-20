import { useEffect, useState } from 'react';
import { Button, FIELD_INPUT_CLASS } from '../../ui';
import { apiJson, apiMutate } from '../../utils/apiClient';
import { SUPPORT_CONTACT_MAX, type SupportDeskResponse } from '../../../shared/supportDesk';
import { DataSection, Field } from './shared';

/** Settings & data > General: who to contact when the app cannot fix a document problem itself (DR-6). */
export function SupportDeskSection({
  active = true,
  onMessage
}: {
  active?: boolean;
  onMessage: (msg: string) => void;
}) {
  const [contact, setContact] = useState('');
  const [saved, setSaved] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!active) return;
    apiJson<SupportDeskResponse>('/api/system/support-desk')
      .then(res => {
        if (typeof res?.contact === 'string') {
          setContact(res.contact);
          setSaved(res.contact);
        }
      })
      .catch(() => {
        /* the field simply stays empty */
      });
  }, [active]);

  const save = async () => {
    setSaving(true);
    try {
      const res = await apiMutate<{ contact: string }>('/api/system/support-desk', 'PUT', { contact });
      setContact(res.contact);
      setSaved(res.contact);
      onMessage(res.contact ? 'Support Desk contact saved.' : 'Support Desk contact cleared.');
    } catch {
      onMessage('Could not save the Support Desk contact.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <DataSection
      title="Support Desk"
      description="When the app cannot fix a document problem by itself, it tells you to contact the Support Desk and shows this contact. The problem report you copy or save holds no passwords, keys or documents."
    >
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-64 flex-1">
          <Field label="Support Desk contact" hint="For example a name, phone number or e-mail address.">
            <input
              type="text"
              value={contact}
              maxLength={SUPPORT_CONTACT_MAX}
              onChange={e => setContact(e.target.value)}
              className={FIELD_INPUT_CLASS}
            />
          </Field>
        </div>
        <Button size="sm" disabled={saving || contact.trim() === saved} onClick={() => void save()}>
          Save contact
        </Button>
      </div>
    </DataSection>
  );
}
