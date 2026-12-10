// An error the remote server logs goes through errorTracker.logged(err): the
// tracker keeps the error itself, so the request's 5xx event names the line it
// came from, and the log line gets the masked message. A console.error /
// log.error that prints only err.message loses that line.
//
// Checked: remote/ and utils/ (the remote server). Not index.js and agent.js:
// the stdio server packed into the .mcpb bundle runs on the person's own
// machine, never reports to Touchque and does not ship utils/.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SCANNED = ['remote', 'utils'];
// The tracker itself (logged() is its own).
const SKIP_FILES = new Set([path.join(ROOT, 'utils', 'errorTracker.js')]);

/** The remote server's own .js files. */
function sources(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) sources(p, out);
    else if (entry.name.endsWith('.js') && !entry.name.endsWith('.test.js') && !SKIP_FILES.has(p)) out.push(p);
  }
  return out;
}

const REGEX_AFTER = new Set([...'(,=:[!&|?{};+-*%<>~^']);
const REGEX_AFTER_WORD = /^(?:return|typeof|case|in|of|void|delete|throw|new|yield|await)$/;

/** The source with comments and the text of strings, templates and regular expressions blanked out. */
function codeOnly(src) {
  const out = src.split('');
  const blank = (from, to) => { for (let k = from; k < to && k < out.length; k += 1) if (out[k] !== '\n') out[k] = ' '; };
  const templates = []; // open ${ } of templates: the braces open inside each
  let last = '';
  let word = '';
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (c === '/' && n === '/') {
      const end = src.indexOf('\n', i) < 0 ? src.length : src.indexOf('\n', i);
      blank(i, end);
      i = end;
    } else if (c === '/' && n === '*') {
      const end = src.indexOf('*/', i + 2) < 0 ? src.length : src.indexOf('*/', i + 2) + 2;
      blank(i, end);
      i = end;
    } else if (c === '\'' || c === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
      blank(i + 1, j);
      i = j + 1;
      last = c;
      word = '';
    } else if (c === '`' || (c === '}' && templates.length && templates[templates.length - 1] === 0)) {
      if (c === '}') templates.pop();
      let j = i + 1;
      while (j < src.length && src[j] !== '`' && !(src[j] === '$' && src[j + 1] === '{')) j += src[j] === '\\' ? 2 : 1;
      blank(i + 1, j);
      if (src[j] === '$') {
        templates.push(0);
        i = j + 2;
        last = '{';
      } else {
        i = j + 1;
        last = '`';
      }
      word = '';
    } else if (c === '/' && (last === '' || REGEX_AFTER.has(last) || REGEX_AFTER_WORD.test(word))) {
      let j = i + 1;
      let inClass = false;
      while (j < src.length && src[j] !== '\n') {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === '[') inClass = true;
        else if (src[j] === ']') inClass = false;
        else if (src[j] === '/' && !inClass) break;
        j += 1;
      }
      blank(i + 1, j);
      i = j + 1;
      while (/[a-z]/.test(src[i] || '')) i += 1;
      last = '/';
      word = '';
    } else {
      if (templates.length && c === '{') templates[templates.length - 1] += 1;
      if (templates.length && c === '}') templates[templates.length - 1] -= 1;
      if (!/\s/.test(c)) {
        word = /[\w$]/.test(c) ? (/[\w$]/.test(src[i - 1] || '') ? word + c : c) : '';
        last = c;
      }
      i += 1;
    }
  }
  return out.join('');
}

const ERROR_LOG = /\b(?:console|log|logger)\s*\.\s*error\s*\(/g;

/** The lines where a console.error / log.error / logger.error prints an error's .message. */
function messageOnlyLogs(src) {
  const code = codeOnly(src);
  const lines = [];
  for (const m of code.matchAll(ERROR_LOG)) {
    let depth = 1;
    let j = m.index + m[0].length;
    while (j < code.length && depth) {
      if (code[j] === '(') depth += 1;
      else if (code[j] === ')') depth -= 1;
      j += 1;
    }
    if (/(?:\?\.|\.)\s*message\b/.test(code.slice(m.index + m[0].length, j))) lines.push(src.slice(0, m.index).split('\n').length);
  }
  return lines;
}

test('finds a message-only error log, and only that', () => {
  assert.deepEqual(messageOnlyLogs("try { x(); } catch (err) { console.error('❌ x failed:', err.message); }"), [1]);
  assert.deepEqual(messageOnlyLogs('p.catch((e) => log.error(`❌ ${what}: ${e?.message}`));'), [1]);
  assert.deepEqual(messageOnlyLogs('logger.error(\n  "a", err && err.message,\n);'), [1]);
  assert.deepEqual(messageOnlyLogs("console.error('❌ x failed:', errorTracker.logged(err));"), []);
  assert.deepEqual(messageOnlyLogs("// console.error('x', err.message)\nconsole.error('err.message is gone', `${a / b}`);"), []);
  assert.deepEqual(messageOnlyLogs("const re = /['(]/; console.error('x:', errorTracker.logged(err)); console.warn(err.message);"), []);
});

test('no remote server file logs only an error\'s message', () => {
  const files = SCANNED.flatMap((dir) => sources(path.join(ROOT, dir)));
  assert.ok(files.length >= 8, `${files.length} files`);
  const found = [];
  for (const file of files) {
    for (const line of messageOnlyLogs(fs.readFileSync(file, 'utf8'))) found.push(`${path.relative(ROOT, file)}:${line}`);
  }
  assert.deepEqual(found, []);
});
