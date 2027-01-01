import type { Decorator } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider, type QueryKey } from '@tanstack/react-query';
import { useState } from 'react';

/** One read's answer, ready in the cache: its generated query key, and the sample answer the API would send. */
export type GalleryAnswer = readonly [key: QueryKey, answer: unknown];

/**
 * For a gallery story of a piece that makes its own read: the gallery has no API, so the answers
 * given are in the cache before the piece mounts and are never read again. A write pressed in such
 * a story is refused, as it is when the API cannot be reached.
 */
export function withAnswers(...answers: GalleryAnswer[]): Decorator {
  return function WithAnswers(Story) {
    const [client] = useState(() => {
      const seeded = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
      for (const [key, answer] of answers) seeded.setQueryData(key, answer);
      return seeded;
    });
    return <QueryClientProvider client={client}><Story /></QueryClientProvider>;
  };
}
