import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sloMarkdown } from '../src/lib/slo';

test('client and monitor names stay in their Markdown table cells', () => {
  const markdown = sloMarkdown([{
    client: 'R&D | Operations\r\nBangkok', monitor: 'Shop\\| API\nHealth\rCheck',
    target: 99, days: 1, samples: 1, failures: 0, uptime: 100, budgetUsed: 0, incidents: 0,
  }], 1);

  assert.equal(markdown.split('\n').slice(6).join('\n'),
    '| R&D \\| Operations Bangkok | Shop\\\\\\| API Health Check | 99% | 100.000% | 0% | 0 / 1 | 0 | 1 |');
});
