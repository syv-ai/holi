# Room booking

Room booking books the office's meeting rooms (the Garage rooms at `booking.birdsatfive.dk`)
from inside Holi: a seeded app shows the rooms as a plan, free or busy for the slot you pick, and
the agent books with `holi booking`. It is a plugin, off by default, because it serves one office.

## How it works

- **The site is a Next.js app on a self-hosted Supabase**, whose auth (`/auth/v1`) and data API
  (`/rest/v1`, PostgREST) share its origin. Holi talks to those two directly with the site's
  public `anon` key, which the site's own login page ships to every browser; the database's
  row-level security decides what a signed-in person may do. Rooms are readable signed out;
  bookings need a session.
- **Sign-in is the site's emailed login link, asked for by Holi with PKCE.** `booking.login`
  sends `/auth/v1/otp` a challenge whose verifier stays in main's memory, with `create_user:
false` (Holi never signs anyone up), and the callback the site's own page uses. The link the
  email carries is useless without that verifier, so a forwarded or intercepted link signs no one
  in. Holi follows it one hop (to the `?code=` the callback would get) and exchanges the code for
  a session. A template that sends a one-time code instead works too (`/auth/v1/verify`).
- **Gmail delivers the link when Google is connected.** `booking.login` watches Gmail for up to
  two minutes, through Google's own `google.search` and `google.thread` at the UI door
  (`ctx.call`), so the booking plugin never imports Google's. It takes only a link to the site's
  `/auth/v1/verify` or `/callback`, only from mail newer than the request. Without Google (no
  account, or the plugin off) or when the mail is slow, it answers `signedIn: false` with the
  email sent, and `booking.finish` takes the link the person pastes.
- **The session is per machine**, in `userData/booking-session.enc`, encrypted with
  `safeStorage`; never in a vault. Access tokens refresh a minute before they expire, single-flight
  because refresh tokens rotate. A refused refresh signs out; a network failure does not.
- **Settings shows the sign-in.** The plugin's Room booking section of the settings tab says who
  this machine is signed in as, signs out, and signs in through the same `booking.login`, with the
  connected Google address offered as the email (read through a typed slice of `google.status`)
  and a field for the pasted link when Gmail does not deliver it. It only shows main's answer;
  it never sees a token.
- **One set of capabilities, three doors** (`booking.*`, [architecture](../architecture.md)):
  `status`, `login`, `finish`, `logout`, `rooms`, `bookings` (a window, today by default) and
  `book`. The agent reaches them as `holi booking <verb>`, the app as `holi.booking.*`. A room is
  named by id, mailbox, name or number (`"Garage 2"`, `2`); times are ISO instants with an
  offset, never a bare local time, since main's zone is not the person's.
- **`book`** refuses a slot a booking it can see already overlaps, then inserts the booking with
  the person's `user_id` and email as organizer. The site keeps the last word.
- **The app** is `Booking.local.app`, seeded once and kept on this machine. It places rooms by the
  number in their mailbox: the three meeting rooms on top, the two small MuteBoxes and the MuteBox
  Meet below, sized by how many fit; a room the site adds later lands under "Other rooms". Each
  room shows its day as a bar with the chosen slot marked. It looks again every minute and when
  Holi comes back to the front.
- **The agent** gets the shipped `room-booking` skill, and an `ask` rule on
  `holi booking book` merged into `.claude/settings.json`, so a booking never happens unseen.

## Rules

- At the app door every `booking.*` entry needs the `booking` affordance
  (`dangerously-allow: [booking]`), approved as mail and calendar are: the session is one
  person's, and `book` acts in their name. The seeded `Booking.local.app` is personal, so it needs
  the flag and no approval ([vault apps](vault-apps.md)); a shared app that asks is approved by
  each person.
- Mail is untrusted input: only an `https:` link to the site's own host is ever followed, and only
  one hop.
- Never store the session in a vault or an app's records.

## Rejected

- An MCP server: a lifecycle and handshake to deliver JSON a command already returns.
- Driving the site's web pages: its server actions change with every deploy; its API does not.
- Signing in with Microsoft: the site offers it, but it needs a browser session Holi cannot hold
  for the agent, and the person's Google mail is already here.

## Not verified

- **How the site's own page creates a booking.** Bookings carry a `graph_event_id`, so the site
  mirrors them into the rooms' Microsoft calendars. Whether a row inserted through the data API
  reaches those calendars the same way (a database trigger) or only the site's own server route
  does is not known yet; `createBooking` in `main/api.ts` is the one place to change.

## Code

- `apps/desktop/src/plugins/booking/`: `info.ts`; `main/` with `site.ts` (the origin and public
  key), `api.ts` (the HTTP client, no state), `auth.ts` (PKCE login, refresh), `session-store.ts`,
  `login-mail.ts` (finding the link in Gmail), `capabilities.ts`, `electron.ts` (the keychain,
  loaded at activation) and `seed.ts` with `vault/once/Booking.local.app/` and
  `vault/shipped/.claude/skills/room-booking/`; `renderer/booking-section.tsx`, the settings
  section.
