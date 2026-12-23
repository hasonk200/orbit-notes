# Orbit

A personal, local-first notes and life manager built on typed objects (Pages, People, Projects, Books, Ideas, Meetings, Daily Notes and your own custom types), with links, backlinks, tasks, a calendar, tags, search and a graph.

## Run

```
npm install
npm run dev
```

Then open http://localhost:5175. To build a production version, run `npm run build` (the output goes to `dist/`).

## Where your data lives

Everything is stored in your browser's IndexedDB for this address (`localhost:5175`). Back up regularly:

- **Settings → Export .zip backup**: a versioned archive with `data.json` plus a `media/` folder of images.
- **Settings → Backup to a local folder** (Chrome/Edge): writes dated zips to a folder you choose, keeps the newest 14, and backs up quietly once a day.
- **Settings → Import backup**: replaces all current data with a backup.

## Writing

Choose **English** or **繁體中文** in **Settings → Appearance → Language**. Search finds Chinese phrases inside unspaced text and supports mixed Chinese and English queries. Date shortcuts accept both `@tomorrow` and `@明天`.

| Type | Does |
| --- | --- |
| `/` | Command menu: headings, lists, tasks, quote, code, divider, image |
| `[[` | Link to an object, or create a new one |
| `#` | Add a tag |
| `@` | Insert a date; inside a task it sets the due date (`@today`, `@tomorrow`, `@fri`, `@2026-12-24`, `@+3`) |
| `[ ] ` | Start a task |
| `#待辦` / `#專案任務` (or `#todo` / `#task`) | Make the line a to-do or project task without turning it into a checkbox; tick the tag to finish it |
| Paste / drop an image | Compressed and stored as a binary blob |

## Shortcuts

