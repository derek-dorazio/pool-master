import { updatePlatformRatingProfile, type UpdatePlatformRatingProfileData } from '@/lib/api';
import { throwApiError } from '@/lib/errors';
import { getLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { QueryKeys } from '@/lib/query-keys';

const logger = getLogger().child({ feature: 'root-admin-rating-profiles' });

/** Saves a rating profile's numbers (#2028); a refusal is logged and shown in the dialog. */
export function useUpdatePlatformRatingProfile({ profileId, onSuccess }: { profileId: string; onSuccess?: () => void }) {
  return useInvalidatingMutation({
    mutationFn: async (body: UpdatePlatformRatingProfileData['body']) => {
      const response = await updatePlatformRatingProfile({ path: { profileId }, body });
      if (!response.data?.platformRatingProfile) {
        throwApiError(response.error, 'Rating profile response is missing data.');
      }
      return response.data.platformRatingProfile;
    },
    invalidates: [QueryKeys.rootAdmin.platformRatingProfiles],
    onSuccess,
    onError: (error) => {
      logger.warn({ action: 'ratingProfile.update.failed', data: { profileId }, err: error }, 'Rating profile numbers were refused');
    },
  });
}
