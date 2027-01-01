import assert from 'node:assert/strict';
import test from 'node:test';
import { generatedCalls, importsOf, modulesByKey, narrowPages, pageEntryText, pageInventoryText, placesInMenu, resolveImport, usesOfPage } from '../clients/poolmaster/scripts/page-inventory.mjs';

/** A small app: one feature with two pages, the shared pieces, the api module and another feature. */
const FILES = new Map(Object.entries({
  'src/routes/page-modules.tsx': `
    import { FrontPage } from '@/features/pets/front-page';
    import { Wrapper } from '@/features/pets/wrapper';
    export const PAGE_MODULES = {
      front: () => Promise.resolve({ Component: FrontPage }),
      pets: () => import('@/features/pets/pets-page').then((module) => ({ Component: module.PetsPage })),
      pet: async () => {
        const { PetPage } = await import('@/features/pets/pet-page');
        return { element: <Wrapper><PetPage /></Wrapper> };
      },
    };`,
  'src/features/pets/front-page.tsx': `export function FrontPage() { return null; }`,
  'src/features/pets/wrapper.tsx': `import { Stack } from '@/features/shared/ui';\nexport function Wrapper() { return null; }`,
  'src/features/pets/pets-page.tsx': `
    import { useState } from 'react';
    import { ListPage, DataGrid, type Column } from '@/features/shared/ui';
    import type { Pet } from './pet-types';
    import { usePets } from './use-pets';
    import { PetCard } from './components/pet-card';
    import { ownerName } from '@/features/owners/owner-name';
    export function PetsPage() { return null; }`,
  'src/features/pets/pet-page.tsx': `import { FormPage } from '@/features/shared/ui';\nimport { renamePetMutation } from '@/lib/api';\nexport function PetPage() { return null; }`,
  'src/features/pets/pet-types.ts': `import { listVetsOptions } from '@/lib/api';\nexport type Pet = { id: string };`,
  'src/features/pets/use-pets.ts': `import { listPetsOptions, listPetsQueryKey, feedPetMutation, getPet, walkPet, client } from '@/lib/api';\nexport { petWords } from './pet-words';`,
  'src/features/pets/pet-words.ts': `import { Text } from '@/features/shared/ui/text';\nexport const petWords = 1;`,
  'src/features/pets/components/pet-card.tsx': `import { Tile } from '@/features/shared/ui';\nimport { PetFace } from './pet-face';\nexport function PetCard() { return null; }`,
  'src/features/pets/components/pet-face.tsx': `export function PetFace() { return null; }`,
  'src/features/owners/owner-name.ts': `import { listOwnersOptions } from '@/lib/api';\nimport { Chip } from '@/features/shared/ui';\nexport const ownerName = 1;`,
  'src/features/shared/ui/index.ts': `export * from './text';`,
  'src/features/shared/ui/text.tsx': `import { listThemesOptions } from '@/lib/api';\nexport function Text() { return null; }`,
  'src/lib/api.ts': `export const listPetsOptions = 1;`,
}));

const PLACES = {
  sharedFolder: 'src/features/shared/ui',
  pieces: new Map([['ListPage', 'Page templates'], ['FormPage', 'Page templates'], ['DataGrid', 'Tables'], ['Tile', 'Content']]),
  templateGroup: 'Page templates',
  apiFile: 'src/lib/api.ts',
  calls: generatedCalls(['listPetsOptions', 'listPetsQueryKey', 'getPetOptions', 'feedPetMutation', 'renamePetMutation', 'walkPetMutation', 'listOwnersOptions', 'listThemesOptions', 'listVetsOptions']),
  componentsFolder: 'components',
};

test('a file\'s imports leave out the ones that bring only types', () => {
  const found = importsOf('src/features/pets/pets-page.tsx', FILES.get('src/features/pets/pets-page.tsx'));
  assert.deepEqual(found.map((one) => one.specifier), ['react', '@/features/shared/ui', './use-pets', './components/pet-card', '@/features/owners/owner-name']);
  assert.deepEqual(found[1].names, ['ListPage', 'DataGrid']);
});

