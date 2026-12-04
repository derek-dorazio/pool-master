import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import vm from 'node:vm';

// The function CloudFront runs on every web app request (infrastructure/terraform/cloudfront.tf),
// run here as CloudFront runs it: a script defining `handler`, no module system.
const source = fs.readFileSync(path.resolve(import.meta.dirname, '../infrastructure/terraform/cloudfront-functions/spa-rewrite.js'), 'utf8');
const context = vm.createContext({});
vm.runInContext(source, context);

function rewrite(uri, userAgent) {
  const headers = userAgent === undefined ? {} : { 'user-agent': { value: userAgent } };
  return context.handler({ request: { uri, headers } }).uri;
}

const SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const FACEBOOK = 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)';
const SLACK = 'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)';
const WHATSAPP = 'WhatsApp/2.23.20.0';
const GOOGLEBOT = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
const BINGBOT = 'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)';
const APPLEBOT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/13.1.1 Safari/605.1.15 (Applebot/0.1; +http://www.apple.com/go/applebot)';

describe('cloudfront spa-rewrite', () => {
  it('serves a file with an extension as-is, to anyone', () => {
    assert.equal(rewrite('/releases/abc/assets/index-1.js', SAFARI), '/releases/abc/assets/index-1.js');
    assert.equal(rewrite('/releases/abc/og/football-championship-weekend.jpg', FACEBOOK), '/releases/abc/og/football-championship-weekend.jpg');
  });

  it('gives a person the app for every route, event pages included', () => {
    assert.equal(rewrite('/league/OFFICE', SAFARI), '/index.html');
    assert.equal(rewrite('/play/football/championship-weekend', SAFARI), '/index.html');
    assert.equal(rewrite('/play/football/championship-weekend', undefined), '/index.html');
  });

  it('gives a link-preview crawler the event page\'s own shell, with or without a trailing slash', () => {
    assert.equal(rewrite('/play/football/championship-weekend', FACEBOOK), '/play/football/championship-weekend/index.html');
    assert.equal(rewrite('/play/football/championship-weekend/', SLACK), '/play/football/championship-weekend/index.html');
    assert.equal(rewrite('/play/football/championship-weekend', WHATSAPP), '/play/football/championship-weekend/index.html');
  });

  it('gives a link-preview crawler the shell at an event page\'s full address, with its sport league', () => {
    assert.equal(rewrite('/play/football/nfl/championship-weekend', FACEBOOK), '/play/football/nfl/championship-weekend/index.html');
    assert.equal(rewrite('/play/football/nfl/championship-weekend/', SLACK), '/play/football/nfl/championship-weekend/index.html');
  });

  it('gives a link-preview crawler the Clutch Card page\'s own shell, a person the app, and nothing under it the page\'s shell', () => {
    assert.equal(rewrite('/play/clutch-card', FACEBOOK), '/play/clutch-card/index.html');
    assert.equal(rewrite('/play/clutch-card/', WHATSAPP), '/play/clutch-card/index.html');
    assert.equal(rewrite('/play/clutch-card', SAFARI), '/index.html');
    assert.equal(rewrite('/play/clutch-card', GOOGLEBOT), '/index.html');
    assert.notEqual(rewrite('/play/clutch-card/anything', SLACK), '/play/clutch-card/index.html');
  });

  it('gives a search crawler the app on an event page, so a page with no shell stays indexable', () => {
    assert.equal(rewrite('/play/football/championship-weekend', GOOGLEBOT), '/index.html');
    assert.equal(rewrite('/play/football/championship-weekend', BINGBOT), '/index.html');
    assert.equal(rewrite('/play/football/championship-weekend', APPLEBOT), '/index.html');
  });

  it('gives a crawler the app for any route that is not an event page', () => {
    assert.equal(rewrite('/how-to-play', FACEBOOK), '/index.html');
    assert.equal(rewrite('/play/football', FACEBOOK), '/index.html');
    assert.equal(rewrite('/play/football/nfl/championship-weekend/extra', FACEBOOK), '/index.html');
  });
});
