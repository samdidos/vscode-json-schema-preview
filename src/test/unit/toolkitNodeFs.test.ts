import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const { walkFiles, SKIPPED_DIRECTORIES } = require('../../toolkit/nodeFs');

suite('[F27-FR-15] walkFiles — the directory scan every front end shares', () => {
  let root: string;

  setup(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'jstk-walk-'));
    const write = (rel: string): void => {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), '{}');
    };
    write('a.json');
    write('nested/deep/b.yaml');
    for (const skipped of SKIPPED_DIRECTORIES as Set<string>) { write(`${skipped}/hidden.json`); }
    write('nested/node_modules/pkg/c.json');
  });

  teardown(() => fs.rmSync(root, { recursive: true, force: true }));

  test('lists files recursively, as absolute paths', () => {
    assert.deepStrictEqual(
      (walkFiles(root) as string[]).sort(),
      [path.join(root, 'a.json'), path.join(root, 'nested', 'deep', 'b.yaml')],
    );
  });

  test('never descends into dependency, build or VCS trees, at any depth', () => {
    assert.ok((walkFiles(root) as string[]).every(file => !file.includes('hidden.json') && !file.includes('c.json')));
    assert.ok(SKIPPED_DIRECTORIES.has('node_modules') && SKIPPED_DIRECTORIES.has('.git'));
  });

  test('an unreadable or missing directory yields nothing instead of throwing', () => {
    assert.deepStrictEqual(walkFiles(path.join(root, 'does-not-exist')), []);
  });
});
