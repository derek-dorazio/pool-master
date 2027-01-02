import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useForm, type DefaultValues, type FieldValues, type Resolver } from 'react-hook-form';
import { getSettingsGroupQueryKey, updateSettingsGroup, type GetSettingsGroupResponse, type SettingsGroup, type UpdateSettingsGroupData } from '@/lib/api';
import { ApiUnexpectedAnswerError, hasErrorCode } from '@/lib/errors';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { settingsReads } from './use-settings-groups';

/**
 * A save's body for one group. TypeScript cannot tie a generic group's key to its value across
 * the union of groups, so this is the one place the pair is asserted to match; `G` keeps every
 * caller's value checked against its own key.
 */
function saveBody<G extends SettingsGroup>(
  key: G['key'],
  value: G['value'],
  expectedUpdatedAt: string | null,
): UpdateSettingsGroupData['body'] {
  return { key, value, expectedUpdatedAt } as UpdateSettingsGroupData['body'];
}

/**
 * The form for one settings group (#450): the draft is taken from the group once, when the form
 * mounts, so a background refetch never overwrites an admin's edits. A save sends the
 * `updatedAt` the draft was taken from; when someone else saved first the server answers 409,
 * `conflicted` is set, and `loadLatest` fetches the newer version and starts the draft from it.
 */
export function useSettingsGroupForm<G extends SettingsGroup, V extends FieldValues>({
  group,
  resolver,
  toForm,
  toValue,
}: {
  group: G;
  resolver: Resolver<V>;
  toForm: (value: G['value']) => DefaultValues<V>;
  toValue: (values: V) => G['value'];
}) {
  const queryClient = useQueryClient();
  const { key } = group;
  const [baseUpdatedAt, setBaseUpdatedAt] = useState(group.updatedAt);
  const form = useForm<V>({ resolver, defaultValues: toForm(group.value) });

  const take = (taken: G) => {
    setBaseUpdatedAt(taken.updatedAt);
    form.reset(toForm(taken.value));
  };
  const isThisGroup = (candidate: SettingsGroup): candidate is G => candidate.key === key;

  const saveMutation = useInvalidatingMutation({
    mutationFn: async (values: V) => {
      const response = await updateSettingsGroup({ path: { key }, body: saveBody<G>(key, toValue(values), baseUpdatedAt) });
      // The API answers the group it was sent; this narrows the union to it.
      if (!isThisGroup(response.data)) throw new ApiUnexpectedAnswerError(response.response.status);
      return response.data;
    },
    onSuccess: take,
    invalidates: settingsReads(),
  });

  // A 409 refetches nothing (invalidation runs on success only), so `group` is still the version
  // that conflicted: read the group again and start the draft from it.
  async function loadLatest() {
    const groupKey = getSettingsGroupQueryKey({ path: { key } });
    await queryClient.refetchQueries({ queryKey: groupKey, exact: true });
    const answer = queryClient.getQueryData<GetSettingsGroupResponse>(groupKey);
    const latest = answer !== undefined && isThisGroup(answer) ? answer : undefined;
    if (!latest) {
      return;
    }
    take(latest);
    saveMutation.reset();
  }

  return {
    conflicted: hasErrorCode(saveMutation.error, 'SETTINGS_CONFLICT'),
    form,
    loadLatest,
    saveMutation,
    submit: form.handleSubmit((values) => saveMutation.mutate(values)),
  };
}
