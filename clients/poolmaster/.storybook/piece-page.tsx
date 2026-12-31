import { ArgTypes, Description, Subtitle, Title, useOf } from '@storybook/addon-docs/blocks';
import { notWhenLine, type StoryModule } from './inventory';

/**
 * A piece's own page in the gallery: its inventory entry in words, then its options with their
 * defaults, read from the comments on the piece's own props. Its looks are the stories listed under it in the
 * sidebar, each drawn alone at a phone or desktop width, so this page draws none of them again.
 */
export function PiecePage() {
  const { preparedMeta } = useOf('meta', ['meta']);
  const entries = (preparedMeta.parameters as NonNullable<NonNullable<StoryModule['default']>['parameters']>).inventory ?? [];
  return (
    <>
      <Title />
      <Subtitle />
      <Description />
      {entries.map((entry) => {
        const name = Object.keys(entry.piece)[0] ?? '';
        const piece = entry.piece[name] ?? {};
        // One entry read alone: the names it points at are checked when the whole inventory is built.
        const named = (piece: Readonly<Record<string, object>>) => Object.keys(piece)[0] ?? '';
        return (
          <section key={name}>
            <h3>{name}: {entry.kind}</h3>
            <p>{entry.job}</p>
            <p><strong>Use it when</strong> {entry.useWhen}</p>
            <p><strong>Not when</strong></p>
            <ul>
              {entry.notWhen.map((not) => <li key={not.when}>{notWhenLine({ when: not.when, use: named(not.use) })}</li>)}
            </ul>
            {entry.builtFrom === undefined ? null : <p><strong>Built from</strong> {entry.builtFrom.map(named).join(', ')}</p>}
            {/* The options come from the comments on the piece's own props; a hook or a helper has none to list. */}
            {'__docgenInfo' in piece ? <><h4>Options</h4><ArgTypes of={piece} /></> : null}
          </section>
        );
      })}
    </>
  );
}

