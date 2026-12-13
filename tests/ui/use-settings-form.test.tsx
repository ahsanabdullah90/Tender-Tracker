import { describe, it, expect, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useSettingsForm } from '../../src/client/components/sources/useSettingsForm';

/* CL-8: the shared draft / dirty / save cycle behind the Settings sections. */
describe('useSettingsForm', () => {
  const setup = (save = vi.fn().mockResolvedValue(undefined)) => {
    const onMessage = vi.fn();
    const onReload = vi.fn().mockResolvedValue(undefined);
    const onDirtyChange = vi.fn();
    const hook = renderHook(() =>
      useSettingsForm({
        saved: { perDay: 30 },
        validate: f => (f.perDay > 500 ? 'Too many.' : null),
        save,
        successMessage: 'Saved.',
        failureMessage: 'Could not save.',
        onMessage,
        onReload,
        onDirtyChange
      })
    );
    return { hook, save, onMessage, onReload, onDirtyChange };
  };

  it('is dirty only while a field differs from the saved value', () => {
    const { hook, onDirtyChange } = setup();
    expect(hook.result.current.dirty).toBe(false);
    act(() => hook.result.current.set(f => ({ ...f, perDay: 40 })));
    expect(hook.result.current.dirty).toBe(true);
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    act(() => hook.result.current.set(f => ({ ...f, perDay: 30 })));
    expect(hook.result.current.dirty).toBe(false);
  });

  it('shows the validation message instead of saving', async () => {
    const { hook, save, onMessage } = setup();
    act(() => hook.result.current.set(f => ({ ...f, perDay: 900 })));
    await act(() => hook.result.current.submit());
    expect(save).not.toHaveBeenCalled();
    expect(onMessage).toHaveBeenCalledWith('Too many.');
  });

  it('saves, reports, reloads and clears the draft', async () => {
    const { hook, save, onMessage, onReload } = setup();
    act(() => hook.result.current.set(f => ({ ...f, perDay: 40 })));
    await act(() => hook.result.current.submit());
    expect(save).toHaveBeenCalledWith({ perDay: 40 });
    expect(onMessage).toHaveBeenCalledWith('Saved.');
    expect(onReload).toHaveBeenCalled();
    expect(hook.result.current.form).toEqual({ perDay: 30 });
  });

  it("passes the server's error message through", async () => {
    const { hook, onMessage } = setup(vi.fn().mockRejectedValue(new Error('perDay must be at most 500')));
    act(() => hook.result.current.set(f => ({ ...f, perDay: 40 })));
    await act(() => hook.result.current.submit());
    expect(onMessage).toHaveBeenCalledWith('perDay must be at most 500');
    expect(hook.result.current.dirty).toBe(true);
  });

  it('keeps an edit made while a save is in flight (A4-5)', async () => {
    let finish!: () => void;
    const save = vi.fn(() => new Promise<void>(res => (finish = res)));
    const { hook } = setup(save);
    act(() => hook.result.current.set(f => ({ ...f, perDay: 40 })));
    let pending!: Promise<void>;
    act(() => {
      pending = hook.result.current.submit();
    });
    expect(hook.result.current.disabled).toBe(true);
    act(() => hook.result.current.set(f => ({ ...f, perDay: 55 })));
    await act(async () => {
      finish();
      await pending;
    });
    expect(hook.result.current.form).toEqual({ perDay: 55 });
  });

  it('never saves while the stored values have not loaded (A4-5)', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const hook = renderHook(() =>
      useSettingsForm({
        saved: { perDay: 30 },
        enabled: false,
        save,
        successMessage: 'Saved.',
        failureMessage: 'Could not save.',
        onMessage: vi.fn(),
        onReload: vi.fn().mockResolvedValue(undefined)
      })
    );
    expect(hook.result.current.disabled).toBe(true);
    act(() => hook.result.current.set(f => ({ ...f, perDay: 40 })));
    await act(() => hook.result.current.submit());
    expect(save).not.toHaveBeenCalled();
  });
});
