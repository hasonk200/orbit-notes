# Native references in Orbit

Write `[[note_id]]` or `[[note_id|old label]]` to link to an **existing, visible** Orbit object. Use the ID returned by Orbit, not a guessed title. Orbit shows its current icon and title, and the source appears in Backlinks. References cannot create a note. Missing, trashed, deleted and other-account targets stay literal. AI connections also cannot link private notes; the signed-in owner may link their own private notes exactly as in the manual picker. AI reads redact unavailable native targets (including private ones) instead of returning the target ID. Local backup/Markdown exports remain owner-controlled files, not public sharing. Each API write accepts at most 100 distinct reference targets.

Use `#支出` for an indexed tag and `@2028-02-29` for a date chip. Separate a tag/date from preceding words with whitespace or suitable punctuation. Code spans, code blocks, URLs, Markdown link labels, hexadecimal colours, plain numeric hashtags and invalid calendar dates stay text. Escape a literal marker with a backslash (for example `\#支出` shows #支出 as ordinary text). Explicitly tag an ambiguous English or numeric name with `#{fee}`, `#{decade}` or `#{123}`; plain hex colours such as `#fff` and numeric identifiers such as `#1` stay text. Native ambiguous tags export with braces, so their round trip is lossless. In Markdown tables, prefer `[[id]]` (or escape the alias separator as `[[id\|label]]`).

These conventions apply to HTTP and MCP note creation, daily and ordinary appends, insertion, body replacement, task creation/renaming, editor paste and local Markdown import. Exact-text replacement and table-cell replacement retain their literal semantics: clients must explicitly opt into `format: "orbit"` for the **replacement**, not the search string. Replacing the entire body is still destructive, not a migration. An existing note or old plain text is never silently rewritten. External HTML preserves paragraph, list, table, bold/italic and hyperlink markup; only actual references in its literal text are transformed. Orbit rich clipboard data retains its structure; Markdown copies use the stable ID rather than a possibly outdated human label.

AI read-back uses the same canonical reference spelling for insert/delete anchors and block outlines.

## Verification without production data

1. Run `npm test`, `npm run build`, `npm --prefix functions run check` with project dependencies installed.
2. Run the Functions suite against the local Auth and Firestore emulators only: `firebase emulators:exec --project demo-orbit-ai --only auth,firestore 'npm --prefix functions test'`. The suite starts the app's HTTP/MCP routes for synthetic accounts.
3. Run `python tests/browser/orbit_references.py` (Playwright + Chromium, or set `CHROMIUM_PATH`). Uses a clean IndexedDB under localhost, blocks external traffic, exercises desktop/mobile paste, reload, backlink and tag navigation. `ORBIT_QA_SCREENSHOTS` optionally names an output directory.
4. Optional **read-only** inventory of old diary text: `node scripts/preview-orbit-references.mjs ./your-existing-backup.zip 2026-12-22 2026-12-23`. Runs locally; prints only counts, does not contact any service, edit the backup, or migrate notes. This inventories independent unmarked text runs; markers split across rich-text runs and strings in code/URL marks are not candidates.

Functions deployment and the corresponding frontend release are separate from this change. No production migration is supplied.
