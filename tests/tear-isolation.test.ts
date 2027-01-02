import assert from 'node:assert/strict';
import { resolve, sep } from 'node:path';
import { test } from 'node:test';
import ts from 'typescript';

test('the Worker project excludes the Tear and Effect test graph', () => {
  const config = ts.readConfigFile('tsconfig.json', ts.sys.readFile);
  assert.equal(config.error, undefined);
  assert.ok(config.config.exclude.includes('tests/tear'));
  const project = ts.parseJsonConfigFileContent(config.config, ts.sys, process.cwd());
  const tear = resolve('tests/tear') + sep;
  assert.deepEqual(project.fileNames.filter(file => file.startsWith(tear)), []);
});