- `Ctrl+K`: search and commands
- `Ctrl+Shift+D`: today's note
- `Ctrl+\`: toggle the sidebar
- `Alt+Click` a link: open it in split view

## Connect AI to Orbit

Sign in to Orbit and turn on Cloud Sync. AI tools use the synced copy of your account. Changes appear in Orbit through normal cloud sync. Choose **Settings → AI access** to approve a client for read-only or read/write access, issue an API token, revoke a connection, inspect previous versions or undo an AI change.

- **MCP** uses the service URL followed by `/mcp` and OAuth with PKCE. Add that address to a compatible MCP client. During connection, Orbit shows the Firebase account, the requesting client and its callback host. Read-only connections see only read tools.
- **HTTP API** uses `POST /api/v1/<operation>` with a JSON body and `Authorization: Bearer <token>`. Create a scoped token in Orbit settings. It is displayed once and expires in 30 days. The same token also works on `/mcp` for clients that send a header, for example `claude mcp add --transport http orbit <service-url>/mcp --header "Authorization: Bearer <token>"`. MCP access tokens apply to the MCP endpoint and renew through OAuth for up to 90 days, unless you revoke the connection earlier.
- Start with `get_ai_context`: it returns the **AI handbook** (note id `ai-handbook`), the user's standing instructions for AI apps, with the notes AI sessions left there. Each note also carries folded **AI notes** kept apart from its body: `get_note` returns them as `ai_notes`, and `add_ai_note` adds one (with `note_id`, or without it for the handbook).
- Orbit has two spaces: **My space** and the **AI workspace** (switch with the pill in the top-left corner). Notes an AI app creates go to the AI workspace unless it sets `space: "me"`; notes it edits stay where they are. AI apps keep the workspace tidy with three fixed places: one **AI log** per day (`log_ai_work` adds an entry with what was done, which notes changed, what is left and what the user should check), two kinds of **AI to-do** (`confirm` waits for the user, `next` is left for the next AI session; `get_ai_context` returns the open ones) and **AI documents** for reports and drafts (`create_note` with `type_id: "ai-doc"`).
- Use `search_notes`, `get_note`, `list_tasks`, `list_routines`, `list_changes` and `get_change` to read. Write operations include `create_note`, `log_ai_work`, `append_to_note`, `append_daily_note`, `update_note`, `add_task`, `update_task`, `complete_routine`, `trash_note`, `restore_note` and `undo_change`. Text you write is read as Markdown. `update_note` can rename a note, insert lines after or before a given line (`insert_text`), swap one fragment (`replace_text`) or rewrite the whole body (`replace_body`). The MCP tool list describes the arguments. Search and task lists return a cursor if there is more to scan. Routines (the Routines page) are not stored in notes: `list_routines` reads them with their schedule, today's state and streak, and `complete_routine` checks one off for a day (undo with `undo_change`). A monthly routine can have a reminder lead time: it is due that many days before its day, and a check-off then counts for that day. A routine can be a heads-up (`kind: "heads_up"`, e.g. "the card statement is out"): `complete_routine` is then the user's "Got it", and it drops off after its day. For date ranges, daily notes use their local calendar date and other notes use the UTC date of their latest edit.
- Each write requires a unique UUID in `request_id`. Reuse it only to retry the same write with the same connection. Editing, trashing or restoring a note requires the current `version` returned by a read. Appending to an existing note uses a transaction on the latest synced content. AI deletions go to Trash. Undo applies the saved previous version only while the current synced version matches the change being undone. Undoing a creation moves the new note to Trash.

### Deploy the integration

1. Install the app and Functions dependencies with `npm ci` and `npm --prefix functions ci`. Use Node 22 for the deployed function. Enable Firebase Cloud Functions billing on the existing Orbit project and sign the Firebase CLI in to an account with deployment access. The function's runtime service account needs Firestore read/write and Firebase Authentication user lookup (typically Cloud Datastore User and Firebase Authentication Viewer).
2. Copy `functions/.env.example` to `functions/.env`. Set `ORBIT_SERVICE_URL` to the root HTTPS URL of the backing Cloud Run service (typically `https://orbitapi-<project-number>.northamerica-northeast2.run.app`). Use the project **number**, or an HTTPS domain you mapped to that service. The root URL serves the OAuth discovery endpoints. Set `ORBIT_APP_URL` to the matching Orbit frontend. Set `ORBIT_AI_REDIRECT_URIS` to the exact callback URL from your AI client's connection settings. Separate multiple URLs with commas. For ChatGPT (developer mode, custom MCP app with OAuth), add `https://chatgpt.com/connector_platform_oauth_redirect`: Orbit supports RFC 9207 issuer identification (`authorization_response_iss_parameter_supported`), so ChatGPT uses this one stable callback for every person who connects instead of a new URL per connector. Gemini user-bound MCP clients may register six callbacks only when all six exact URLs are configured: the three official `oauth-redirect`, `oauth-redirect-sandbox`, and `oauth-redirect-test` hosts under `googleusercontent.com`, each with both `/r/` and `/a/` followed by the same `user_bound_custom-mcp-...` integration ID. This does not add any callbacks or change OAuth consent; all other clients remain limited to five.
3. Run `firebase deploy --only functions:orbit-ai` against the existing Orbit Firebase project. The predeploy command builds the function. Check `/.well-known/oauth-protected-resource/mcp` at the configured service origin.
4. Set `VITE_ORBIT_AI_URL` to the same HTTPS service URL in the frontend `.env.local`, alongside its existing Firebase web configuration, then publish the frontend through the existing GitHub Pages deployment workflow. Configure the MCP client with `<service-url>/mcp` and OAuth Dynamic Client Registration.

The backend keeps credentials and audit copies in server-only Firestore collections. API token values are stored as hashes, and the service derives the account from verified Firebase sign-in or a scoped token. For periodic cleanup, enable Firestore TTL on `expireAt` for the `orbitAiRequests`, `orbitAiCodes` and `orbitAiTokens` collection groups. Change history is retained separately.

### Verify with local emulators

```sh
npm --prefix functions run check
npm --prefix functions run build
npm exec --yes --package=firebase-tools -- firebase emulators:exec --project demo-orbit-ai --only firestore,auth "npm --prefix functions test"
```

The emulator tests create temporary accounts and cover API permissions, account isolation, version checks, safe retries, undo and the MCP OAuth connection.

- [Native note links, tags and dates in AI writes, paste and Markdown](docs/NATIVE_REFERENCES.md)
