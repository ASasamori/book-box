# book-box

Keeps [a pinned gist](https://gist.github.com/ASasamori/36928e4e479ee247b91ff722bba63470) showing the last book I finished on Goodreads, when I finished it, and the rating I gave it. A book I'm currently reading appears too, for its first three months.

Forked from [amorriscode/book-box](https://github.com/amorriscode/book-box).

## How it works

GitHub Actions runs `index.js` every hour, though GitHub can start it late. Each run reads the shelves again, so changes on Goodreads carry over to the gist. It reads the public Goodreads shelf widget, because Goodreads retired its API and its RSS feeds.

- **Dates:** the widget has none, so `state.json` records the day a book first appears on a shelf. Changing a finish date on Goodreads does not change it here. A book marked read without a finish date counts as finished on the day it is first rated or reviewed. To correct a date, edit `state.json`. The number is the one in the book's `goodreads.com/review/show/` link.
- **Failures:** the gist keeps its last good content, the run fails, and GitHub sends an email.
- **Staying on:** GitHub turns off schedules after 60 days without a commit. `state.json` changes at least once a month, which prevents that.

## Setup

1. Set `GOODREADS_USER_ID`, `GIST_ID` and `TIME_ZONE` in `.github/workflows/update-gist.yml`. The Goodreads profile must be public.
2. [Create a token](https://github.com/settings/tokens/new?scopes=gist&description=book-box) with only the `gist` scope and no expiration, and save it as the `GH_TOKEN` repository secret.

To preview the text without changing anything:

```bash
GOODREADS_USER_ID=141124879 node index.js --dry-run
```