test('a re-export and a lazy import count as reaching for a module', () => {
  assert.deepEqual(importsOf('a.ts', `export { petWords } from './pet-words';\nconst later = () => import('./later');`), [
    { specifier: './pet-words', names: ['petWords'] },
    { specifier: './later', names: ['*'] },
  ]);
});

test('an import resolves to the app\'s own file, a folder\'s index included, and a package to nothing', () => {
  assert.equal(resolveImport('src/features/pets/pets-page.tsx', './use-pets', FILES), 'src/features/pets/use-pets.ts');
  assert.equal(resolveImport('src/features/pets/pets-page.tsx', '@/features/shared/ui', FILES), 'src/features/shared/ui/index.ts');
  assert.equal(resolveImport('src/features/pets/pets-page.tsx', 'react', FILES), null);
});

test('the modules table gives each page key its module and the export asked of it', () => {
  const byKey = modulesByKey('src/routes/page-modules.tsx', FILES.get('src/routes/page-modules.tsx'), 'PAGE_MODULES');
  assert.deepEqual(byKey.get('front'), [{ specifier: '@/features/pets/front-page', names: ['FrontPage'] }]);
  assert.deepEqual(byKey.get('pets'), [{ specifier: '@/features/pets/pets-page', names: ['PetsPage'] }]);
  assert.deepEqual(byKey.get('pet'), [
    { specifier: '@/features/pets/pet-page', names: ['PetPage'] },
    { specifier: '@/features/pets/wrapper', names: ['Wrapper'] },
  ]);
});

test('a table that is not in the file is said out loud', () => {
  assert.throws(() => modulesByKey('a.tsx', 'export const OTHER = {};', 'PAGE_MODULES'), /declares no table named PAGE_MODULES/);
});

test('a page\'s template, components, reads and writes are found through its own folder', () => {
  const uses = usesOfPage(['src/features/pets/pets-page.tsx'], FILES, PLACES);
  assert.deepEqual(uses.templates, ['ListPage']);
  // Text is imported by a file of the page's folder straight from the shared folder; Tile by its own component.
  assert.deepEqual(uses.components, ['DataGrid', 'Text', 'Tile']);
  assert.deepEqual(uses.featureComponents, ['PetCard (src/features/pets/components/pet-card.tsx)']);
  // A query key and the client are neither; a bare operation is the same call as its options or its write.
  assert.deepEqual(uses.reads, ['getPet', 'listPets']);
  assert.deepEqual(uses.writes, ['feedPet', 'walkPet']);
});

test('nothing is followed into another feature, into shared code, or through a type import', () => {
  const uses = usesOfPage(['src/features/pets/pets-page.tsx'], FILES, PLACES);
  // listOwnersOptions is another feature's, listThemesOptions a shared piece's, listVetsOptions behind a type import.
  assert.ok(!uses.reads.includes('listOwners'));
  assert.ok(!uses.reads.includes('listThemes'));
  assert.ok(!uses.reads.includes('listVets'));
  assert.ok(!uses.components.includes('Chip'));
});

test('a page made of two modules is walked from both', () => {
  const uses = usesOfPage(['src/features/pets/pet-page.tsx', 'src/features/pets/wrapper.tsx'], FILES, PLACES);
  assert.deepEqual(uses.templates, ['FormPage']);
  assert.deepEqual(uses.components, ['Stack']);
  assert.deepEqual(uses.writes, ['renamePet']);
});

const MENU = {
  name: 'menu',
  entries: [
    { page: 'pets', testId: 'a', alsoLitBy: ['newPet'], views: { label: 'l', items: [{ page: 'petsByAge', testId: 'b', otherwise: 'pets' }] } },
    { id: 'settings', heading: 'h', label: 'l', testId: 'c', items: [{ page: 'general', testId: 'd' }] },
  ],
  records: [{ pages: ['pet'], lights: 'pets', wayBack: () => null, views: [{ page: 'petHistory', testId: 'e' }] }],
  endLink: { opens: 'tools', name: 'n', testId: 'f' },
  exit: { opens: 'home', name: 'n', testId: 'g' },
};

