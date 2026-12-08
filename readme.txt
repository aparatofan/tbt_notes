=== TBT Notes ===
Contributors: thebluetree
Requires at least: 6.0
Tested up to: 6.5
Requires PHP: 7.4
Stable tag: 1.23.0
License: GPLv2 or later
License URI: https://www.gnu.org/licenses/gpl-2.0.html

Per-class lesson notes for The Blue Tree. A teacher writes notes; each student sees only their own class, in a slide-out side panel.

== Description ==

TBT Notes lets a teacher write per-class lesson notes and lets logged-in students
read the notes for the class they are assigned to, in a slide-out side panel.

* Students see a read-only view of their own class only (enforced server-side).
* The teacher manages classes, assigns a student, and writes notes inline with a
  rich-text editor that autosaves as you type.
* Formatting: bold, italic, three highlight colours, links (open in a new tab),
  and nested numbered/bulleted lists.
* The editor (Quill) is self-hosted — no external CDN or third-party service.

The visibility rule is the security model: a student sees a class if and only if
they are the assigned student. Notes are stored in custom tables so nothing leaks
through WordPress's public surfaces. Authoring rights are gated by the
`manage_tbt_notes` capability (granted to administrators), so a future teacher
role can be added without code changes.

== Installation ==

1. Upload the `tbt-notes` folder to `/wp-content/plugins/`, or install the zip via
   Plugins > Add New > Upload.
2. Activate the plugin through the Plugins menu. This creates the database tables
   and grants the management capability to administrators.
3. Log in as the teacher, open the notes panel from the left edge of the site,
   create a class, assign a student, and start writing.

== Frequently Asked Questions ==

= Can a student edit notes? =
No. Students have read-only access, enforced on the server.

= Can a student be in more than one class? =
Yes, since 1.27.0. She reads the notes of every class she belongs to. Her earliest class is her home class: that is where her completed work is recorded, and it still shows in every class's progress panel.

= Are notes lost if the browser closes mid-lesson? =
No. The editor autosaves as the teacher types.

== Changelog ==

= 1.27.1 =
* Example sentences (Ask AI and expression cards): Maria Skłodowska-Curie is always named in full (never "Marie Curie") and is used only when the item is about her field or her life; the rules now ask for a wider range of scientists.

= 1.27.0 =
* A student can belong to more than one class. Adding her to a second class no longer refuses ("already in another class"); the teacher's student picker says "also in: …" instead. Removing her from a class leaves her other classes alone.
* A student in two or more classes opens on "Your classes" (Page Mode and Overlay Mode) and returns there with the back arrow. A student in one class opens straight into it, as before.
* Each completion is still recorded once, under her home class (her earliest membership), or under a class a server-side caller names with the new optional class_id, if she is in it. The Class Progress panel reads by membership, so her work and her "working now" show in every class she is in.
* Database version 8: the class membership table's primary key becomes (user_id, class_id). The upgrade runs once on the next page load; existing memberships and their dates are unchanged.

= 1.26.0 =
* Pronunciation audio uses Notes' ElevenLabs key from TBT → AI Keys (TBT Hub 1.7.0) when one is set there; otherwise the TBT_NOTES_ELEVENLABS_API_KEY constant as before. Every ElevenLabs call is counted in AI Keys → Spend. Voice, model and cached audio unchanged.

= 1.25.0 =
* Ask AI and expression cards use TBT → AI Keys (TBT Hub 1.7.0) when their rows there have a key: own key and model, low reasoning effort, the Anthropic backup when OpenAI fails, every call in AI Keys → Spend. Same prompts, schema and parsing; without Hub or those keys the old constants and Responses API path run unchanged.
* Expression cards: the default model (no constant, no AI Keys) is now gpt-5.6-luna; gpt-5.4-nano is shut off on 1 April 2027.

= 1.23.0 =
* One-click filter chips replace the Show dropdown and colour squares in the teacher toolbar; a five-colour highlight pie in the margin replaces the armed-colour dot; Copy button on expression cards copies the example sentence.

