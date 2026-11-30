/**
 * Copyright (c) Microsoft Corporation.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import fs from 'fs';
import { browserTest as it, expect } from '../config/browserTest';
import { parseTraceRaw } from '../config/utils';

import type { BrowserContext } from 'playwright-core';
import type { Log } from '../../packages/isomorphic/trace/versions/har';

it.skip(({ trace }) => trace === 'on');

const kPassword = 'hunter2-Pa55word';
const kToken = 'tok-0123456789abcdef';

async function traceText(context: BrowserContext, file: string) {
  await context.tracing.stop({ path: file });
  const trace = await parseTraceRaw(file);
  const text = [...trace.resources.values()].map(buffer => buffer.toString('utf8')).join('\n');
  return { ...trace, text };
}

it('RD-001 should mask text filled into a password input in trace params', async ({ contextFactory }, testInfo) => {
  const context = await contextFactory();
  await context.tracing.start({ snapshots: true });
  const page = await context.newPage();
  await page.setContent(`<input id=user><input id=pw type=password>`);
  await page.locator('#user').fill('alice');
  await page.locator('#pw').fill(kPassword);
  const { events, text } = await traceText(context, testInfo.outputPath('trace.zip'));

  const fills = events.filter(e => e.type === 'before' && e.method === 'fill');
  expect(fills.map(e => e.params.value)).toEqual(['alice', '<redacted>']);
  // Neither the params, the call log nor the DOM snapshots hold the password.
  expect(text).not.toContain(kPassword);
  expect(text).toContain('alice');
});

it('RD-002 should mask pressSequentially into an autocomplete=current-password input', async ({ contextFactory }, testInfo) => {
  const context = await contextFactory();
  await context.tracing.start({ snapshots: true });
  const page = await context.newPage();
  await page.setContent(`<input id=pw autocomplete="username current-password">`);
  await page.locator('#pw').pressSequentially(kPassword);
  const { events, text } = await traceText(context, testInfo.outputPath('trace.zip'));

  const types = events.filter(e => e.type === 'before' && e.method === 'type');
  expect(types.map(e => e.params.text)).toEqual(['<redacted>']);
  expect(text).not.toContain(kPassword);
});

it('RD-003 should mask fill through a label that targets a password input', async ({ contextFactory }, testInfo) => {
  const context = await contextFactory();
  await context.tracing.start({ snapshots: true });
  const page = await context.newPage();
  await page.setContent(`<label>Password <input type=password></label>`);
  await page.getByText('Password').fill(kPassword);
  const { text } = await traceText(context, testInfo.outputPath('trace.zip'));
  expect(text).not.toContain(kPassword);
});

it('RD-004 should mask inputs that match redact.selectors', async ({ contextFactory }, testInfo) => {
  const context = await contextFactory({ redact: { selectors: ['[data-secret]'] } });
  await context.tracing.start({ snapshots: true });
  const page = await context.newPage();
  await page.setContent(`<input id=key data-secret><input id=name>`);
  await page.locator('#key').fill(kToken);
  await page.locator('#name').fill('not-a-secret');
  const { events, text } = await traceText(context, testInfo.outputPath('trace.zip'));

  const fills = events.filter(e => e.type === 'before' && e.method === 'fill');
  expect(fills.map(e => e.params.value)).toEqual(['<redacted>', 'not-a-secret']);
  expect(text).not.toContain(kToken);
});

it('RD-005 should mask password input values in DOM snapshots', async ({ contextFactory }, testInfo) => {
  const context = await contextFactory();
  await context.tracing.start({ snapshots: true });
  const page = await context.newPage();
  await page.setContent(`<input id=pw type=password value="${kPassword}"><input id=name value="visible-name">`);
  await page.evaluate(() => (document.querySelector('#pw') as HTMLInputElement).value += '!');
  await page.locator('#name').click();
  const { events } = await traceText(context, testInfo.outputPath('trace.zip'));

  // Only snapshots are checked: the setContent() params hold the password by design of this test.
  const snapshots = JSON.stringify(events.filter(e => e.type === 'frame-snapshot'));
  expect(snapshots).toContain('<redacted>');
  expect(snapshots).toContain('visible-name');
  expect(snapshots).not.toContain(kPassword);
});

it('RD-006 should mask the call log of a failed fill into a password input', async ({ contextFactory }) => {
  const context = await contextFactory();
  const page = await context.newPage();
  await page.setContent(`<input id=pw type=password disabled>`);
  const error = await page.locator('#pw').fill(kPassword, { timeout: 500 }).catch(e => e);
  expect(error.message).toContain('fill("<redacted>")');
  expect(error.message).not.toContain(kPassword);
});

it('RD-007 should mask secret headers, cookies and password body fields in the trace network log', async ({ contextFactory, server }, testInfo) => {
  server.setRoute('/login', (req, res) => {
    res.setHeader('Set-Cookie', `session=${kToken}; Path=/`);
    res.setHeader('Content-Type', 'text/plain');
    res.end('ok');
  });
  const context = await contextFactory();
  await context.tracing.start({ snapshots: true });
  const page = await context.newPage();
  await page.goto(server.EMPTY_PAGE);
  await page.evaluate(async ({ password, token }) => {
    await fetch('/login', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/x-www-form-urlencoded', 'X-Visible': 'kept' },
      body: `user=alice&password=${password}`,
    });
    await fetch('/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user: 'bob', credentials: { password } }),
    });
    // The cookie set by the first response is sent with this request.
    await fetch('/login');
  }, { password: kPassword, token: kToken });
  const { events, resources } = await traceText(context, testInfo.outputPath('trace.zip'));

  const entries = events.filter(e => e.type === 'resource-snapshot' && e.snapshot.request.url.endsWith('/login')).map(e => e.snapshot);
  expect(entries.length).toBe(3);
  const header = (headers: { name: string, value: string }[], name: string) => headers.find(h => h.name.toLowerCase() === name)?.value;
  expect(header(entries[0].request.headers, 'authorization')).toBe('<redacted>');
  expect(header(entries[0].request.headers, 'x-visible')).toBe('kept');
  expect(header(entries[0].response.headers, 'set-cookie')).toBe('<redacted>');
  expect(header(entries[2].request.headers, 'cookie')).toBe('<redacted>');
  expect(entries[0].response.cookies.map(c => c.value)).toEqual(['<redacted>']);
  // Only the network log and request bodies are checked: the evaluate() params hold the secrets by design of this test.
  const networkFiles = [...resources.keys()].filter(name => name.endsWith('.network'));
  const bodyFiles = entries.map(e => e.request.postData?._file).filter(Boolean);
  const text = [...networkFiles, ...bodyFiles].map(name => resources.get(name).toString('utf8')).join('\n');
  expect(bodyFiles.length).toBe(2);
  expect(text).toContain('user=alice&password=%3Credacted%3E');
  expect(text).toContain('"user":"bob"');
  expect(text).not.toContain(kPassword);
  expect(text).not.toContain(kToken);
});

it('RD-008 should keep secret headers in a recorded HAR by default', async ({ contextFactory, server }, testInfo) => {
  const harPath = testInfo.outputPath('test.har');
  const context = await contextFactory({ recordHar: { path: harPath } });
  const page = await context.newPage();
  await page.goto(server.EMPTY_PAGE);
  await page.evaluate(token => fetch('/empty.html', { headers: { Authorization: `Bearer ${token}` } }), kToken);
  await context.close();
  const log = JSON.parse(fs.readFileSync(harPath, 'utf8')).log as Log;
  const entry = log.entries.find(e => e.request.headers.some(h => h.name.toLowerCase() === 'authorization'));
  expect(entry.request.headers.find(h => h.name.toLowerCase() === 'authorization').value).toBe(`Bearer ${kToken}`);
});

it('RD-009 should mask secret headers and body fields in a recorded HAR with redact.har', async ({ contextFactory, server }, testInfo) => {
  server.setRoute('/login', (req, res) => {
    res.setHeader('Set-Cookie', `session=${kToken}; Path=/`);
    res.end('ok');
  });
  const harPath = testInfo.outputPath('test.har');
  const context = await contextFactory({ recordHar: { path: harPath }, redact: { har: true } });
  const page = await context.newPage();
  await page.goto(server.EMPTY_PAGE);
  await page.evaluate(({ password, token }) => fetch('/login', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `user=alice&password=${password}`,
  }), { password: kPassword, token: kToken });
  await context.close();
  const text = fs.readFileSync(harPath, 'utf8');
  const log = JSON.parse(text).log as Log;
  const entry = log.entries.find(e => e.request.url.endsWith('/login'));
  expect(entry.request.headers.find(h => h.name.toLowerCase() === 'authorization').value).toBe('<redacted>');
  expect(entry.response.headers.find(h => h.name.toLowerCase() === 'set-cookie').value).toBe('<redacted>');
  expect(entry.response.cookies.map(c => [c.name, c.value])).toEqual([['session', '<redacted>']]);
  expect(entry.request.postData.text).toBe('user=alice&password=%3Credacted%3E');
  expect(text).not.toContain(kPassword);
  expect(text).not.toContain(kToken);
});
