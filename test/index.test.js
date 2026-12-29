const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  fetchShelf, lastRead, localDate, monthsBefore, parseShelf, render, updateGist, updateState,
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

// Goodreads puts undated books first in both directions, then the dated ones.
const update = (state, { undated = [], dated }, today, reading = []) => {
  const next = updateState(
    state, [...undated, ...dated], [...undated, ...dated.toReversed()], reading, today,
  );
  return { ...next, last: lastRead(next, [...undated, ...dated]).id };
};
const known = { finished: { u: '2026-04-02', a: '2025-08-11', b: '2025-06-26', c: null }, reading: {} };
const shelf = { undated: [book('u')], dated: [book('a'), book('b'), book('c')] };

test('keeps an undated book as the last read until something newer is finished', () => {
  const next = update(known, shelf, '2026-12-28');
  assert.equal(next.last, 'u');
  assert.deepEqual(next.finished, known.finished);
  assert.equal(next.lastChecked, '2026-12');
});

test('a newly dated book replaces an undated one that Goodreads sorts above it', () => {
  const dated = [book('n'), ...shelf.dated];
  const next = update(known, { ...shelf, dated }, '2027-01-15');
  assert.equal(next.last, 'n');
  assert.equal(next.finished.n, '2027-01-15');
  assert.equal(update(next, { ...shelf, dated }, '2027-02-01').finished.n, '2027-01-15');
});

test('an undated book is finished on the day it is first rated or reviewed', () => {
  const unreviewed = { ...shelf, undated: [book('n', { rating: 0 }), book('u')] };
  const marked = update(known, unreviewed, '2027-01-15');
  assert.equal(marked.last, 'u');
  const reviewed = update(marked, { ...shelf, undated: [book('n'), book('u')] }, '2027-01-20');
  assert.equal(reviewed.last, 'n');
  assert.equal(reviewed.finished.n, '2027-01-20');
});

test('adding a finish date on Goodreads later does not change the recorded one', () => {
  const next = update(known, { dated: [book('u'), ...shelf.dated] }, '2027-01-15');
  assert.equal(next.last, 'u');
  assert.equal(next.finished.u, '2026-04-02');
});

test('an old read added late does not become the last read', () => {
  const next = update(known, { ...shelf, dated: [book('a'), book('old'), book('b'), book('c')] }, '2027-01-15');
  assert.equal(next.last, 'u');
  assert.equal(next.finished.old, null);
});

test('a reread counts as finished again', () => {
  const during = update(known, { ...shelf, dated: [book('a'), book('c')] }, '2027-01-15', [book('b')]);
  assert.equal(during.last, 'u');
  const after = update(during, { ...shelf, dated: [book('b'), book('a'), book('c')] }, '2027-02-15');
  assert.equal(after.last, 'b');
  assert.equal(after.finished.b, '2027-02-15');
});

test('removing the last book falls back to the one before', () => {
  assert.equal(update(known, { dated: shelf.dated }, '2027-01-15').last, 'a');
});

test('refuses an empty read shelf', () => {
  assert.throws(() => updateState(known, [], [], [], '2026-03-09'), /empty/);
});

test('shows a current book for three months, then hides it', () => {
  const flow = book('f', { title: 'Flow: The Psychology', author: 'M. C.' });
  const start = { finished: { a: '2026-01-05' }, reading: {} };
  const read = [book('a')];
  const shown = (since, today) => {
    const state = updateState({ ...start, reading: { f: since } }, read, read, [flow], today);
    assert.equal(state.reading.f, since);
    return render(state, book('a'), [flow], today);
  };
  assert.match(shown('2026-01-10', '2026-04-10'), /^Currently reading: Flow\nby M\. C\., started Jan 10, 2026\n\nLast read: /);
  assert.doesNotMatch(shown('2026-01-10', '2026-04-11'), /Currently reading/);
  assert.deepEqual(updateState({ ...start, reading: { f: '2026-01-10' } }, read, read, [], '2026-02-01').reading, {});
});

test('shows the last book with stars and a wrapped review', () => {
  const review = 'word '.repeat(30).trim();
  const text = render({ finished: { b: '2026-03-09' }, reading: {} },
    book('b', { title: 'Big: A Subtitle', review }), [], '2026-03-10');
  const lines = text.split('\n');
  assert.deepEqual(lines.slice(0, 2), ['Last read: Big', 'by An Author, finished Mar 9, 2026']);
  assert.match(lines[2], /^★★★★☆ word/);
  assert.ok(lines.every((line) => line.length <= 58));
});

test('leaves out a missing date, rating and review', () => {
  const text = render({ finished: {}, reading: {} }, book('a', { rating: 0 }), [], '2026-03-10');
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
