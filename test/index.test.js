const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  fetchShelf, localDate, monthsBefore, parseShelf, render, updateGist, updateState,
} = require('../index.js');

const book = (id, extra = {}) => ({
  id, title: `Book ${id}`, author: 'An Author', rating: 4, review: '', ...extra,
});
const entry = (widgetId, { id, title, author, rating, review }) => `
  <div class="gr_custom_each_container_${widgetId}">
    <div class="gr_custom_rating_${widgetId}"><span class=" staticStars">${
  '<img src="https://s.gr-assets.com/gr_flat_red_star_active.png" />'.repeat(rating)}${
  '<img src="https://s.gr-assets.com/gr_flat_red_star_inactive.png" />'.repeat(5 - rating)}</span></div>
    <div class="gr_custom_title_${widgetId}"><a href="https://www.goodreads.com/review/show/${id}?utm_medium=api">${title}</a></div>
    <div class="gr_custom_author_${widgetId}">by <a href="https://www.goodreads.com/author/show/1.A">${author}</a></div>
    ${review ? `<div class="gr_custom_review_${widgetId}">\n${review}\n</div>` : ''}
  </div>`;
const widget = (shelf, widgetId, books) => {
  const html = `<div class="gr_custom_container_${widgetId}"><h2><a href="https://www.goodreads.com/review/list/1-a?shelf=${shelf}&amp;utm_medium=api">reads</a></h2>${
    books.map((item) => entry(widgetId, item)).join('')}</div>`;
  const escaped = html.replace(/[\\'"]/g, '\\$&').replace(/<\//g, '<\\/').replace(/\n/g, '\\n');
  return `  var widget_code = '${escaped}'\n  var widget_div = document.getElementById('gr_custom_widget_${widgetId}')`;
};
const withFetch = async (fake, run) => {
  const original = global.fetch;
  global.fetch = fake;
  try { return await run(); } finally { global.fetch = original; }
};

test('reads title, author, rating and review text', () => {
  const [parsed] = parseShelf(widget('read', '7', [
    book('42', { title: 'Q &amp; A', author: 'Zoë O&#39;Neil', rating: 3, review: "it's <i>good</i><br/>\n&quot;really&quot;" }),
  ]), 'read', '7');
  assert.deepEqual(parsed, {
    id: '42', title: 'Q & A', author: "Zoë O'Neil", rating: 3, review: 'it\'s good "really"',
  });
});

test('an empty shelf has no books', () => {
  assert.deepEqual(parseShelf(widget('currently-reading', '7', []), 'currently-reading', '7'), []);
});

test('rejects another shelf, another request, a changed layout and a bot check', () => {
  const read = widget('read', '7', [book('1')]);
  assert.throws(() => parseShelf(read, 'currently-reading', '7'), /but got "read"/);
  assert.throws(() => parseShelf(read, 'read', '8'));
  assert.throws(() => parseShelf(read.replaceAll('gr_custom_title', 'x'), 'read', '7'), /layout/);
  assert.throws(() => parseShelf('', 'read', '7'), /did not return/);
});

test('retries Goodreads, then gives up', async () => {
  let calls = 0;
  const flaky = async (url) => {
    calls += 1;
    const id = new URL(url).searchParams.get('widget_id');
    return calls < 3 ? new Response('', { status: 202 }) : new Response(widget('read', id, [book('1')]));
  };
  const books = await withFetch(flaky, () => fetchShelf('1', 'read', { delayMs: 0 }));
  assert.equal(calls, 3);
  assert.equal(books[0].id, '1');
  await assert.rejects(
    withFetch(async () => new Response('', { status: 202 }), () => fetchShelf('1', 'read', { delayMs: 0 })),
    /202/,
  );
});

test('dates a newly finished book and keeps that date', () => {
  const start = { latest: 'a', finished: { a: '2026-01-05' }, reading: {} };
  const next = updateState(start, [book('b'), book('a')], [], '2026-03-09');
  assert.equal(next.finished.b, '2026-03-09');
  const later = updateState(next, [book('b'), book('a')], [], '2026-04-01');
  assert.equal(later.finished.b, '2026-03-09');
  assert.equal(later.lastChecked, '2026-04');
});

test('dates a reread again, but not a book uncovered by a removal', () => {
  const state = { latest: 'b', finished: { a: '2025-01-05', b: '2026-01-05' }, reading: {} };
  assert.equal(updateState(state, [book('a'), book('b')], [], '2026-03-09').finished.a, '2026-03-09');
  assert.equal(updateState(state, [book('a')], [], '2026-03-09').finished.a, '2025-01-05');
});

test('refuses an empty read shelf', () => {
  assert.throws(() => updateState({}, [], [], '2026-03-09'), /empty/);
});

test('shows a current book for three months, then hides it', () => {
  const flow = book('f', { title: 'Flow: The Psychology', author: 'M. C.' });
  const start = { latest: 'a', finished: { a: '2026-01-05' }, reading: {} };
  const shown = (since, today) => {
    const state = updateState({ ...start, reading: { f: since } }, [book('a')], [flow], today);
    assert.equal(state.reading.f, since);
    return render(state, [book('a')], [flow], today);
  };
  assert.match(shown('2026-01-10', '2026-04-10'), /^Currently reading: Flow\nby M\. C\., started Jan 10, 2026\n\nLast read: /);
  assert.doesNotMatch(shown('2026-01-10', '2026-04-11'), /Currently reading/);
  assert.deepEqual(updateState({ ...start, reading: { f: '2026-01-10' } }, [book('a')], [], '2026-02-01').reading, {});
});

test('shows only the last book, with stars and a wrapped review', () => {
  const review = 'word '.repeat(30).trim();
  const text = render({ latest: 'b', finished: { b: '2026-03-09' }, reading: {} },
    [book('b', { title: 'Big: A Subtitle', review }), book('a')], [], '2026-03-10');
  const lines = text.split('\n');
  assert.deepEqual(lines.slice(0, 2), ['Last read: Big', 'by An Author, finished Mar 9, 2026']);
  assert.match(lines[2], /^★★★★☆ word/);
  assert.ok(lines.every((line) => line.length <= 58));
  assert.doesNotMatch(text, /Book a/);
});

test('leaves out a missing date, rating and review', () => {
  const text = render({ latest: 'a', finished: {}, reading: {} }, [book('a', { rating: 0 })], [], '2026-03-10');
  assert.equal(text, 'Last read: Book a\nby An Author');
});

test('uses the local date and real month lengths', () => {
  assert.equal(localDate(new Date('2026-03-10T06:30:00Z'), 'America/Los_Angeles'), '2026-03-09');
  assert.equal(monthsBefore('2026-05-31', 3), '2026-02-28');
  assert.equal(monthsBefore('2026-02-10', 3), '2025-11-10');
});

test('writes the gist only when it changed and explains a rejected token', async () => {
  const sent = [];
  const gist = async (_, options) => {
    if (options.method) sent.push(JSON.parse(options.body));
    return Response.json({ files: { 'latest reads': { filename: 'latest reads', content: 'old' } } });
  };
  assert.equal(await withFetch(gist, () => updateGist('g', 't', 'old')), false);
  assert.equal(await withFetch(gist, () => updateGist('g', 't', 'new')), true);
  assert.deepEqual(sent, [{ files: { 'latest reads': { content: 'new' } } }]);
  await assert.rejects(
    withFetch(async () => new Response('', { status: 401 }), () => updateGist('g', 't', 'new')),
    /GH_TOKEN/,
  );
});