test('a menu\'s places for a page are named: first row, second row, record, lit by, and the doors', () => {
  assert.deepEqual(placesInMenu(MENU, 'pets'), ['first row', 'second row under "pets", opened while "petsByAge" has no address yet']);
  assert.deepEqual(placesInMenu(MENU, 'newPet'), ['keeps "pets" lit']);
  assert.deepEqual(placesInMenu(MENU, 'petsByAge'), ['second row under "pets"']);
  assert.deepEqual(placesInMenu(MENU, 'general'), ['second row under "settings"']);
  assert.deepEqual(placesInMenu(MENU, 'pet'), ['a record\'s page, lighting "pets"']);
  assert.deepEqual(placesInMenu(MENU, 'petHistory'), ['a record\'s view under "pets"']);
  assert.deepEqual(placesInMenu(MENU, 'tools'), ['the link at the end of the bar']);
  assert.deepEqual(placesInMenu(MENU, 'home'), ['the way out']);
  assert.deepEqual(placesInMenu(MENU, 'nowhere'), []);
});

const PAGE = {
  key: 'pets',
  path: '/pets',
  guard: 'member',
  title: 'Pets',
  headOwnedByPage: false,
  modules: ['clients/poolmaster/src/features/pets/pets-page.tsx (PetsPage)'],
  uses: { templates: ['ListPage'], components: ['DataGrid'], featureComponents: [], reads: ['listPets'], writes: [] },
  menus: ['League: first row'],
};

test('a page with no purpose prints "no purpose yet", and an empty line prints "none"', () => {
  assert.equal(pageEntryText(PAGE), [
    'pets  /pets',
    '  Who may open it: member',
    '  Title: Pets',
    '  Description: none',
    '  Purpose: no purpose yet',
    '  Module: clients/poolmaster/src/features/pets/pets-page.tsx (PetsPage)',
    '  Template: ListPage',
    '  Components: DataGrid',
    '  Reads: listPets',
    '  Writes: none',
    '  Menus: League: first row',
  ].join('\n'));
});

test('a page\'s purpose, description, other names and feature components print when it has them', () => {
  const text = pageEntryText({
    ...PAGE,
    description: 'Every pet.',
    purpose: 'Lists a league\'s pets.',
    menuTitle: 'All',
    titleWhen: { fact: 'viewerHasNoPet', title: 'Get a pet' },
    headOwnedByPage: true,
    uses: { ...PAGE.uses, featureComponents: ['PetCard (src/features/pets/components/pet-card.tsx)'] },
  });
  assert.match(text, /Title: Pets; in a menu: All; when viewerHasNoPet: Get a pet \(the page writes its own tab title\)/);
  assert.match(text, /Description: Every pet\./);
  assert.match(text, /Purpose: Lists a league's pets\./);
  assert.match(text, /Feature components: PetCard \(src\/features\/pets\/components\/pet-card\.tsx\)/);
});

test('the inventory opens with its count, and a word narrows it by key, address, title or purpose', () => {
  const other = { ...PAGE, key: 'vets', path: '/vets', title: 'Vets', purpose: 'Where a pet is treated.' };
  assert.match(pageInventoryText([PAGE, other]), /^2 pages\n\npets {2}\/pets/);
  assert.match(pageInventoryText([PAGE]), /^1 page\n/);
  assert.deepEqual(narrowPages([PAGE, other], 'VETS').map((page) => page.key), ['vets']);
  assert.deepEqual(narrowPages([PAGE, other], 'treated').map((page) => page.key), ['vets']);
  assert.deepEqual(narrowPages([PAGE, other], 'pet').map((page) => page.key), ['pets', 'vets']);
});

test('a generated call is known by its options, its write and its bare operation, and a query key is not one', () => {
  const calls = generatedCalls(['listPetsOptions', 'listPetsQueryKey', 'feedPetMutation']);
  assert.deepEqual(calls.get('listPetsOptions'), { operation: 'listPets', kind: 'read' });
  assert.deepEqual(calls.get('listPets'), { operation: 'listPets', kind: 'read' });
  assert.deepEqual(calls.get('feedPet'), { operation: 'feedPet', kind: 'write' });
  assert.equal(calls.get('listPetsQueryKey'), undefined);
});
