import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { splitSqlStatements } from '../src/db/prisma.js';

describe('splitting the boot migration into statements', () => {
  test('a script becomes one entry per statement', () => {
    const out = splitSqlStatements(`
      ALTER TABLE users ADD COLUMN IF NOT EXISTS a INT;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS b INT;
    `);
    assert.equal(out.length, 2);
    assert.ok(out[0].startsWith('ALTER TABLE users ADD COLUMN IF NOT EXISTS a'));
    assert.ok(out[1].startsWith('ALTER TABLE users ADD COLUMN IF NOT EXISTS b'));
    // The driver rejects a trailing semicolon inside a prepared statement as a second
    // (empty) command, so each piece must come back without one.
    out.forEach((s) => assert.ok(!s.endsWith(';')));
  });

  test('a semicolon inside a string literal does not split the statement', () => {
    const out = splitSqlStatements(`INSERT INTO t (v) VALUES ('a;b'); SELECT 1;`);
    assert.equal(out.length, 2);
    assert.equal(out[0], "INSERT INTO t (v) VALUES ('a;b')");
    assert.equal(out[1], 'SELECT 1');
  });

  test("an escaped quote does not end the literal early", () => {
    const out = splitSqlStatements(`INSERT INTO t (v) VALUES ('it''s; fine'); SELECT 2;`);
    assert.equal(out.length, 2);
    assert.equal(out[0], "INSERT INTO t (v) VALUES ('it''s; fine')");
  });

  test('comments are dropped, including ones holding a semicolon', () => {
    const out = splitSqlStatements(`
      -- explains the next one; with a semicolon in the prose
      SELECT 1;
      /* block comment; also with one */
      SELECT 2;
    `);
    assert.deepEqual(out, ['SELECT 1', 'SELECT 2']);
  });

  test('a dollar-quoted body survives intact', () => {
    const out = splitSqlStatements(
      `CREATE FUNCTION f() RETURNS int AS $$ BEGIN RETURN 1; END; $$ LANGUAGE plpgsql; SELECT 3;`
    );
    assert.equal(out.length, 2);
    assert.ok(out[0].includes('RETURN 1; END;'));
    assert.equal(out[1], 'SELECT 3');
  });

  test('a final statement without a trailing semicolon is not lost', () => {
    assert.deepEqual(splitSqlStatements('SELECT 1;\n SELECT 2'), ['SELECT 1', 'SELECT 2']);
  });

  test('blank input and stray semicolons produce nothing to run', () => {
    assert.deepEqual(splitSqlStatements(''), []);
    assert.deepEqual(splitSqlStatements('  ;;  \n ; '), []);
  });
});
