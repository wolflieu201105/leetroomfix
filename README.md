# LeetRooms Lite

A small from-scratch LeetRooms-style project:

- Node.js HTTP + WebSocket backend
- Settings-based room generation and joining
- Room chat and player presence
- Standalone test app at `/app`
- Chrome extension that injects a packaged panel into LeetCode problem pages

This is intentionally simpler than the original LeetRooms repo. It has no database, OAuth, Redis, or Chrome Web Store build pipeline yet.

## Run Locally

```sh
npm install
npm run dev
```

Open the app directly:

```text
http://localhost:3000/app
```

Open it in two tabs, create/join the same room, and send messages.

Use **Settings** to choose Easy/Medium/Hard counts and topic filters, then **Generate room** to create a room with non-premium LeetCode questions. **Join room** only joins an existing room code; it does not create missing rooms.

Generated room questions appear above the chat. Easy questions are green, Medium questions are yellow, Hard questions are red, and each question opens its LeetCode page.

Rooms include a scrollable dashboard. Player names are columns, generated questions are rows labeled `Q1`, `Q2`, etc., `-` means not submitted, `!` means attempted but not accepted, and `✓` means accepted. When a player accepts every generated question, the room announces their finish time in `hh:mm:ss`.

The extension saves the active room in `chrome.storage.local` and automatically rejoins it after LeetCode navigation or panel reloads. Leaving a room clears that saved room.

The extension also stores a stable local identity. Rejoining with the same identity updates the existing room member instead of creating a duplicate player. If the user changes their display name, the room member name updates.

Empty rooms stay available for 5 minutes. If nobody rejoins and no new chat/submission activity happens in that window, the backend deletes the room.

## Load The Extension

1. Open Chrome.
2. Go to `chrome://extensions`.
3. Enable **Developer mode**.
4. Click **Load unpacked**.
5. Select this folder:

```text
extension/
```

Then visit a LeetCode problem page:

```text
https://leetcode.com/problems/two-sum/
```

The extension injects a right-side LeetRooms Lite panel. The panel is loaded from the extension package, so Chrome does not treat LeetCode as directly loading `localhost`.

## Configure Hosted Backend

The extension defaults to:

```text
http://localhost:3000
```

After deploying, click the extension icon and set the backend URL to your deployed host, for example:

```text
https://your-service.onrender.com
```

The extension panel connects to this WebSocket path:

```text
wss://your-service.onrender.com/ws
```

For local development, it connects to:

```text
ws://localhost:3000/ws
```

## Deploy To Render

Push this folder to GitHub, then create a Render Blueprint from `render.yaml`, or create a Web Service manually with:

```text
Build command: npm install
Start command: npm start
Health check path: /health
```

## HTTP Routes

```text
GET /health
GET /api/rooms
GET /app
GET /assets/app.css
GET /assets/app.js
```

## WebSocket Messages

Create a room:

```json
{ "type": "create-room", "name": "Ada" }
```

Join a room:

```json
{ "type": "join-room", "roomId": "AB12CD34", "name": "Ada" }
```

Send a chat message:

```json
{ "type": "chat", "text": "hello" }
```

Leave the current room:

```json
{ "type": "leave-room" }
```

Broadcast a captured LeetCode submission:

```json
{
  "type": "submission",
  "submission": {
    "submissionId": "1234567890",
    "questionSlug": "two-sum",
    "status": "Accepted",
    "accepted": true,
    "url": "https://leetcode.com/submissions/detail/1234567890/"
  }
}
```

## LeetCode Submission Detection

The extension injects `leetcode-listener.js` into the page context so it can observe LeetCode's own `fetch` and `XMLHttpRequest` calls. It currently detects old and current LeetCode shapes:

```text
POST /problems/:slug/submit/
GET  /submissions/detail/:submissionId/check/
POST or GET paths ending in /submit/
POST or GET paths ending in /check/
XHR/fetch responses from /graphql/ that contain submission status fields
```

When a `submit/` request is detected, the listener holds a pending submit flag for 10 seconds. If a final verdict arrives for that submission within that window, the room receives one `Submitted` event followed by one final verdict. If no final verdict arrives, the submit attempt is ignored. Running states such as `RUNNING_TESTS` are always ignored.

If LeetCode changes those endpoints, update `extension/leetcode-listener.js`.

## Limits

Room state is stored in memory. That is fine for demos and one Render instance. For production, add Redis or a database before scaling to multiple backend instances.