= 1.22.0 =
* Students who are not in a class now have their finished work recorded (no class, no teacher), so TBT Results can show it.
* New: tbt_notes_record_activity() lets another plugin record finished work from the server, and the tbt_notes_activity_recorded action fires after every recorded row.

= 1.21.1 =
* Fix: pressing Escape (or Alt+0 / ✕) after typing with a highlight colour
  armed froze the page. The armed colour is now re-applied after Quill
  finishes its own update instead of from inside it.
* Example sentences are simpler: one clear idea, a connector only when the
  sentence genuinely needs one, and a final check that each sentence makes
  sense on its own.

= 1.21.0 =
* Example sentences on expression cards and in the AI shortcuts (Define,
  Example, Compare, Thesaurus, Collocations) follow the same rules as Swipe:
  meaning first, real people, places and works, everyday situations with
  Alita, Pete, Sven and Kat, varied connectors, and the student's profile
  in one-to-one classes.

= 1.20.0 =
* Class strip: Back to top and new Refresh button moved next to the back
  arrow; right-hand buttons reordered to Settings, Print, Search, Lessons.

= 1.19.0 =
* Search in notes (teacher, Page Mode): a magnifier in the class strip opens
  a search row with three scopes: This note, This class and All classes
  (new REST route GET /search, scoped to the classes the teacher manages).
  Matches ignore case and Polish accents. Marks in the open note never change
  the note or trigger a save. Students and Overlay Mode are unchanged. No
  schema change.

= 1.18.7 =
* AI assistant: the Questions shortcut is replaced by Grammar. It gives a
  short guided-discovery explanation of a grammar point: three examples to
  notice (everyday and business), the rule, a common mistake, and two
  practice items with answers. No schema change.

= 1.18.6 =
* Student view, Useful expression filter: the Generate card button now sits
  on the same line as the expression, as Generate audio does under
  Pronunciation, instead of below it. No schema change.

= 1.18.5 =
* Class Progress checks for completed work every five seconds instead of ten,
  so a finished task shows up sooner. The slow-down after a failed request
  and the pause in a background tab are unchanged. No schema change.

= 1.18.4 =
* Administrators (manage_options) are no longer held to the hourly AI limits
  for AI Quick Note, expression cards or pronunciation audio, and accumulate
  no counter. The new `tbt_notes_rate_limit_exempt` filter can switch the
  exemption off. The AI Quick Note limit for everyone else rises from 20 to
  60 requests per hour; expression cards (50) and audio (30) are unchanged.
  No schema change.

= 1.18.2 =
* Page Mode reopens the class and lesson you were working on when you come
  back through the menu in the same browser tab (e.g. Notes -> Swipe -> Notes),
  not only on a refresh. The last synced hash is kept in sessionStorage and used
  when the URL has none; a URL hash still wins. A new tab still opens on the
  class library. Also fixes the loading render clearing the hash before it was
  read. Overlay Mode is unchanged. No schema change.

= 1.18.1 =
* A lesson row now shows one icon per contributing tool instead of a single
  icon for everything. Each icon has its own tooltip, its own count and its own
  panel; opening one closes the other. A contributing group may name that
  tooltip with a new optional `action` field; without it the row keeps the
  existing "Pokaż fiszki". No schema change.

= 1.18.0 =
* Notes gained a small read-only API and a mount point for other TBT tools.
  Another plugin can now ask Notes whether a user may see a given note, which
  classes a teacher manages, and what a set of notes are called, instead of
  reading Notes' tables or re-deciding who owns what for itself. Alongside it,
  a student's open note now carries an empty, unstyled element another tool can
  render into, and an event that fires when the open note changes. Nothing is
  visible on screen and nothing about writing, reading, printing or sharing
  notes has changed; the API only reports permissions, it never grants them.
  The contract is written down in docs/EXTENSION-API.md.

= 1.17.0 =
* For students, the Show bar now stays put at the top of the screen while
  scrolling a long note, so switching between the full note and a highlight
  category no longer means scrolling back up. It pins under the class title
  strip and returns to its place once the note has scrolled past. Teachers and
  overlay mode are unchanged.

