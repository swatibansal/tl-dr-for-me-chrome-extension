import test from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_BLOCKED_SITES, normalizeSite, isBlocked } from '../core/blocklist.js';

test('the default list covers webmail, banking, payments and password managers', () => {
  for (const site of ['mail.google.com', 'outlook.live.com', 'chase.com', 'paypal.com', '1password.com']) {
    assert.ok(DEFAULT_BLOCKED_SITES.includes(site), site);
  }
  assert.ok(DEFAULT_BLOCKED_SITES.every((s) => s === normalizeSite(s)), 'defaults are already normalized');
});

test('normalizeSite accepts a URL, a host or a host with a path and drops www', () => {
  assert.equal(normalizeSite('https://WWW.Example.com/inbox?x=1'), 'example.com');
  assert.equal(normalizeSite('  mail.example.org/path '), 'mail.example.org');
  assert.equal(normalizeSite('www.bank.co.uk'), 'bank.co.uk');
  assert.equal(normalizeSite(''), '');
  assert.equal(normalizeSite('not a host name!'), '');
});

test('isBlocked matches the site and its subdomains but not look-alikes', () => {
  const sites = ['chase.com', 'mail.google.com'];
  assert.equal(isBlocked('https://www.chase.com/login', sites), true);
  assert.equal(isBlocked('https://secure05.chase.com/', sites), true);
  assert.equal(isBlocked('https://mail.google.com/mail/u/0/', sites), true);
  assert.equal(isBlocked('https://docs.google.com/', sites), false);
  assert.equal(isBlocked('https://notchase.com/', sites), false);
  assert.equal(isBlocked('https://chase.com.evil.test/', sites), false);
  assert.equal(isBlocked('chrome://extensions', sites), false);
  assert.equal(isBlocked(undefined, sites), false);
});
