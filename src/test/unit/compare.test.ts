import * as assert from 'assert';
import { byCodeUnit } from '../../core/compare';

suite('byCodeUnit — explicit default sort order', () => {
  test('matches Array.prototype.sort() with no comparator', () => {
    const input = ['b', 'B', 'a', 'é', 'A', '10', '9', '_x', 'a'];
    assert.deepStrictEqual([...input].sort(byCodeUnit), [...input].sort());
  });

  test('returns 0 for equal strings and a signed order otherwise', () => {
    assert.strictEqual(byCodeUnit('x', 'x'), 0);
    assert.strictEqual(byCodeUnit('a', 'b'), -1);
    assert.strictEqual(byCodeUnit('b', 'a'), 1);
  });
});
