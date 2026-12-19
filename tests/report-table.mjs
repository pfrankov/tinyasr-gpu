import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Benchmark CSVs contain plain fields without embedded commas.
export async function reportTable(name) {
  const url = new URL('../docs/' + name + '.csv', import.meta.url);
  const [header, ...lines] = (await readFile(url, 'utf8')).trim().split(/\r?\n/);
  const fields = header.split(',');
  assert.equal(new Set(fields).size, fields.length, name);
  assert.ok(lines.length, name);
  return lines.map(line => {
    const values = line.split(',');
    assert.equal(values.length, fields.length, name);
    return Object.fromEntries(fields.map((field, i) => [field, values[i]]));
  });
}
