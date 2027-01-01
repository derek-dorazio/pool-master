import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { usePlatformChampionshipProfilesQuery, usePlatformPointsProfilesQuery, usePlatformPricingProfilesQuery, usePlatformRatingProfilesQuery, usePlatformTierProfilesQuery } from './use-profiles';

const listPlatformTierProfilesMock = vi.fn();
const listPlatformPricingProfilesMock = vi.fn();
const listPlatformRatingProfilesMock = vi.fn();
const listPlatformPointsProfilesMock = vi.fn();
const listPlatformChampionshipProfilesMock = vi.fn();
bindApiMocks({
  listPlatformPointsProfiles: listPlatformPointsProfilesMock,
  listPlatformChampionshipProfiles: listPlatformChampionshipProfilesMock,
  listPlatformTierProfiles: listPlatformTierProfilesMock, listPlatformPricingProfiles: listPlatformPricingProfilesMock, listPlatformRatingProfiles: listPlatformRatingProfilesMock });

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
}

const refusal = { error: { error: { code: 'ROOT_ADMIN_ACCESS_REQUIRED', kind: 'NO_ACCESS', message: 'Root admins only.' } }, status: 403 };

describe('the platform profile reads', () => {
  it('fails the tier profiles read when the API refuses it', async () => {
    listPlatformTierProfilesMock.mockResolvedValue(refusal);

    const { result } = renderHook(() => usePlatformTierProfilesQuery(), { wrapper });

    await waitFor(() => expect(result.current.isError).toBe(true));
  });

  it('fails the pricing profiles read when the API refuses it', async () => {
    listPlatformPricingProfilesMock.mockResolvedValue(refusal);

    const { result } = renderHook(() => usePlatformPricingProfilesQuery(), { wrapper });

    await waitFor(() => expect(result.current.isError).toBe(true));
  });

  it('fails the rating profiles read when the API refuses it', async () => {
    listPlatformRatingProfilesMock.mockResolvedValue(refusal);

    const { result } = renderHook(() => usePlatformRatingProfilesQuery(), { wrapper });

    await waitFor(() => expect(result.current.isError).toBe(true));
  });

  it('fails the points profiles read when the API refuses it', async () => {
    listPlatformPointsProfilesMock.mockResolvedValue(refusal);

    const { result } = renderHook(() => usePlatformPointsProfilesQuery(), { wrapper });

    await waitFor(() => expect(result.current.isError).toBe(true));
  });

  it('fails the championship profiles read when the API refuses it', async () => {
    listPlatformChampionshipProfilesMock.mockResolvedValue(refusal);

    const { result } = renderHook(() => usePlatformChampionshipProfilesQuery(), { wrapper });

    await waitFor(() => expect(result.current.isError).toBe(true));
  });
});
