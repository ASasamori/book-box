// Shows the last book finished on Goodreads, with its rating and review, in a gist.
//
// Goodreads retired its API and, in October 2026, its RSS feeds. This reads the
// public shelf widget instead. The widget has no dates, so state.json records the
// day each book first showed up as started or finished.
const fs = require('node:fs/promises');
const path = require('node:path');

const STATE_FILE = path.join(__dirname, 'state.json');
const WIDGET_URL = 'https://www.goodreads.com/review/custom_widget';
const LINE_WIDTH = 58; // what fits on a pinned gist
const READING_MONTHS = 3;
// Runs are six hours apart. Dating a change to the start of that window keeps a
// book finished late in the evening from being dated the next day.
const RUN_INTERVAL_MS = 6 * 60 * 60 * 1000;

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function toText(html) {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (entity, hex, decimal, name) => {
      if (name) return ENTITIES[name.toLowerCase()] ?? entity;
      return String.fromCodePoint(hex ? parseInt(hex, 16) : Number(decimal));
    })
    .replace(/\s+/g, ' ')
    .trim();
}

// The widget is a script holding its HTML in one single-quoted string.
function widgetHtml(script) {
  const literal = script.match(/var widget_code = '((?:[^'\\]|\\[\s\S])*)'/);
  if (!literal) throw new Error('Goodreads did not return a shelf widget');
  return literal[1].replace(/\\(?:u([\da-f]{4})|([\s\S]))/gi, (_, unicode, char) => {
    if (unicode) return String.fromCharCode(parseInt(unicode, 16));
    return { n: '\n', r: '\r', t: '\t' }[char] ?? char;
  });
}

function parseShelf(script, shelf, widgetId) {
  const html = widgetHtml(script);

  // Goodreads caches widgets and can answer with a different shelf than the one
  // requested. Listing the wrong books is worse than not updating.
  const returnedShelf = html.match(/[?&;]shelf=([^&"]*)/)?.[1];
  if (returnedShelf !== shelf || !html.includes(`gr_custom_container_${widgetId}"`)) {
    throw new Error(`Asked Goodreads for "${shelf}" but got "${returnedShelf}"`);
  }

  return html.split(`gr_custom_each_container_${widgetId}"`).slice(1).map((entry) => {
    const field = (name) => entry.match(
      new RegExp(`gr_custom_${name}_${widgetId}"[^>]*>([\\s\\S]*?)<\\/div>`),
    )?.[1] ?? '';
    const book = {
      id: field('title').match(/\/review\/show\/(\d+)/)?.[1],
      title: toText(field('title')),
      author: toText(field('author')).replace(/^by /, ''),
      rating: field('rating').split('red_star_active').length - 1,
      review: toText(field('review')),
    };
    if (!book.id || !book.title || !book.author) {
      throw new Error('The Goodreads widget layout has changed');
    }
    return book;
  });
}

let requests = 0;

async function fetchShelf(userId, shelf, { order = 'd', attempts = 4, delayMs = 15000 } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    // A new id each time avoids a cached copy of an older or different shelf.
    requests += 1;
    const widgetId = `${Date.now()}${requests}`;
    const query = new URLSearchParams({
      shelf,
      widget_id: widgetId,
      sort: 'date_read',
      order,
      num_books: '100',
      show_cover: '0',
      show_tags: '0',
      show_title: '1',
      show_author: '1',
      show_rating: '1',
      show_review: '1',
    });
    try {
      const response = await fetch(`${WIDGET_URL}/${userId}.reads?${query}`, {
        signal: AbortSignal.timeout(30000),
      });
      if (response.status !== 200) throw new Error(`Goodreads answered ${response.status}`);
      return parseShelf(await response.text(), shelf, widgetId);
    } catch (error) {
      if (attempt === attempts) throw error;
      console.log(`${error.message}; trying again`);
      await new Promise((resolve) => setTimeout(resolve, delayMs * attempt));
    }
  }
}

function localDate(date, timeZone) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(date);
}

function monthsBefore(isoDate, months) {
  const [year, month, day] = isoDate.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, month - months, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1 - months, Math.min(day, lastDay)))
    .toISOString().slice(0, 10);
}

// Books without a finish date lead the read shelf in both sort directions.
function undatedIds(newestFirst, oldestFirst) {
  let undated = new Set();
  for (let size = 1; size < newestFirst.length; size += 1) {
    const ids = new Set(oldestFirst.slice(0, size).map((book) => book.id));
    if (newestFirst.slice(0, size).every((book) => ids.has(book.id))) undated = ids;
  }
  return undated;
}