= 1.16.0 =
* A refresh now returns to the class and lesson that were open, instead of
  going back to the class library. The open class and lesson are kept in the
  page address, so the browser's Back button behaves exactly as before and a
  lesson address can be copied into a message or a bookmark. Opening someone
  else's link still shows only what that person is allowed to see; the address
  names a lesson, it does not grant access to one. Overlay mode is unchanged.

= 1.15.0 =
* A third starting point in the new-note picker: "Lesson + homework check". It
  is the usual running order with a HOMEWORK CHECK section after Swipe and no
  OPTIONS section. The Lesson template and Empty page are unchanged, and Lesson
  template is still the one pre-selected.
* The gutter dot that shows which highlight colour is armed is now easy to read
  at a glance. It was drawn in the pale highlight colour at low opacity, which
  was close to invisible on white; armed, it now uses a stronger version of the
  same colour. Highlighted text and the colour swatches look exactly as before.

= 1.10.1 =
* The class list header (page mode) takes the shared Admin Bar layout: a
  thin line joins the title, search and button, the search and button have
  fixed widths matching the other TBT tools, the button has no shadow, and
  "Your classes" no longer renders in capitals.

= 1.10.0 =
* The class list (page mode) gets the same one-row header as the other TBT
  tools: Your classes, a search box and Create new class. Search now finds a
  class by any of its students as well as by its name, ignores Polish accents,
  and shows which student matched. Escape or the × clears it, / jumps to it,
  and the search stays in place when you open a class and come back. Overlay
  mode is unchanged.

= 1.9.5 =
* A highlight on bold, italic, underlined, struck-through or linked text now
  survives saving. The colour was being stripped from those words on every save,
  so it vanished from the note after a reload, from the filtered views, and from
  expression and pronunciation cards. Highlights already lost need re-applying.

= 1.9.4 =
* A note can no longer be emptied by a save that goes wrong. The server now
  refuses to write a body that sanitisation collapsed to nothing, and refuses to
  replace a saved note with an empty one unless the teacher genuinely cleared the
  editor. Both cases leave the stored note untouched.
* Pasting a screenshot straight into a note is rejected with a message asking for
  the toolbar image button instead, rather than silently discarding the note. A
  note that is far larger than any real one is rejected the same way.
* The save indicator gains a "Not saved" state. A rejection the browser cannot
  fix by retrying now stops and shows the reason, instead of retrying forever
  behind a "Saving…" label.

= 1.6.2 =
* An armed highlight colour now survives Enter: pressing Enter with a colour
  armed starts the new line in that colour instead of dropping back to plain
  text while the margin dot stayed lit. Only Escape, Alt+0, the clear control
  in the margin palette or re-clicking the armed swatch disarm.

= 1.6.0 =
* The five highlight colours gain a second way to be used: with nothing
  selected, clicking a swatch (or pressing Alt+1-5) arms that colour, and
  everything typed from then on comes out highlighted until the colour is
  changed or cleared. Selecting text and clicking a swatch still works exactly
  as before.
* A faint dot in the editor's left margin tracks the current line and shows
  which colour is armed. Clicking it opens the same five colours plus a clear
  control. Alt+0 and Escape disarm.

= 1.5.0 =
* The class settings screen is rebuilt on the shared TBT components: one centred
  panel on the page canvas, interface text in Roboto, and canonical fields,
  chips and buttons instead of full-bleed inputs on white.
* Creating a class now has an explicit "Create class" step and a "Class created"
  confirmation panel, with "Open class" and "Back to classes" as the next moves.
  Editing an existing class saves in place and confirms with a brief Saved tag.
* Delete class has moved out of the main action row: it is now a quiet text
  button below the panel rather than a full-width red block.

= 1.3.11 =
* A seventh Ask AI shortcut, Collocations. Type a word and get five natural
  B2/C1 collocations, each with a short meaning and an example sentence, ready
  to drop into the note. Text only — same formatting as the other shortcuts.

