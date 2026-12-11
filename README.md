# PDF Merger

Merge PDFs and JPG/PNG images in your browser: reorder files or single pages,
choose pages, rotate, add page numbers or a watermark, preview and download.

## Run it
Unzip, keep the folder structure, and open `index.html` in Chrome, Edge or Firefox.

## Host on GitHub Pages
1. Create a repository (for example `pdf-merger`).
2. **Add file → Upload files**: drag in `index.html`, `style.css`, `app.js`,
   `README.md` and the whole `lib` folder. Commit.
3. **Settings → Pages → Deploy from a branch → main / (root) → Save**.
4. After a minute or two: `https://<your-username>.github.io/pdf-merger/`

On a free GitHub account the repository must be public. That publishes the code only.
Never upload your own PDFs to the repository.

## Privacy
- No uploads, analytics, cookies or browser storage. Libraries are included locally.
- A Content Security Policy in `index.html` blocks the page from sending data.
- To check: load the page, turn off the internet, then merge. Everything still works.
- It cannot protect against an unsafe device or browser extensions that can read pages.

## Limits
- Password-protected or restricted PDFs are rejected.
- Digital signatures do not stay valid after merging. Keep the originals.
- Bookmarks are not carried over.
- Very large files may make the page pause while it works.

## Libraries
pdf-lib 1.17.1 (MIT) and PDF.js 3.11.174 (Apache 2.0). See `lib/`.
PDF.js is run with `isEvalSupported: false`, which closes a known issue
(CVE-2024-4367) in this version. Keep that setting.
