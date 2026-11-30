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
import path from 'path';
import { test, expect } from './playwright-test-fixtures';
import { utils } from '../../packages/playwright-core/lib/coreBundle';

const kPassword = 'hunter2-Pa55word';
const kApiKey = 'key-0123456789abcdef';

async function unzipText(file: string): Promise<string> {
  const zipFile = new utils.ZipFile(file);
  const texts: string[] = [];
  for (const entry of await zipFile.entries())
    texts.push((await zipFile.read(entry)).toString('utf8'));
  zipFile.close();
  return texts.join('\n');
}

// All text of an HTML report: the embedded report data and every attached trace.
async function reportText(reportFolder: string): Promise<{ report: string, traces: string }> {
  const index = fs.readFileSync(path.join(reportFolder, 'index.html'), 'utf8');
  const base64 = /<template id="playwrightReportBase64">data:application\/zip;base64,([^<]*)<\/template>/.exec(index)![1];
  const reportZip = path.join(reportFolder, 'report-data.zip');
  fs.writeFileSync(reportZip, Buffer.from(base64, 'base64'));
  const report = await unzipText(reportZip);
  const dataDir = path.join(reportFolder, 'data');
  const traceFiles = fs.existsSync(dataDir) ? fs.readdirSync(dataDir).filter(f => f.endsWith('.zip')) : [];
  const traces = (await Promise.all(traceFiles.map(f => unzipText(path.join(dataDir, f))))).join('\n');
  expect(traceFiles.length).toBeGreaterThan(0);
  return { report, traces };
}

test('should mask text filled into a password input in the HTML report and trace', async ({ runInlineTest }, testInfo) => {
  // The password comes from the environment, so that it is not in the test source, which the report shows.
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default { use: { trace: 'on' } };
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('login', async ({ page }) => {
        await page.setContent('<input id=user><input id=pw type=password>');
        await page.locator('#user').fill('alice');
        await page.locator('#pw').fill(process.env.PW_TEST_LOGIN);
        await page.locator('#pw').pressSequentially(process.env.PW_TEST_LOGIN);
      });
    `,
  }, { reporter: 'dot,html' }, { PLAYWRIGHT_HTML_OPEN: 'never', PW_TEST_LOGIN: kPassword });
  expect(result.exitCode).toBe(0);

  const { report, traces } = await reportText(testInfo.outputPath('playwright-report'));
  expect(report).toContain('Fill \\"alice\\"');
  expect(report).toContain('Fill \\"<redacted>\\"');
  expect(report).toContain('Type \\"<redacted>\\"');
  expect(report).not.toContain(kPassword);
  expect(traces).toContain('<redacted>');
  expect(traces).not.toContain(kPassword);
});

test('should mask redact.values in step titles, errors and the trace', async ({ runInlineTest }, testInfo) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default { use: { trace: 'on', redact: { values: [process.env.PW_TEST_KEY, /sk-[a-z0-9]{8}/] } } };
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('uses key', async ({ page }) => {
        const key = process.env.PW_TEST_KEY;
        await page.setContent('<div>' + key + ' sk-abcdefgh</div>');
        await test.step('send ' + key, async () => {});
        expect(key).toBe('wrong');
      });
    `,
  }, { reporter: 'dot,html' }, { PLAYWRIGHT_HTML_OPEN: 'never', PW_TEST_KEY: kApiKey });
  expect(result.exitCode).toBe(1);
  expect(result.output).not.toContain(kApiKey);

  const { report, traces } = await reportText(testInfo.outputPath('playwright-report'));
  expect(report).toContain('send <redacted>');
  expect(report).not.toContain(kApiKey);
  expect(traces).not.toContain(kApiKey);
  expect(traces).not.toContain('sk-abcdefgh');
});

test('should mask secret environment variable values by default', async ({ runInlineTest }, testInfo) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default { use: { trace: 'on' } };
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('uses token', async ({ page }) => {
        await test.step('token ' + process.env.MY_SERVICE_TOKEN, async () => {});
      });
    `,
  }, { reporter: 'dot,html' }, { PLAYWRIGHT_HTML_OPEN: 'never', MY_SERVICE_TOKEN: kApiKey });
  expect(result.exitCode).toBe(0);
  const { report, traces } = await reportText(testInfo.outputPath('playwright-report'));
  expect(report).toContain('token <redacted>');
  expect(report).not.toContain(kApiKey);
  expect(traces).not.toContain(kApiKey);
});

test('should keep secret environment variable values with redact.env=false', async ({ runInlineTest }, testInfo) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default { use: { trace: 'on', redact: { env: false } } };
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('uses token', async ({ page }) => {
        await test.step('token ' + process.env.MY_SERVICE_TOKEN, async () => {});
      });
    `,
  }, { reporter: 'dot,html' }, { PLAYWRIGHT_HTML_OPEN: 'never', MY_SERVICE_TOKEN: kApiKey });
  expect(result.exitCode).toBe(0);
  const { report } = await reportText(testInfo.outputPath('playwright-report'));
  expect(report).toContain('token ' + kApiKey);
});