= 1.3.6 =
* Class-card gradients now vary in direction as well as hue: the same eight
  two-hue pairs across four diagonals, so a wall of cards has 32 looks instead
  of 8. Note that existing class tiles will change gradient, because the
  mapping changed. Nothing else changes — the gradient is decoration and
  carries no meaning.

= 1.3.5 =
* Page Mode: the "+ NEW" lesson button now reads as the same button as
  "+ NEW CLASS", one size smaller, instead of an outline variant. Overlay mode
  is unchanged.

= 1.3.4 =
* Page Mode: a Back to top button in the class strip, next to Show / hide
  lessons. It is always visible rather than appearing on scroll, like the other
  strip controls, and is available to students as well as teachers. It does not
  print.

= 1.3.3 =
* The class strip reads as one line: the lesson header is the same size as the
  class name (22px) instead of a step smaller, and the class name is TBT blue
  while the lesson header stays ink. Both still take the content face, and the
  lesson header keeps its hover/focus treatment so it still reads as editable.

= 1.3.2 =
* The bundled fallback copy of the shared design tokens is back in step with
  TBT-Hub, which now ships and registers the canonical file. The decorative
  palette Notes had been carrying ahead of Hub is part of the shared set, so
  the local copy no longer runs ahead of anything. Nothing changes on screen.

= 1.3.1 =
* Fixed: the class strip's buttons rendered as empty boxes. Page Mode's icon
  colour was losing to the overlay header's white rule, and the print glyph
  (U+2399) is missing from almost every system font. The strip, lesson list and
  class cards now use one drawn icon set that follows hover and focus colours.
* Fixed: the class search field rendered flat white, because the theme styles
  inputs more specifically than the shared `.tbt-input` class. It now shows the
  canonical field surface used across the tools.
* The hero title is larger (40px) and the supporting text takes two lines; the
  `tbt_notes_hero_support` filter accepts one line or several.
* Class-card gradients are richer: two-hue blends across a wider decorative
  palette, and a new hash so consecutive classes no longer step through the
  colours in order.

= 1.3.0 =
* Page Mode (`[tbt_notes_page]`) now matches the canonical TBT design system.
  The plugin renders the shared Tool Hero itself, so the temporary page-builder
  header above the shortcode can be deleted; the eyebrow, title and supporting
  line are all filterable (`tbt_notes_hero_eyebrow`, `tbt_notes_hero_title`,
  `tbt_notes_hero_support`).
* The stylesheet now declares the shared `tbt-components` stylesheet as an
  enqueue dependency, with a bundled fallback registered under the same handle
  if TBT-Hub is inactive (an admin notice says so).
* Plugin-local CSS variables moved out of the shared `--tbt-*` namespace to
  `--tbtn-*`, so Notes can no longer repaint another TBT tool's tokens. The five
  highlight colours keep legacy `--tbt-hl-*` aliases for existing note bodies.
* Class cards use the four TBT domain colours only (decorative identity, never a
  category), with content-face titles in ink rather than blue uppercase.
* On a class view, the class title strip and the editor toolbar now pin below the
  site's fixed menu instead of sliding underneath it, and the class name stays
  visible at every scroll position. The offset is recomputed while scrolling, so
  a menu that shrinks on scroll no longer leaves a gap.

= 1.1.0 =
* Notes now open as a full-screen workspace: the background page no longer
  scrolls while notes are open, and only the notes content scrolls.
* New notes are pre-filled with a default lesson-notes template and a generated,
  editable title ("[class] — Lesson Notes — [date]", or "[class] — [lesson]").
* The browser tab title now reflects the open note so TBT Notes tabs are easy to
  pick out when screen-sharing in Microsoft Teams.
* Lesson Notes launcher is now a round icon button (TBT Blue, white icon) that
  links to the Page Mode workspace and reveals its label with a slide-in-from-left
  animation on hover.
* Classes page redesigned as a responsive grid of branded gradient cards (with a
  decorative TBT logo, class title, and student/note counts), a smaller New class
  button near the header, and clearer spacing below the search field.

= 1.0.0 =
* Initial release: classes, lessons, single-student assignment, server-side
  visibility rule, slide-out panel, Quill editor with autosave.
