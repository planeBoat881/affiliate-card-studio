# Affiliate Card Studio

A local desktop app for building shareable link cards. You pick an image, title, and HTTPS destination; the app crops the image to 1200×630 JPEG and writes a static-site ZIP with 8-character short paths, optional cushion pages, and a way to retire old links.

The app runs entirely on your computer. It does not call external APIs, open third-party dashboards, or upload anything for you. After you export a ZIP, host it on a static site you control and register that site’s HTTPS origin so the app can display share URLs.

## Requirements

- Node.js 22 or later
- npm

## Run

```bash
npm ci
npm run typecheck
npm run lint
npm test
npm run build
npm start
```

Library data, exports, and backups are stored under `~/AffiliateCardStudio` by default. Set `ACS_DATA_DIR` to use another folder.

## Scripts

| Command | Purpose |
| --- | --- |
| `npm test` | Unit tests for card data, ZIP export, and backups |
| `npm run test:e2e` | Optional Electron UI tests |
| `npm run package` | Windows portable ZIP under `release/` |

## License

MIT
