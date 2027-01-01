import type { SubmitEvent } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useForm } from 'react-hook-form';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from './errors';
import type { WriteAction, WriteOutcome } from './api-writes';
import { formPageSave } from './form-page-save';

type Values = { name: string };
type Request = { path: { id: string }; body: Values };
type Answer = { league: Values };

const requestOf = (values: Values): Request => ({ path: { id: 'league-1' }, body: values });

function save(overrides: Partial<WriteAction<Answer, Request>> = {}, outcome: WriteOutcome<Answer> = { saved: false, error: new Error('refused'), refusal: 'refused' }) {
  return { error: null, refusal: null, isPending: false, reset: vi.fn(), run: vi.fn<(request: Request) => Promise<WriteOutcome<Answer>>>().mockResolvedValue(outcome), ...overrides };
}

function submitEvent(): SubmitEvent<HTMLFormElement> {
  const form = document.createElement('form');
  return {
    nativeEvent: new SubmitEvent('submit', { cancelable: true }),
    currentTarget: form,
    target: form,
    submitter: null,
    bubbles: true,
    cancelable: true,
    defaultPrevented: false,
    eventPhase: 0,
    isTrusted: false,
    timeStamp: 0,
    type: 'submit',
    preventDefault: vi.fn(),
    isDefaultPrevented: () => false,
    stopPropagation: vi.fn(),
    isPropagationStopped: () => false,
    persist: vi.fn(),
  };
}

describe('formPageSave', () => {
  it('has no error to show and is not pending before any save', () => {
    const { result } = renderHook(() => useForm<Values>({ defaultValues: { name: 'Big Dawgs' } }));

    const props = formPageSave(result.current, save(), { errorFallback: 'We could not save the league.', request: requestOf });

    expect(props.errorMessage).toBeNull();
    expect(props.isPending).toBe(false);
    expect(props.isSubmitDisabled).toBe(false);
  });

  it('sends the request built from the form\'s values on submit', async () => {
    const { result } = renderHook(() => useForm<Values>({ defaultValues: { name: 'Big Dawgs' } }));
    const action = save();

    formPageSave(result.current, action, { errorFallback: 'x', request: requestOf }).onSubmit(submitEvent());

    await waitFor(() => expect(action.run).toHaveBeenCalledWith({ path: { id: 'league-1' }, body: { name: 'Big Dawgs' } }));
  });

  it('runs what the page does next with the answer once saved, and not after a refusal', async () => {
    const { result } = renderHook(() => useForm<Values>({ defaultValues: { name: 'Big Dawgs' } }));
    const then = vi.fn();
    const refused = save();
    formPageSave(result.current, refused, { errorFallback: 'x', request: requestOf, then }).onSubmit(submitEvent());
    await waitFor(() => expect(refused.run).toHaveBeenCalled());
    expect(then).not.toHaveBeenCalled();

    formPageSave(result.current, save({}, { saved: true, answer: { league: { name: 'Big Dawgs' } } }), { errorFallback: 'x', request: requestOf, then }).onSubmit(submitEvent());

    await waitFor(() => expect(then).toHaveBeenCalledWith({ league: { name: 'Big Dawgs' } }));
  });

  it('on a page that stays open, Save is off until a change, and after a save the form holds the answer\'s values with Save off again', async () => {
    const { result } = renderHook(() => {
      const form = useForm<Values>({ defaultValues: { name: 'Big Dawgs' } });
      // The API trims the name it was sent.
      const action = save({}, { saved: true, answer: { league: { name: 'Bigger Dawgs' } } });
      return { form, props: formPageSave(form, action, { errorFallback: 'x', request: requestOf, staysWith: (answer) => answer.league }) };
    });
    expect(result.current.props.isSubmitDisabled).toBe(true);

    act(() => result.current.form.setValue('name', ' Bigger Dawgs ', { shouldDirty: true }));
    await waitFor(() => expect(result.current.props.isSubmitDisabled).toBe(false));

    act(() => result.current.props.onSubmit(submitEvent()));

    await waitFor(() => expect(result.current.form.getValues('name')).toBe('Bigger Dawgs'));
    await waitFor(() => expect(result.current.props.isSubmitDisabled).toBe(true));
  });

  it('shows the server\'s reason for a failed save, and the fallback when it gives none', () => {
    const { result } = renderHook(() => useForm<Values>());
    const refused = new ApiError({ error: { code: 'LEAGUE_CODE_CONFLICT', kind: 'CONFLICT', message: 'That league name is taken.' } });

    expect(formPageSave(result.current, save({ error: refused }), { errorFallback: 'We could not save the league.', request: requestOf }).errorMessage)
      .toBe('That league code is already taken.');
    expect(formPageSave(result.current, save({ error: new ApiError(undefined) }), { errorFallback: 'We could not save the league.', request: requestOf }).errorMessage)
      .toBe('We could not save the league.');
  });

  it('passes the save\'s pending state through', () => {
    const { result } = renderHook(() => useForm<Values>());
    expect(formPageSave(result.current, save({ isPending: true }), { errorFallback: 'x', request: requestOf }).isPending).toBe(true);
  });
});
