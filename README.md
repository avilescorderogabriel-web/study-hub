# Study Hub

A small personal study and task app. This repo holds only the app code (plain HTML, CSS and
JavaScript, no build step). All data lives in a separate private repo that the app reads and writes
through the GitHub API, so this public repo contains nothing personal.

## How it works

- GitHub Pages serves this repo as a website.
- On first visit, each device asks for a fine-grained GitHub token limited to the private data repo
  with **Contents: Read and write**. The token is stored only in that browser.
- The app loads JSON files from `data/` in the data repo and saves changes back as commits, so the
  data repo's history is a full undo log.
- If two devices edit at the same time, the app merges changes task by task.
- Offline edits stay on the device and upload when the connection returns.

## Files

| File | Purpose |
|---|---|
| `index.html` | Page shell |
| `app.js` | All app logic |
| `style.css` | Styles (light and dark mode) |
| `manifest.webmanifest`, `*.png` | Lets you add the app to a phone home screen or dock |

## Making a token

1. GitHub > Settings > Developer settings > Personal access tokens > Fine-grained tokens > Generate new token.
2. Repository access: Only select repositories, then pick the data repo.
3. Repository permissions: Contents: Read and write.
4. Set an expiration (one year works) and generate.

Revoke a token at any time on that same page.

## Publishing

`main` and `gh-pages` hold the same code. Push to both (`git push origin main main:gh-pages`) so the
site updates whichever branch Pages is set to serve.
