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
