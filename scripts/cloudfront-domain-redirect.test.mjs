import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import vm from 'node:vm';

// The function CloudFront runs on every redirect domain (infrastructure/terraform/redirects.tf), with
// the target host filled in as Terraform's templatefile does, run as CloudFront runs it.
const template = fs.readFileSync(path.resolve(import.meta.dirname, '../infrastructure/terraform/cloudfront-functions/domain-redirect.js'), 'utf8');
const context = vm.createContext({});
vm.runInContext(template.replaceAll('${target_host}', 'site.example'), context);

// `query` is what CloudFront's rawQueryString() answers: undefined when the address has no "?".
function redirect(uri, query) {
  return context.handler({ request: { uri, headers: {}, rawQueryString: () => query } });
}

describe('cloudfront domain-redirect', () => {
  it('answers 301 to the same path on the site', () => {
    const response = redirect('/league/OFFICE', undefined);
    assert.equal(response.statusCode, 301);
    assert.equal(response.headers.location.value, 'https://site.example/league/OFFICE');
  });

  it('sends the bare domain to the site\'s home page', () => {
    assert.equal(redirect('/', undefined).headers.location.value, 'https://site.example/');
  });

  it('keeps the query string exactly as sent, repeated and encoded values included, so an emailed link still works', () => {
    assert.equal(
      redirect('/reset-password', 'token=a%2Bb%3D&x=1&x=2').headers.location.value,
      'https://site.example/reset-password?token=a%2Bb%3D&x=1&x=2',
    );
  });

  it('adds no "?" for an empty query string', () => {
    assert.equal(redirect('/plans', '').headers.location.value, 'https://site.example/plans');
  });

  it('keeps a path that looks like another host on the site, so the redirect cannot be sent elsewhere', () => {
    assert.equal(new URL(redirect('//evil.example/x', undefined).headers.location.value).host, 'site.example');
    assert.equal(new URL(redirect('/@evil.example', undefined).headers.location.value).host, 'site.example');
  });

  it('lets a browser keep the answer for an hour only, so a new target is picked up', () => {
    assert.equal(redirect('/', undefined).headers['cache-control'].value, 'public, max-age=3600');
  });
});
