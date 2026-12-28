# Lead Board Web

Standalone version of José's lead boards. Anyone with a link can open a board,
type their name and their personal invite code, and see the live leads.
No Muse account, no sign-in service, no external accounts.

## Run it

```bash
cd ~/workspace/lead-board-web
node server.js
```

Serves on the port in `config.json` (default 8790). Data persists in
`leadboard.db` (SQLite, created on first run). On first run the Sovy board is
seeded with the real leads from `~/workspace/lead-board-imports/` in staging,
and every board gets its starter groups.

## Boards

- `/b/sovy` Sovy Realty · `/b/ao1` AO1 Commercial (roofing, Houston East & Southeast; on first start with an empty AO1 board, staging is seeded with the 164 researched commercial target accounts) · `/b/jana` Jana (home warranty)
- `/b/jessika` Jessika · `/b/sabi` Sabi (KB Home) · `/b/elect` Elect Home Care Texas
- `/` lists all six.

## Access

- **Members** join on the board page with name + invite code (per-person code
  from the back office, or the board's general code). A per-person invite link
  looks like `{baseUrl}/b/sovy?code=XXXXXX` and pre-fills the code, so the
  person only types their name.
- **Back office** (José): "Back office sign in" on the board page, admin code
  from `config.json` (`adminCode`). Each board's code can be changed in its
  Settings, along with the Base URL used to build invite links, the round
  robin grab window, and the welcome note.
- **Blocking**: in the back office Members list, Block cuts a member off at
  once (code stops working, live sessions end, no leads, cannot rejoin).
  Unblock restores them.

## Notes

- Round robin: when a lead is Assigned from staging it is offered to the next
  member in line for the grab window; unclaimed after that it opens to everyone.
- Contact details hidden inside a lead are only shown to the person who
  grabbed it and to the back office.
- Hosting it publicly is a separate step (not done here).
