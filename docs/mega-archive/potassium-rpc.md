# Potassium Discord Rich Presence

Windows-only, independent of the Discord bot. Reads the selected Potassium editor
tab through Windows UI Automation and talks to the local Discord desktop client
over a named pipe. No Discord user token, bot token, OAuth secret, game injection,
editor modifications, remote debugging, or new npm dependency is used by RPC.

## Setup

1. In Discord Developer Portal, create an application named **Potassium**.
2. Copy `.env.potassium-rpc.example` to `.env.potassium-rpc`, then put the public
   **Application ID** into that separate file:

   ```dotenv
   POTASSIUM_RPC_CLIENT_ID=YOUR_APPLICATION_ID
   ```

   Do not reuse or rename the existing bot application. A separate application
   keeps its name and settings unchanged.
3. Open Discord desktop and Potassium. Enable activity sharing in Discord's
   Activity Privacy settings if it is disabled. Offline/invisible mode may hide
   the presence from others.
4. Run `npm run rpc:potassium` in the project directory. Keep that process running.
   Stop it with Ctrl+C. Nothing is added to Windows startup automatically.

Example (the application supplies the **Potassium** heading):

```text
Potassium
editing example_script
Luau · 3 scripts open · Unsaved
00:42 elapsed
```

The elapsed timer starts when this watcher first observes the current Potassium
process. It is not a count of keystrokes or a claim about time actively typing.

The watcher refreshes the application's current icon from Discord's public app
metadata at startup and uses that icon in the activity. No authentication is sent
for this lookup. Optionally, upload a separate Rich Presence asset and set
`POTASSIUM_RPC_LARGE_IMAGE` to its key to override the app icon. The heading is the registered application's name;
changing a string in this script cannot rename another Discord application.

## Diagnostics

- `npm run rpc:potassium:probe`: print the real selected tab metadata and the
  activity payload, without connecting to Discord and without requiring an ID.
- `npm run test:potassium-rpc`: unit tests and a fake local IPC server. These
  tests do not change your live Discord status.

The reader polls every two seconds. Activity changes are coalesced to at most one
publication per ten seconds; clearing a closed/stale editor is not delayed by
that throttle. Discord disconnects are retried every fifteen seconds. A separate
local named-pipe lock prevents duplicate watchers for the same Application ID.

## Privacy and limitations

- Only tab-control labels, selection state, process ID, script count, and the
  unsaved marker are read. Editor text, uploaded scripts, clipboard, credentials,
  browser databases, and filesystem script contents are not read.
- The RPC launcher reads only `.env.potassium-rpc`, not the bot's `.env`. Its
  PowerShell reader receives a minimal environment without bot/API credentials.
- Script names are intentionally visible to people who can see your activity.
  Directory components are stripped before publication. Avoid sensitive filenames.
- A home tab shows `Browsing scripts`; unreadable UI shows `Editor open`, rather
  than inventing a filename. A missing/stale reader clears its previous status.
- Closing Potassium clears this watcher's presence. An abrupt process kill closes
  its RPC connection; normal Ctrl+C also explicitly requests a clear.
- If Potassium changes its accessibility tab labels, the reader may need an
  update. This has been checked against the currently installed editor.
- The real editor window is selected explicitly, so minimizing Potassium does
  not switch the reader to Tauri's event-only helper window.

Protocol reference: https://docs.discord.com/developers/topics/rpc
