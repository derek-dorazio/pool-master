import { apiSaveOnPress, type ApiSaveOnPress, type WriteRequest } from "@/lib/api-writes";

/**
 * A send for a gallery story, which has no API: it answers by a timer, or refuses when `answer`
 * throws, so a story can show a write on its way, saved and refused.
 */
export function answerAfter<TRequest, TAnswer>(milliseconds: number, answer: (request: TRequest) => TAnswer): (request: TRequest) => Promise<TAnswer> {
  return (request) => new Promise((resolve, reject) => {
    setTimeout(() => {
      try {
        resolve(answer(request));
      } catch (refusal) {
        reject(refusal instanceof Error ? refusal : new Error(String(refusal)));
      }
    }, milliseconds);
  });
}

/**
 * A save on a press for a gallery story: it stands in for a feature's write definition, sends
 * with the story's own `send` and fills no read, since the story itself holds what the answer says.
 */
export function gallerySaveOnPress<TAnswer, TRequest extends WriteRequest>(
  send: (request: TRequest) => Promise<TAnswer>,
  words: { action: string; refused: string },
): ApiSaveOnPress<TAnswer, TRequest> {
  return apiSaveOnPress<TAnswer, TRequest>(() => ({ mutationFn: send }), {
    caches: () => [],
    invalidates: () => [],
    log: { feature: "gallery", action: words.action },
    refused: { fallback: words.refused },
    toastWhen: () => null,
  });
}