function updateState(state, newestFirst, oldestFirst, reading, date) {
  if (!newestFirst.length) throw new Error('The Goodreads read shelf came back empty');
  const undated = undatedIds(newestFirst, oldestFirst);
  const finished = { ...state.finished };
  // A book being reread will be finished again.
  for (const book of reading) delete finished[book.id];

  let belowKnown = false;
  for (const book of newestFirst) {
    const known = book.id in finished;
    if (undated.has(book.id)) {
      // Without a finish date, a book counts as finished when first rated or reviewed.
      if (!known && (book.rating || book.review)) finished[book.id] = date;
    } else if (known) {
      belowKnown = true;
    } else {
      // Below a book seen earlier, it is an old read added late, not a new one.
      finished[book.id] = belowKnown ? null : date;
    }
  }

  return {
    // Changes monthly. GitHub turns off schedules in repositories that go 60 days
    // without a commit, which is how this gist stopped updating in 2025.
    lastChecked: date.slice(0, 7),
    finished,
    reading: Object.fromEntries(
      reading.map((book) => [book.id, state.reading?.[book.id] ?? date]),
    ),
  };
}

function lastRead(state, newestFirst) {
  const dateOf = (book) => state.finished[book.id] ?? '';
  return newestFirst
    .filter((book) => book.id in state.finished)
    .reduce((latest, book) => (dateOf(book) > dateOf(latest) ? book : latest));
}

function wrap(text) {
  const lines = [''];
  for (const word of text.split(' ')) {
    const line = lines.at(-1);
    if (line && line.length + 1 + word.length > LINE_WIDTH) lines.push(word);
    else lines[lines.length - 1] = line ? `${line} ${word}` : word;
  }
  return lines.join('\n');
}

function formatDate(isoDate) {
  return new Date(`${isoDate}T00:00:00Z`).toLocaleDateString('en-US', {
    timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric',
  });
}

function describe(label, book, event, date) {
  const title = book.title.split(':')[0]; // leave out subtitles
  return `${label}: ${title}\nby ${book.author}${date ? `, ${event} ${formatDate(date)}` : ''}`;
}

function render(state, latest, reading, date) {
  const cutoff = monthsBefore(date, READING_MONTHS);
  const sections = reading
    .filter((book) => state.reading[book.id] >= cutoff)
    .map((book) => describe('Currently reading', book, 'started', state.reading[book.id]));

  const stars = latest.rating ? '★'.repeat(latest.rating) + '☆'.repeat(5 - latest.rating) : '';
  const opinion = [stars, latest.review].filter(Boolean).join(' ');
  sections.push(
    [describe('Last read', latest, 'finished', state.finished[latest.id]), opinion && wrap(opinion)]
      .filter(Boolean).join('\n'),
  );
  return sections.join('\n\n');
}

async function updateGist(gistId, token, content) {
  const request = async (options = {}) => {
    const response = await fetch(`https://api.github.com/gists/${gistId}`, {
      ...options,
      signal: AbortSignal.timeout(30000),
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'user-agent': 'book-box',
      },
    });
    if (response.status === 401) {
      throw new Error('GitHub rejected GH_TOKEN. Create a new token with the gist scope and save it as the GH_TOKEN repository secret.');
    }
    if (!response.ok) throw new Error(`GitHub answered ${response.status} for the gist`);
    return response.json();
  };

  const [file] = Object.values((await request()).files);
  if (file.content === content) return false;
  await request({
    method: 'PATCH',
    body: JSON.stringify({ files: { [file.filename]: { content } } }),
  });
  return true;
}

async function main() {
  const {
    GOODREADS_USER_ID: userId,
    GIST_ID: gistId,
    GH_TOKEN: token,
    TIME_ZONE: timeZone = 'America/Los_Angeles',
  } = process.env;
  const dryRun = process.argv.includes('--dry-run');
  if (!userId) throw new Error('GOODREADS_USER_ID is not set');

  const state = JSON.parse(await fs.readFile(STATE_FILE, 'utf8'));
  const [newestFirst, oldestFirst, reading] = await Promise.all([
    fetchShelf(userId, 'read'),
    fetchShelf(userId, 'read', { order: 'a' }),
    fetchShelf(userId, 'currently-reading'),
  ]);

  const date = localDate(new Date(Date.now() - RUN_INTERVAL_MS), timeZone);
  const nextState = updateState(state, newestFirst, oldestFirst, reading, date);
  const content = render(nextState, lastRead(nextState, newestFirst), reading, date);
  console.log(content);
  if (dryRun) return;

  // Saved before the gist so that a GitHub problem cannot lose a date.
  await fs.writeFile(STATE_FILE, `${JSON.stringify(nextState, null, 2)}\n`);
  if (!gistId || !token) throw new Error('GIST_ID or GH_TOKEN is not set');
  const changed = await updateGist(gistId, token, content);
  console.log(changed ? '\nGist updated' : '\nGist already up to date');
}

module.exports = {
  fetchShelf, lastRead, localDate, monthsBefore, parseShelf, render, updateGist, updateState,
};

// Any failure leaves the gist as it was and fails the run, so GitHub sends an email.
if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
