# Family Hub tests

These check the app without touching your real family data.

- `merge.test.js`: checks how changes from two phones are combined. Run `node tests/merge.test.js`.
- `two-phones.test.py`: opens the app twice against a fake Firebase and makes both phones add, tick, delete and edit at the same moment. Run `python3 tests/two-phones.test.py` (needs Playwright).

Netlify ignores this folder; it doesn't change the app.
