import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { countTitledTiles } from './check-titled-tiles.mjs';

describe('check-titled-tiles (#1562)', () => {
  it('counts a Tile that holds its own Heading, Eyebrow, SectionTitle or h1 to h6 title', () => {
    assert.equal(countTitledTiles('<Tile><Heading level={3}>Caps</Heading><p>x</p></Tile>'), 1);
    assert.equal(countTitledTiles('<Tile><div><Eyebrow>User</Eyebrow></div></Tile>'), 1);
    assert.equal(countTitledTiles('<Tile padding="lg"><h2>Plans</h2></Tile>'), 1);
    assert.equal(countTitledTiles('<Tile><SectionTitle title="Caps" /></Tile>'), 1);
  });

  it('counts a PanelCard that holds its own title as a titled tile, since it is a Tile with the panel corner', () => {
    assert.equal(countTitledTiles('<PanelCard><Heading level={2}>Up next</Heading></PanelCard>'), 1);
    assert.equal(countTitledTiles('<PanelCard><Tile><Heading>Inner</Heading></Tile></PanelCard>'), 1);
  });

  it('leaves alone a PanelCard with a photo that holds the page level 1 title, but not a titled Tile inside it', () => {
    assert.equal(countTitledTiles('<PanelCard photo={{ src }}><Heading level={1}>Super Bowl</Heading></PanelCard>'), 0);
    assert.equal(countTitledTiles('<PanelCard photo={{ src }}><div><h1>Super Bowl</h1></div></PanelCard>'), 0);
    assert.equal(countTitledTiles('<PanelCard photo={{ src }}><Tile><Heading>Inner</Heading></Tile></PanelCard>'), 1);
  });

  it('counts a PanelCard with a photo whose title is not the page level 1 title, and a level 1 title with no photo', () => {
    assert.equal(countTitledTiles('<PanelCard photo={{ src }}><Heading level={3}>Offer</Heading></PanelCard>'), 1);
    assert.equal(countTitledTiles('<PanelCard photo={undefined}><Heading level={3}>Offer</Heading></PanelCard>'), 1);
    assert.equal(countTitledTiles('<PanelCard><Heading level={1}>Super Bowl</Heading></PanelCard>'), 1);
  });

  it('leaves an untitled Tile alone, and a SectionCard, whose title is its own', () => {
    assert.equal(countTitledTiles('<Tile><p>Body</p></Tile>'), 0);
    assert.equal(countTitledTiles('<SectionCard title="Caps"><Heading level={4}>x</Heading></SectionCard>'), 0);
  });

  it('counts a title once, for the Tile that holds it, not for a Tile around that one', () => {
    assert.equal(countTitledTiles('<Tile><Tile><Heading>Inner</Heading></Tile></Tile>'), 1);
    assert.equal(countTitledTiles('<Tile><Heading>Outer</Heading><Tile><Heading>Inner</Heading></Tile></Tile>'), 2);
  });
});
