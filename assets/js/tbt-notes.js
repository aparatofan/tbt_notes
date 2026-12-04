/**
 * TBT Notes — front-end application.
 *
 * A full-screen, role-aware notes surface. Inside a class it's a master/detail
 * layout: a collapsible lessons list on the left, the selected lesson on the
 * right (read-only for students, Quill editor with autosave for the teacher).
 * All authority is enforced server-side; this script reflects what the REST API
 * allows.
 */
( function () {
	'use strict';

	var cfg = window.TBTNotes;
	if ( ! cfg ) {
		return;
	}
	var i18n = cfg.i18n || {};

	/* ------------------------------------------------------------------ DOM */

	var root = document.getElementById( 'tbt-notes-app' );
	var launcher = document.getElementById( 'tbt-notes-launcher' );
	var overlay = document.getElementById( 'tbt-notes-overlay' );
	var panel = document.getElementById( 'tbt-notes-panel' );
	if ( ! root || ! panel ) {
		return;
	}
	var content = panel.querySelector( '[data-tbt-content]' );
	var lastOpener = null;

	// Two render modes. "overlay" (default): a fixed slide-out panel opened from a
	// launcher, with body scroll-lock and Escape-to-close. "page": the workspace
	// is rendered inline as normal page content ([tbt_notes_page] shortcode) so the
	// browser window scrolls normally — no overlay, launcher, scroll-lock or modal
	// behaviour.
	var mode = root.getAttribute( 'data-tbt-mode' ) || 'overlay';
	var isPageMode = mode === 'page';

	/**
	 * Tag every ancestor of the app container so the print stylesheet can hide
	 * siblings level by level instead of assuming the app is a direct child of
	 * <body>.
	 *
	 * It IS a direct child in overlay mode — render_container() runs on
	 * wp_footer — and there the loop below does nothing, so print behaviour is
	 * unchanged. Page Mode emits the app from the [tbt_notes_page] shortcode, so
	 * it sits inside the theme's post-content markup; hiding `body > *` there
	 * hides the theme wrapper and the app with it, which is what produced a
	 * blank print preview.
	 *
	 * Marked once at init and never removed: the class has no effect outside
	 * @media print, and the app container does not move for the life of the page.
	 * Deliberately not driven by beforeprint — that event is unreliable in Safari
	 * and would leave Ctrl+P racing the DOM write.
	 */
	function markPrintAncestors() {
		var node = root.parentNode;
		while ( node && 1 === node.nodeType && node !== document.body ) {
			node.classList.add( 'tbt-notes-print-ancestor' );
			node = node.parentNode;
		}
	}
	markPrintAncestors();

	/* ---------------------------------------------------------------- State */

	var state = {
		loaded: false,
		isTeacher: !! cfg.isTeacher,
		studentGeneration: !! cfg.studentGeneration,
		classes: [],
		view: 'root',
		currentClass: null,
		// True while the class settings panel is being used to CREATE a class
		// rather than edit one: same DOM, different heading, support line and
		// primary action (see renderClassSettings).
		classIsNew: false,
		lessons: [],
		loadingLessons: false,
		currentLesson: null,
		// Contributed extras for the open class (see "Class extras" below).
		extras: [],
		extrasClassId: 0,
		extrasOpenGroups: {},
		extrasOpenItem: '',
		// 'l:' + lessonId + ':' + groupKey of the open lesson-row button, or ''.
		extrasOpenRow: '',
		sidebarFolded: false,
		// Page Mode class-list search term, kept for the session so a re-render
		// (delete a class, open one and come back) returns to the same filtered list.
		classFilter: '',
		highlightFilter: 'full',
		// Teacher search in notes (Page Mode). Kept for the session across
		// lessons and classes; never in the hash or in storage.
		search: { open: false, q: '', scope: 'note', current: 0, jump: false },
		error: '',
	};

	var activeSaver = null;
	var unloading = false;
	// Page Mode only: the sticky class-header controller (see initPageStickyHeader).
	var pageSticky = null;
	// The last class announced to the progress panel, as an id and title packed
	// into one key. Compared on every render so the event fires when the open
	// class changes — or when the open class is renamed — and not on every
	// repaint. It starts as null rather than the no-class key so the very first
	// render still fires once and says explicitly that nothing is open.
	var announcedClassKey = null;
	// Page Mode only: the last hash written by syncHash(). Compared on every
	// render so the history API is touched only when the URL actually changes.
	var lastSyncedHash = null;

	/* --------------------------------------------------------------- Helpers */

	function el( tag, cls, text ) {
		var e = document.createElement( tag );
		if ( cls ) {
			e.className = cls;
		}
		if ( text != null ) {
			e.textContent = text;
		}
		return e;
	}

	function clear( node ) {
		while ( node.firstChild ) {
			node.removeChild( node.firstChild );
		}
	}

	/**
	 * Pick a class list per render mode.
	 *
	 * Page Mode is migrated to the canonical TBT components (.tbt-button,
	 * .tbt-input, .tbt-empty, .tbt-notice, .tbt-icon-button); overlay mode has not
	 * been migrated and must keep rendering exactly what it renders today. Every
	 * shared control therefore names both variants here rather than growing a
	 * second copy of the markup.
	 *
	 * @param {string} pageCls    Classes to use in Page Mode.
	 * @param {string} overlayCls Classes to use in overlay mode.
	 * @return {string}
	 */
	function modeCls( pageCls, overlayCls ) {
		return isPageMode ? pageCls : overlayCls;
	}

	var SVG_NS = 'http://www.w3.org/2000/svg';

	/**
	 * Page Mode icon set — one stroked family, drawn rather than typed.
	 *
	 * Typed glyphs were unreliable: U+2399 (the print symbol) is missing from
	 * almost every system font and rendered as nothing at all, and an emoji bin
	 * ignores currentColor, so it could not take the quiet-until-hover treatment
	 * the Style Spec asks of a destructive control. Paths are Feather Icons (MIT).
	 *
	 * @type {Object}
	 */
	var ICON_PATHS = {
		back: [ 'M15 18l-6-6 6-6' ],
		lessons: [ 'M3 6h18', 'M3 12h18', 'M3 18h18' ],
		arrowUp: [ 'M12 19V5', 'M5 12l7-7 7 7' ],
		print: [ 'M6 9V3h12v6', 'M6 18H4a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-2', 'M6 14h12v7H6z' ],
		settings: [ 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1A1.7 1.7 0 0 0 9 19.4a1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1A1.7 1.7 0 0 0 4.6 9a1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z' ],
		close: [ 'M18 6L6 18', 'M6 6l12 12' ],
		search: [ 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z', 'M21 21l-4.35-4.35' ],
		chevronUp: [ 'M18 15l-6-6-6 6' ],
		chevronDown: [ 'M6 9l6 6 6-6' ],
		trash: [ 'M3 6h18', 'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2', 'M10 11v6', 'M14 11v6' ],
		refresh: [ 'M23 4v6h-6', 'M20.49 15a9 9 0 1 1-2.12-9.36L23 10' ],
	};

	/**
	 * Build one of the icons above. Strokes use currentColor, so an icon always
	 * follows its button's hover and focus colours.
	 *
	 * @param {string} name Key in ICON_PATHS.
	 * @return {SVGElement|null}
	 */
	function icon( name ) {
		var paths = ICON_PATHS[ name ];
		if ( ! paths ) {
			return null;
		}
		var svg = document.createElementNS( SVG_NS, 'svg' );
		svg.setAttribute( 'viewBox', '0 0 24 24' );
		svg.setAttribute( 'width', '20' );
		svg.setAttribute( 'height', '20' );
		svg.setAttribute( 'fill', 'none' );
		svg.setAttribute( 'stroke', 'currentColor' );
		svg.setAttribute( 'stroke-width', '2' );
		svg.setAttribute( 'stroke-linecap', 'round' );
		svg.setAttribute( 'stroke-linejoin', 'round' );
		svg.setAttribute( 'aria-hidden', 'true' );
		svg.setAttribute( 'focusable', 'false' );
		paths.forEach( function ( d ) {
			var path = document.createElementNS( SVG_NS, 'path' );
			path.setAttribute( 'd', d );
			svg.appendChild( path );
		} );
		return svg;
	}

	function t( key, fallback ) {
		return i18n[ key ] != null ? i18n[ key ] : ( fallback || '' );
	}

	/**
	 * Case- and diacritic-insensitive text for search: "lukasz" finds "Łukasz".
	 * ł is not a combining mark in Unicode, so it is mapped by hand first.
	 * Same rule as TBT Swipe's library filter.
	 *
	 * @param {string} value Raw text.
	 * @return {string} Folded text.
	 */
	function fold( value ) {
		return String( value || '' ).replace( /[łŁ]/g, 'l' ).normalize( 'NFD' ).replace( /[\u0300-\u036f]/g, '' ).toLowerCase();
	}

	/**
	 * Positional placeholders (%1$d, %2$s …) for translated strings.
	 *
	 * @param {string} template Translated string.
	 * @param {Array}  values   Replacements, in order.
	 * @return {string}
	 */
	function fmt( template, values ) {
		return String( template || '' ).replace( /%(\d+)\$[ds]/g, function ( m, n ) {
			var v = values[ parseInt( n, 10 ) - 1 ];
			return v == null ? '' : String( v );
		} );
	}

	function fmtDate( s ) {
		if ( ! s ) {
			return '';
		}
		var d = new Date( s.replace( ' ', 'T' ) + 'Z' );
		if ( isNaN( d.getTime() ) ) {
			return '';
		}
		try {
			return d.toLocaleDateString( undefined, { year: 'numeric', month: 'short', day: 'numeric' } );
		} catch ( e ) {
			return d.toDateString();
		}
	}

	var MONTHS = [
		'January', 'February', 'March', 'April', 'May', 'June',
		'July', 'August', 'September', 'October', 'November', 'December',
	];

	/**
	 * Parse a stored MySQL GMT timestamp into a Date (today's date as a fallback).
	 *
	 * @param {string} s Timestamp like "2026-06-23 14:30:00".
	 * @return {Date}
	 */
	function parseDbDate( s ) {
		if ( ! s ) {
			return new Date();
		}
		var d = new Date( s.replace( ' ', 'T' ) + 'Z' );
		return isNaN( d.getTime() ) ? new Date() : d;
	}

	/**
	 * Long English date, e.g. "23 June 2026". Used in default/fallback note titles
	 * so they read the same regardless of the visitor's locale.
	 *
	 * @param {Date} d Date.
	 * @return {string}
	 */
	function formatLongDate( d ) {
		d = d || new Date();
		return d.getDate() + ' ' + MONTHS[ d.getMonth() ] + ' ' + d.getFullYear();
	}

	/* ----------------------------------------------------------- Note templates */

	// The starting points offered when a teacher creates a note. Kept as
	// semantic HTML (the editor's native format) so headings and the nested list
	// survive the sanitiser untouched.
	//
	// Once inserted, a template is normal editable content: editing this array
	// never touches a note that already exists.
	//
	// LOAD-BEARING — nested <ol> in LESSON PLAN. It renders as "a." at level two
	// (Quill's own counter(list-1, lower-alpha) in the editor; .tbt-notes-read ol ol
	// in the read view). This only survives a save because the save path uses
	// quill.getSemanticHTML(), which rebuilds real nesting from Quill's flat
	// ql-indent-1 classes. The sanitiser strips class/data-list off <li>, so
	// switching that call to quill.root.innerHTML would permanently flatten every
	// nested list to a single decimal level. Do not change it.
	var noteTemplates = [
		{
			id: 'lesson',
			nameKey: 'tplLessonName',
			nameFallback: 'Template 1',
			descKey: 'tplLessonDesc',
			descFallback: 'Swipe, Drill, HTSI, Lesson plan',
			blank: false,
			html:
				'<h3>SWIPE</h3>' +
				'<ol><li>link</li></ol>' +
				'<h3>DRILL</h3>' +
				'<ol><li>link</li></ol>' +
				'<h3>HOW TO SAY IT</h3>' +
				'<ol><li>function</li></ol>' +
				'<h3>LESSON PLAN</h3>' +
				'<ol><li>Update on work and life<ol><li>one good thing</li></ol></li></ol>' +
				'<h3>LESSON NOTES</h3><p><br></p>' +
				'<h3>NEXT</h3><p><br></p>' +
				'<h3>HOMEWORK</h3><p><br></p>',
		},
		{
			id: 'lesson-hw',
			nameKey: 'tplLessonHwName',
			nameFallback: 'Template 2',
			descKey: 'tplLessonHwDesc',
			descFallback: 'Homework, Lesson plan',
			blank: false,
			html:
				'<h3>HOMEWORK CHECK</h3><p><br></p>' +
				'<h3>LESSON PLAN</h3>' +
				'<ol><li>Update on work and life<ol><li>one good thing</li></ol></li></ol>' +
				'<h3>LESSON NOTES</h3><p><br></p>' +
				'<h3>NEXT</h3><p><br></p>' +
				'<h3>HOMEWORK</h3><p><br></p>',
		},
		{
			id: 'empty',
			nameKey: 'tplEmptyName',
			nameFallback: 'Template 3',
			descKey: 'tplEmptyDesc',
			descFallback: 'Empty page',
			blank: true,
			// One empty paragraph, not an empty string: Quill needs a valid block
			// to place the cursor in, and a truly empty body leaves the editor in
			// an odd state on first focus.
			html: '<p><br></p>',
		},
	];

	// The template pre-selected in the picker.
	var DEFAULT_TEMPLATE_ID = 'lesson';

	function findTemplate( id ) {
		for ( var i = 0; i < noteTemplates.length; i++ ) {
			if ( noteTemplates[ i ].id === id ) {
				return noteTemplates[ i ];
			}
		}
		return noteTemplates[ 0 ];
	}

	/**
	 * Ask which template a new note should start from.
	 *
	 * Mounted on <body> rather than inside the app: in overlay mode the panel is
	 * a transformed, scroll-clipped fixed element and cannot host a fixed child.
	 * The backdrop carries .tbt-notes-app so the --tbtn-* tokens resolve there.
	 *
	 * @param {Function} onChoose Called with the chosen template object.
	 */
	function openTemplateDialog( onChoose ) {
		var previouslyFocused = document.activeElement;
		var chosenId = DEFAULT_TEMPLATE_ID;

		var backdrop = el( 'div', 'tbt-notes-app tbt-notes-dialog-backdrop' );
		var dialog = el( 'div', 'tbt-notes-dialog' );
		dialog.setAttribute( 'role', 'dialog' );
		dialog.setAttribute( 'aria-modal', 'true' );

		var titleId = 'tbt-notes-dialog-title-' + Date.now();
		var title = el( 'h2', 'tbt-notes-dialog__title', t( 'newNoteTitle', 'New note' ) );
		title.id = titleId;
		dialog.setAttribute( 'aria-labelledby', titleId );
		dialog.appendChild( title );

		dialog.appendChild( el(
			'p',
			'tbt-notes-dialog__intro',
			t( 'newNoteIntro', 'Choose how this note starts. You can edit or delete anything afterwards.' )
		) );

		var group = el( 'div', 'tbt-notes-tpl-group' );
		group.setAttribute( 'role', 'radiogroup' );

		var radios = [];

		noteTemplates.forEach( function ( tpl ) {
			var label = el( 'label', 'tbt-notes-tpl' );

			var radio = el( 'input', 'tbt-notes-tpl__radio' );
			radio.type = 'radio';
			radio.name = 'tbt-notes-tpl';
			radio.value = tpl.id;
			radio.checked = ( tpl.id === DEFAULT_TEMPLATE_ID );
			radio.addEventListener( 'change', function () {
				chosenId = tpl.id;
			} );
			label.appendChild( radio );
			radios.push( radio );

			var name = el( 'span', 'tbt-notes-tpl__name' );
			name.appendChild( el( 'span', 'tbt-notes-tpl__tick' ) );
			name.appendChild( document.createTextNode( t( tpl.nameKey, tpl.nameFallback ) ) );
			label.appendChild( name );

			label.appendChild( el( 'span', 'tbt-notes-tpl__desc', t( tpl.descKey, tpl.descFallback ) ) );

			// The preview is the template itself, scaled down by CSS, so it can
			// never drift out of step with what the note will actually contain.
			// tpl.html is a trusted in-file constant, never user input.
			var preview = el( 'div', 'tbt-notes-tpl__preview' );
			if ( tpl.blank ) {
				preview.className += ' tbt-notes-tpl__preview--blank';
				preview.appendChild( el( 'span', null, t( 'tplBlank', 'Blank' ) ) );
			} else {
				preview.innerHTML = tpl.html;
			}
			label.appendChild( preview );

			group.appendChild( label );
		} );

		dialog.appendChild( group );

		var actions = el( 'div', 'tbt-notes-dialog__actions' );

		var cancel = el( 'button', modeCls(
			'tbt-button tbt-button--secondary',
			'tbt-notes-btn tbt-notes-btn--ghost'
		), t( 'cancel', 'Cancel' ) );
		cancel.type = 'button';
		cancel.addEventListener( 'click', close );
		actions.appendChild( cancel );

		var confirm = el( 'button', modeCls(
			'tbt-button tbt-button--primary',
			'tbt-notes-btn'
		), t( 'createNote', 'Create note' ) );
		confirm.type = 'button';
		confirm.addEventListener( 'click', function () {
			var tpl = findTemplate( chosenId );
			close();
			onChoose( tpl );
		} );
		actions.appendChild( confirm );

		dialog.appendChild( actions );
		backdrop.appendChild( dialog );

		backdrop.addEventListener( 'click', function ( e ) {
			if ( e.target === backdrop ) {
				close();
			}
		} );

		function onKeydown( e ) {
			if ( e.key === 'Escape' ) {
				e.preventDefault();
				close();
				return;
			}
			if ( e.key !== 'Tab' ) {
				return;
			}
			// Minimal focus trap: keep Tab inside the dialog while it is open.
			var focusable = dialog.querySelectorAll(
				'input:not([disabled]), button:not([disabled])'
			);
			if ( ! focusable.length ) {
				return;
			}
			var first = focusable[ 0 ];
			var last = focusable[ focusable.length - 1 ];
			if ( e.shiftKey && document.activeElement === first ) {
				e.preventDefault();
				last.focus();
			} else if ( ! e.shiftKey && document.activeElement === last ) {
				e.preventDefault();
				first.focus();
			}
		}

		function close() {
			document.removeEventListener( 'keydown', onKeydown, true );
			if ( backdrop.parentNode ) {
				backdrop.parentNode.removeChild( backdrop );
			}
			if ( previouslyFocused && previouslyFocused.focus ) {
				previouslyFocused.focus();
			}
		}

		document.addEventListener( 'keydown', onKeydown, true );
		document.body.appendChild( backdrop );

		if ( radios.length ) {
			radios[ 0 ].focus();
		}
	}

	/* ---------------------------------------------------------------- Note title */

	/**
	 * The lesson-specific part of a note's title. Uses the editable header when
	 * set; otherwise a safe, dated fallback so even untitled/legacy notes read
	 * sensibly ("Lesson Notes — 23 June 2026").
	 *
	 * @param {Object} lesson Lesson object.
	 * @return {string}
	 */
	function lessonTitlePart( lesson ) {
		var header = lesson && lesson.header ? ( '' + lesson.header ).trim() : '';
		if ( header ) {
			return header;
		}
		var when = lesson && lesson.created_at ? parseDbDate( lesson.created_at ) : new Date();
		return t( 'lessonNotesTitle', 'Lesson Notes' ) + ' — ' + formatLongDate( when );
	}

	/**
	 * The full note title: "[class] — [lesson]". The class name is composed at
	 * display time (never stored on the note) so renaming a class keeps every note
	 * title current.
	 *
	 * @param {Object} cls    Class object.
	 * @param {Object} lesson Lesson object (optional).
	 * @return {string}
	 */
	function fullNoteTitle( cls, lesson ) {
		var className = cls && cls.title ? ( '' + cls.title ).trim() : '';
		if ( ! className ) {
			className = t( 'untitledClass', 'Untitled class' );
		}
		if ( ! lesson ) {
			return className;
		}
		return className + ' — ' + lessonTitlePart( lesson );
	}

	/* ----------------------------------------------------------- Browser tab title */

	// Remembered so we can restore it when notes close (helps tell TBT Notes tabs
	// apart from other tabs when screen-sharing in Microsoft Teams).
	var originalDocTitle = null;

	/**
	 * Site-name suffix for the tab title, reused from the host page's own title
	 * ("… | THE BLUE TREE") so it matches the rest of the site; falls back to the
	 * configured site name.
	 *
	 * @return {string}
	 */
	function siteTitleSuffix() {
		if ( originalDocTitle && originalDocTitle.indexOf( '|' ) !== -1 ) {
			var parts = originalDocTitle.split( '|' );
			var last = parts[ parts.length - 1 ].trim();
			if ( last ) {
				return last;
			}
		}
		return t( 'siteName', 'The Blue Tree' );
	}

	/**
	 * Set the browser tab title to reflect the open note, e.g.
	 * "TBT Notes — Iwona Wróbel — Gerund or Infinitive | The Blue Tree".
	 */
	function updateDocTitle() {
		if ( originalDocTitle === null ) {
			originalDocTitle = document.title;
		}
		var label = t( 'notesTabPrefix', 'TBT Notes' );
		if ( state.currentClass && state.currentClass.title ) {
			label += ' — ' + fullNoteTitle( state.currentClass, state.currentLesson );
		}
		document.title = label + ' | ' + siteTitleSuffix();
	}

	/**
	 * Restore the page title captured before notes opened.
	 */
	function restoreDocTitle() {
		if ( originalDocTitle !== null ) {
			document.title = originalDocTitle;
			originalDocTitle = null;
		}
	}

	/* --------------------------------------------------------------- Gradients */

	// Deterministic two-hue gradients for class-card headers. The same class
	// always maps to the same hue pair AND the same direction.
	//
	// DECORATIVE ONLY. Both the pair and the angle are picked by a hash of the
	// class ID: they do NOT mean the class belongs to a content domain, and
	// nothing in the UI may infer a category from either. In particular, the
	// direction is not a second signal to read — a card facing 225deg means
	// nothing more than one facing 45deg. Do not read meaning back out of this
	// array, and never reuse one of these colours for a state, an error or a
	// destructive action — coral is decoration, --tbt-error is danger
	// (TBT-STYLE-SPEC.md §1).
	//
	// Written as literals rather than var(--tbt-le) etc. because these strings go
	// into an inline style: a token that a given site's TBT-Hub has not shipped
	// yet would make the whole declaration invalid and blank the header. They
	// mirror the domain hues plus the decorative palette in tbt-tokens.css.
	var classGradientHues = [
		[ '#660000', '#CC9933' ], /* maroon → gold   */
		[ '#663366', '#FF6B6B' ], /* purple → coral  */
		[ '#006600', '#008080' ], /* green  → teal   */
		[ '#008080', '#663366' ], /* teal   → purple */
		[ '#CC9933', '#660000' ], /* gold   → maroon */
		[ '#FF6B6B', '#CC9933' ], /* coral  → gold   */
		[ '#663366', '#008080' ], /* purple → teal   */
		[ '#006600', '#CC9933' ], /* green  → gold   */
	];

	// The four diagonals. Direction is the second decorative axis: eight hue
	// pairs across four angles give 32 distinct headers instead of 8, so a wall
	// of class cards repeats far less often, without adding a single colour.
	var classGradientAngles = [ 45, 135, 225, 315 ];

	function getGradientForClass( cls ) {
		var source = '' + ( ( cls && cls.id ) || ( cls && cls.title ) || '' );
		// Scatter, don't accumulate. Summing character codes made consecutive
		// class IDs land on consecutive gradients, so a freshly created run of
		// classes stepped through the palette in order instead of looking
		// unrelated. Shift-and-subtract over the characters (kept in int32 by the
		// |0), then a murmur3 finalizer — without that last avalanche step a
		// one- or two-digit ID barely differs from its neighbour and the run
		// still comes out in order.
		var hash = 0;
		for ( var i = 0; i < source.length; i++ ) {
			hash = ( ( hash << 5 ) - hash + source.charCodeAt( i ) ) | 0;
		}
		hash ^= hash >>> 16;
		hash = Math.imul( hash, 0x85ebca6b );
		hash ^= hash >>> 13;
		hash = Math.imul( hash, 0xc2b2ae35 );
		hash ^= hash >>> 16;

		// Hue pair and angle come from ONE finalised hash, but from disjoint
		// bits: the pair from the low three, the angle from the top two. A second
		// hash loop would be waste, and deriving the angle from the pair index
		// would tie the two axes together and put the marching pattern back —
		// every maroon→gold card would face the same way. The finaliser's
		// avalanche is what makes the high bits independent of the low ones.
		var bits = hash >>> 0;
		var hues = classGradientHues[ bits % classGradientHues.length ];
		var angle = classGradientAngles[ ( bits >>> 24 ) % classGradientAngles.length ];
		return 'linear-gradient(' + angle + 'deg, ' + hues[ 0 ] + ', ' + hues[ 1 ] + ')';
	}

	// Owned by PHP (filterable via tbt_notes_logo_url) so the hero and the class
	// cards can never drift apart.
	var TBT_LOGO_URL = cfg.logoUrl || '';

	function api( method, path, body ) {
		var opts = {
			method: method,
			headers: {
				'Content-Type': 'application/json',
				'X-WP-Nonce': cfg.nonce,
			},
			credentials: 'same-origin',
		};
		if ( body !== undefined ) {
			opts.body = JSON.stringify( body );
		}
		if ( unloading ) {
			opts.keepalive = true;
		}
		return fetch( cfg.restUrl + path, opts ).then( function ( res ) {
			return res.json().catch( function () {
				return null;
			} ).then( function ( data ) {
				if ( ! res.ok ) {
					var err = new Error( ( data && data.message ) || t( 'genericError', 'Error' ) );
					err.status = res.status;
					throw err;
				}
				return data;
			} );
		} );
	}

	/* ------------------------------------------------------------ Image upload */

	var IMAGE_MAX_BYTES = 8 * 1024 * 1024; // 8 MB, matching the server cap.

	/**
	 * Upload one image file to a lesson via multipart/form-data. Kept separate
	 * from api() (which is JSON-only) and free of a Content-Type header so the
	 * browser sets the multipart boundary. Reusable by a future paste flow: it
	 * only needs a lesson id and a File/Blob.
	 *
	 * @param {number} lessonId Lesson id.
	 * @param {File}   file     Image file.
	 * @return {Promise<Object>} Resolves with the parsed { image } response.
	 */
	function uploadLessonImage( lessonId, file ) {
		var form = new FormData();
		form.append( 'file', file );

		return fetch( cfg.restUrl + 'lessons/' + lessonId + '/image', {
			method: 'POST',
			headers: {
				'X-WP-Nonce': cfg.nonce,
			},
			credentials: 'same-origin',
			body: form,
		} ).then( function ( res ) {
			return res.json().catch( function () {
				return null;
			} ).then( function ( data ) {
				if ( ! res.ok ) {
					var err = new Error( ( data && data.message ) || t( 'imageError', 'Could not upload the image. Please try again.' ) );
					err.status = res.status;
					throw err;
				}
				return data;
			} );
		} );
	}

	/**
	 * Client-side pre-check for a chosen image. UX only — the server remains the
	 * authority. Returns an error message string, or '' when the file looks OK.
	 *
	 * @param {File} file Chosen file.
	 * @return {string}
	 */
	function validateImageFile( file ) {
		if ( ! file ) {
			return t( 'imageTypeError', 'Please choose a JPG or PNG image.' );
		}
		var type = ( file.type || '' ).toLowerCase();
		var name = ( file.name || '' ).toLowerCase();
		var extOk = /\.(jpe?g|png)$/.test( name );

		if ( type ) {
			// Trust the reported MIME type when the browser gives us one.
			if ( type !== 'image/jpeg' && type !== 'image/png' ) {
				return t( 'imageTypeError', 'Please choose a JPG or PNG image.' );
			}
		} else if ( ! extOk ) {
			// No type (some phones) — fall back to the file extension.
			return t( 'imageTypeError', 'Please choose a JPG or PNG image.' );
		}

		if ( file.size > IMAGE_MAX_BYTES ) {
			return t( 'imageTooLarge', 'The image is too large. Please choose an image under 8 MB.' );
		}
		return '';
	}

	/* ---------------------------------------------------------- Panel open/close */

	function openPanel( opener ) {
		// In page mode the app is always open; opening is a no-op.
		if ( isPageMode ) {
			return;
		}
		if ( opener ) {
			lastOpener = opener;
		}
		root.classList.add( 'is-open' );
		// Full-screen workspace: lock the background page so only the notes
		// content scrolls, and flag the tab so it's identifiable when shared.
		document.body.classList.add( 'tbt-notes-open' );
		updateDocTitle();
		if ( launcher ) {
			launcher.setAttribute( 'aria-expanded', 'true' );
		}
		panel.setAttribute( 'aria-hidden', 'false' );
		if ( overlay ) {
			overlay.hidden = false;
		}
		document.addEventListener( 'keydown', onKeydown );
		if ( ! state.loaded ) {
			bootstrap();
		}
		window.setTimeout( function () {
			var focusable = panel.querySelector( '.tbt-notes-iconbtn, button, [tabindex]' );
			if ( focusable ) {
				focusable.focus();
			}
		}, 50 );
	}

	function closePanel() {
		// Page mode has no overlay to close; just persist any pending edits.
		if ( isPageMode ) {
			flushActiveSaver();
			return;
		}
		flushActiveSaver();
		root.classList.remove( 'is-open' );
		// Restore normal page scrolling and the original tab title.
		document.body.classList.remove( 'tbt-notes-open' );
		restoreDocTitle();
		if ( launcher ) {
			launcher.setAttribute( 'aria-expanded', 'false' );
		}
		panel.setAttribute( 'aria-hidden', 'true' );
		if ( overlay ) {
			overlay.hidden = true;
		}
		document.removeEventListener( 'keydown', onKeydown );
		var returnTo = lastOpener || launcher;
		if ( returnTo && typeof returnTo.focus === 'function' ) {
			returnTo.focus();
		}
	}

	function onKeydown( e ) {
		if ( e.key === 'Escape' ) {
			closePanel();
		}
	}

	/* ---------------------------------------------------------------- Bootstrap */

	function bootstrap() {
		state.loaded = false;
		render();
		api( 'GET', 'me' ).then( function ( data ) {
			state.classes = data.classes || [];
			state.loaded = true;
			// Restore from the URL before the usual opening view is decided.
			// The class is looked up in the list the `me` response just
			// returned, never fetched: that response holds only the classes
			// this viewer may see, so a hash naming any other id finds nothing
			// and falls through to normal startup. A class deleted since the
			// URL was bookmarked does the same, and the next render() rewrites
			// the hash to match.
			var restore = parseHash();
			var wanted = restore ? findClassById( restore.classId ) : null;
			if ( wanted ) {
				openClass( wanted, restore.lessonId );
				return;
			}
			if ( state.isTeacher ) {
				state.view = 'root';
				render();
			} else if ( state.classes.length > 1 ) {
				// A student in several classes chooses one from her list.
				state.view = 'studentClasses';
				render();
			} else if ( state.classes.length ) {
				openClass( state.classes[ 0 ] );
			} else {
				state.view = 'empty';
				render();
			}
		} ).catch( function ( err ) {
			state.loaded = true;
			state.error = err.message;
			render();
		} );
	}

	/* ------------------------------------------------------------------ Chrome */

	/**
	 * A square icon-only control. Page Mode draws the icon; overlay mode keeps the
	 * typed glyph it has always used.
	 *
	 * @param {string}   symbol   Glyph for overlay mode.
	 * @param {string}   label    Accessible name. Required — the control has no text.
	 * @param {Function} onClick  Click handler.
	 * @param {string}   iconName Key in ICON_PATHS, used in Page Mode.
	 * @return {HTMLElement}
	 */
	function iconButton( symbol, label, onClick, iconName ) {
		var b = el( 'button', 'tbt-notes-iconbtn' );
		b.type = 'button';
		b.setAttribute( 'aria-label', label );
		b.title = label;
		var drawn = isPageMode ? icon( iconName ) : null;
		if ( drawn ) {
			b.appendChild( drawn );
		} else {
			b.textContent = symbol;
		}
		b.addEventListener( 'click', onClick );
		return b;
	}

	function buildTopbar( opts ) {
		var bar = el( 'div', 'tbt-notes-topbar' );
		var inner = el( 'div', 'tbt-notes-topbar__inner' );
		var addButton = function ( btn ) {
			var b = iconButton( btn.symbol, btn.label, btn.onClick, btn.icon );
			if ( btn.setup ) {
				btn.setup( b );
			}
			inner.appendChild( b );
		};
		
		if ( opts.onBack ) {
			inner.appendChild( iconButton( '‹', t( 'back', 'Back' ), opts.onBack, 'back' ) );
		}
		// Leading controls sit beside the back button, before the title.
		( opts.leadButtons || [] ).forEach( addButton );

		// Centered Title Container
		var titleWrap = el( 'div', 'tbt-notes-topbar__title-wrap' );
		
		if ( opts.title ) {
			titleWrap.appendChild( el( 'div', 'tbt-notes-topbar__title', opts.title ) );
		}
		
		// Subtitle (either an input field for teachers, or plain text for students)
		if ( opts.subtitleEl ) {
			titleWrap.appendChild( opts.subtitleEl );
		} else if ( opts.subtitle ) {
			titleWrap.appendChild( el( 'div', 'tbt-notes-topbar__subtitle', opts.subtitle ) );
		}
		inner.appendChild( titleWrap );

		( opts.buttons || [] ).forEach( addButton );
		// Page mode has no overlay to dismiss, so omit the close button (the back
		// button for class → classes navigation is added separately and stays).
		if ( ! isPageMode ) {
			inner.appendChild( iconButton( '✕', t( 'close', 'Close' ), closePanel, 'close' ) );
		}
		bar.appendChild( inner );
		// Anything that must pin with the strip (the search row) hangs below it.
		if ( opts.after ) {
			bar.appendChild( opts.after );
		}
		
		return bar;
	}

	function emptyBlock( msg ) {
		if ( ! isPageMode ) {
			return el( 'div', 'tbt-notes-empty', msg );
		}
		var box = el( 'div', 'tbt-empty' );
		box.appendChild( el( 'p', 'tbt-empty__text', msg ) );
		return box;
	}

	function errorBlock( msg ) {
		return el( 'div', modeCls(
			'tbt-notice tbt-notice--error',
			'tbt-notes-inlinemsg tbt-notes-inlinemsg--error'
		), msg );
	}

	/* --------------------------------------------------------------- Render root */

	/**
	 * Re-render the whole surface.
	 *
	 * In Page Mode this replaces the class strip and the editor wholesale, so
	 * anything the sticky controller has pinned is put back into the document
	 * first — otherwise it would be torn away from its spacer and left orphaned
	 * inside the fixed host. Afterwards the controller re-measures, so switching
	 * lesson while scrolled down re-pins the new strip and toolbar immediately.
	 */
	function render() {
		var searchFocus = captureSearchFocus();
		resetSearchView();
		if ( pageSticky ) {
			pageSticky.unpinAll();
		}
		renderView();
		if ( pageSticky ) {
			pageSticky.update();
		}
		announceClass();
		announceLessonView();
		syncHash();
		searchAfterRender( searchFocus );
	}

	/**
	 * Tell the progress panel which class is open.
	 *
	 * The panel is a separate script with its own bundle, so the two talk
	 * through a DOM event rather than a shared object. The event carries the
	 * class id and title only; the panel re-checks the id server-side on every
	 * request regardless, so this is a hint about what to watch, never a grant
	 * of access.
	 *
	 * The class is assigned in several places and every one of them calls
	 * render(), so announcing from here covers all of them without the callers
	 * having to know the panel exists.
	 *
	 * The title is part of the compared key because renaming a class mutates
	 * the open class in place without changing its id (see saveClassField);
	 * comparing ids alone would leave the panel labelled with the old name for
	 * the rest of the lesson. Telling the two cases apart is the panel's job: a
	 * new name for an id it is already watching relabels, and does not reset
	 * the roster.
	 */
	function announceClass() {
		var cls = state.currentClass;
		var id = cls && cls.id ? ( parseInt( cls.id, 10 ) || 0 ) : 0;
		var title = cls && cls.title ? String( cls.title ) : '';
		var key = id + '\u0000' + title;
		if ( key === announcedClassKey ) {
			return;
		}
		announcedClassKey = key;
		document.dispatchEvent( new CustomEvent( 'tbt-notes:class-change', {
			detail: {
				id: id,
				title: title
			}
		} ) );
	}

	/**
	 * Tell anything listening that a student is looking at a note, so it can
	 * mount into the slot rendered under it.
	 *
	 * Mirrors announceClass() with one deliberate difference: no deduplication
	 * key. announceClass skips a repeat because the progress panel only needs
	 * to know the class changed, but here every render builds a fresh slot
	 * element, so a consumer must re-mount into the new node each time. A
	 * dedupe guard would leave it mounted on a node no longer in the document.
	 *
	 * The event carries ids, not nodes: the consumer queries for the slot
	 * itself, exactly as it would for any other element on the page. Reading
	 * the ids back off the slot is what ties the two together — no slot, no
	 * event, and the ids announced are always the ones the slot carries.
	 *
	 * Called from render() rather than renderClassView() so it fires once the
	 * new DOM is in place, not while the tree is still being assembled.
	 */
	function announceLessonView() {
		var slot = content.querySelector( '[data-tbt-slot="lesson-foot"]' );
		if ( ! slot ) {
			return;
		}
		document.dispatchEvent( new CustomEvent( 'tbt-notes:lesson-view', {
			detail: {
				classId: parseInt( slot.getAttribute( 'data-class-id' ), 10 ) || 0,
				lessonId: parseInt( slot.getAttribute( 'data-lesson-id' ), 10 ) || 0
			}
		} ) );
	}

	/**
	 * Keep the URL in step with the open class and lesson (Page Mode only).
	 *
	 * Called from render() rather than from each navigation point: render() is
	 * the single funnel every state change already passes through, so one call
	 * here covers openClass, selectLesson, showClassesRoot, the create/delete
	 * flows and the back button without any of them knowing about the URL.
	 *
	 * In Overlay Mode the hash belongs to the lesson page underneath, so this
	 * returns immediately and the page URL never changes.
	 *
	 * history.replaceState, never assignment to location.hash: assignment pushes
	 * a history entry and fires hashchange, which Divi's one-page scrolling
	 * reacts to. replaceState does neither.
	 */
	function syncHash() {
		// Not before the `me` response: bootstrap() renders a loading state
		// first, and syncing that would clear the hash (and the remembered one)
		// before parseHash() has had a chance to read it.
		if ( ! isPageMode || ! state.loaded ) {
			return;
		}

		var want = '#';
		if ( state.view === 'class' && state.currentClass && state.currentClass.id ) {
			want = '#tbt-class=' + ( parseInt( state.currentClass.id, 10 ) || 0 );
			if ( state.currentLesson && state.currentLesson.id ) {
				want += '&tbt-lesson=' + ( parseInt( state.currentLesson.id, 10 ) || 0 );
			}
		}

		if ( want === lastSyncedHash ) {
			return;
		}
		lastSyncedHash = want;
		rememberHash( want ); // '#' means "library" and is stored too

		// Nothing to clear: writing a bare '#' onto a URL that never carried a
		// hash would dirty it for no gain. Once a hash has been written, '#'
		// does clear it.
		if ( want === '#' && ! window.location.hash ) {
			return;
		}

		history.replaceState( null, '', window.location.pathname + window.location.search + want );
	}

	/*
	 * One tab's memory of where the teacher was. sessionStorage, not localStorage:
	 * it survives a reload and a trip to another TBT tool in the same tab, and a
	 * new tab still opens on the library. Storage can be off or throw (private
	 * windows, blocked site data), so every access is guarded and failure just
	 * means the old behaviour.
	 */
	var HASH_KEY = 'tbtNotesLastHash';

	function rememberHash( hash ) {
		try { window.sessionStorage.setItem( HASH_KEY, hash ); } catch ( e ) {}
	}

	function rememberedHash() {
		try { return window.sessionStorage.getItem( HASH_KEY ) || ''; } catch ( e ) { return ''; }
	}

	/**
	 * Read the class and lesson ids back out of the hash.
	 *
	 * Both keys are namespaced so they cannot collide with a Divi or theme
	 * anchor. Ids are integers; anything else is ignored, which means a theme
	 * anchor like #contact simply parses to nothing and startup behaves as it
	 * always did.
	 *
	 * A hash in the URL always wins, so bookmarks and shared links keep working.
	 * Without one — the menu link is a bare /tbt-notes/ — the hash this tab last
	 * synced is used instead.
	 *
	 * @return {Object|null} { classId, lessonId } or null when there is nothing
	 *                       to restore. lessonId is 0 when absent.
	 */
	function parseHash() {
		if ( ! isPageMode ) {
			return null;
		}
		return parseHashString( window.location.hash || rememberedHash() );
	}

	/**
	 * @param {string} str A hash such as '#tbt-class=12&tbt-lesson=345'.
	 * @return {Object|null} As parseHash().
	 */
	function parseHashString( str ) {
		if ( ! str ) {
			return null;
		}

		var classId = 0;
		var lessonId = 0;

		String( str ).replace( /^#/, '' ).split( '&' ).forEach( function ( pair ) {
			var eq = pair.indexOf( '=' );
			if ( eq < 1 ) {
				return;
			}
			var key = pair.slice( 0, eq );
			var raw = pair.slice( eq + 1 );
			if ( ! /^[0-9]+$/.test( raw ) ) {
				return;
			}
			if ( 'tbt-class' === key ) {
				classId = parseInt( raw, 10 );
			} else if ( 'tbt-lesson' === key ) {
				lessonId = parseInt( raw, 10 );
			}
		} );

		return classId ? { classId: classId, lessonId: lessonId } : null;
	}

	function renderView() {
		clear( content );

		// Keep the browser tab title in step with whatever is on screen.
		if ( root.classList.contains( 'is-open' ) ) {
			updateDocTitle();
		}

		if ( ! state.loaded ) {
			content.appendChild( buildTopbar( {} ) );
			content.appendChild( el( 'div', 'tbt-notes-loading', t( 'loading', 'Loading…' ) ) );
			return;
		}

		if ( state.error ) {
			content.appendChild( buildTopbar( {} ) );
			var b = el( 'div', 'tbt-notes-body' );
			b.appendChild( errorBlock( state.error ) );
			content.appendChild( b );
			return;
		}

		if ( state.isTeacher ) {
			if ( state.view === 'class' ) {
				renderClassView( true );
			} else if ( state.view === 'classSettings' ) {
				renderClassSettings();
			} else if ( state.view === 'classCreated' ) {
				renderClassCreated();
			} else {
				renderTeacherRoot();
			}
		} else if ( state.view === 'class' ) {
			renderClassView( false );
		} else if ( state.view === 'studentClasses' ) {
			renderStudentClasses();
		} else {
			renderStudentEmpty();
		}
	}

	/* ---------------------------------------------------------- Student classes */

	/**
	 * A student in two or more classes: her classes as read-only cards.
	 *
	 * Page Mode borrows the teacher library's heading and its empty-library
	 * shape — the title and its line, no search and no button, since a student
	 * neither searches nor creates classes. Overlay Mode keeps the branded
	 * "CLASSES" top bar the teacher has, without the "New class" action.
	 */
	function renderStudentClasses() {
		var body = el( 'div', 'tbt-notes-body tbt-notes-body--classes' );

		if ( isPageMode ) {
			var bar = el( 'div', 'tbt-notes-libbar is-empty' );
			var titleWrap = el( 'div', 'tbt-notes-libbar__title' );
			titleWrap.appendChild( el( 'h2', 'tbt-notes-libbar__heading', t( 'yourClasses', 'Your classes' ) ) );
			var line = el( 'span', 'tbt-notes-libbar__line' );
			line.setAttribute( 'aria-hidden', 'true' );
			titleWrap.appendChild( line );
			bar.appendChild( titleWrap );
			body.appendChild( bar );
		} else {
			content.appendChild( buildTopbar( { title: t( 'headerClasses', 'CLASSES' ) } ) );
		}

		var grid = el( 'div', 'tbt-notes-classes-grid' );
		state.classes.forEach( function ( cls ) {
			grid.appendChild( classCard( cls ) );
		} );
		body.appendChild( grid );

		content.appendChild( body );
	}

	/* ------------------------------------------------------------ Student empty */

	function renderStudentEmpty() {
		content.appendChild( buildTopbar( { title: '' } ) );
		var body = el( 'div', 'tbt-notes-body' );
		body.appendChild( emptyBlock( t( 'noClassStudent', 'You have no notes assigned yet.' ) ) );
		content.appendChild( body );
	}

	/* ------------------------------------------------------------- Teacher root */

	function renderTeacherRoot() {
		// Page Mode's class list is the shared TBT library toolbar; overlay mode
		// keeps the header it has always had. The two are deliberately separate.
		if ( isPageMode ) {
			renderTeacherRootPage();
			return;
		}

		// The "CLASSES" banner (logo / title) lives in the branded top bar here;
		// in page mode the surrounding page (e.g. Divi) provides it instead.
		content.appendChild( buildTopbar( { title: t( 'headerClasses', 'CLASSES' ) } ) );
		var body = el( 'div', 'tbt-notes-body tbt-notes-body--classes' );

		// A small "New class" action sits near the page header (the big "CLASSES"
		// lives in the branded top bar), rather than a heavy full-width button.
		var head = el( 'div', 'tbt-notes-classes-head' );
		var newBtn = el( 'button', modeCls(
			'tbt-button tbt-button--primary tbt-notes-newclass-btn',
			'tbt-notes-btn tbt-notes-newclass-btn'
		), '+ ' + t( 'newClass', 'New class' ) );
		newBtn.type = 'button';
		newBtn.addEventListener( 'click', createClassFlow );
		head.appendChild( newBtn );
		body.appendChild( head );

		if ( ! state.classes.length ) {
			body.appendChild( emptyBlock( t( 'noClassesTeacher', 'No classes yet.' ) ) );
			content.appendChild( body );
			return;
		}

		// Filter-as-you-type search (classes are already loaded client-side).
		var search = el( 'input', modeCls(
			'tbt-input tbt-notes-classsearch',
			'tbt-notes-input tbt-notes-classsearch'
		) );
		search.type = 'text';
		search.placeholder = t( 'searchClasses', 'Search classes…' );
		search.setAttribute( 'autocomplete', 'off' );
		body.appendChild( search );

		var grid = el( 'div', 'tbt-notes-classes-grid' );
		body.appendChild( grid );

		function renderGrid( term ) {
			clear( grid );
			var q = ( term || '' ).trim().toLowerCase();
			var matches = state.classes.filter( function ( cls ) {
				return ! q || ( cls.title || '' ).toLowerCase().indexOf( q ) !== -1;
			} );
			if ( ! matches.length ) {
				grid.appendChild( emptyBlock( t( 'noResults', 'No matches' ) ) );
				return;
			}
			matches.forEach( function ( cls ) {
				grid.appendChild( classCard( cls ) );
			} );
		}

		search.addEventListener( 'input', function () {
			renderGrid( search.value );
		} );
		renderGrid( '' );

		content.appendChild( body );
	}

	/**
	 * The 18px search glyph for the library toolbar. Drawn here rather than via
	 * icon() because that helper fixes every icon at 20px with stroke-width 2 and
	 * takes paths only; this one is 18px, stroke-width 2.2, and keeps its circle
	 * as a circle.
	 *
	 * @return {SVGElement}
	 */
	function searchIcon() {
		var svg = document.createElementNS( SVG_NS, 'svg' );
		svg.setAttribute( 'class', 'tbt-notes-libbar__icon' );
		svg.setAttribute( 'width', '18' );
		svg.setAttribute( 'height', '18' );
		svg.setAttribute( 'viewBox', '0 0 24 24' );
		svg.setAttribute( 'fill', 'none' );
		svg.setAttribute( 'aria-hidden', 'true' );
		svg.setAttribute( 'focusable', 'false' );

		var circle = document.createElementNS( SVG_NS, 'circle' );
		circle.setAttribute( 'cx', '11' );
		circle.setAttribute( 'cy', '11' );
		circle.setAttribute( 'r', '7' );
		circle.setAttribute( 'stroke', 'currentColor' );
		circle.setAttribute( 'stroke-width', '2.2' );
		svg.appendChild( circle );

		var path = document.createElementNS( SVG_NS, 'path' );
		path.setAttribute( 'd', 'm20 20-3.6-3.6' );
		path.setAttribute( 'stroke', 'currentColor' );
		path.setAttribute( 'stroke-width', '2.2' );
		path.setAttribute( 'stroke-linecap', 'round' );
		svg.appendChild( path );

		return svg;
	}

	/**
	 * Page Mode class list: the shared TBT library toolbar — "Your classes", a
	 * search box and the Create new class pill on one row — above the card grid.
	 *
	 * The search matches a class by its own title or by the name of any student
	 * in it, ignoring case and accents, and a card found only by a student says
	 * which one. The term lives in state, so deleting a class or opening one and
	 * coming back returns to the same filtered list; a reload clears it.
	 */
	function renderTeacherRootPage() {
		var body = el( 'div', 'tbt-notes-body tbt-notes-body--classes' );
		var hasClasses = !! state.classes.length;

		var bar = el( 'div', 'tbt-notes-libbar' + ( hasClasses ? '' : ' is-empty' ) );

		// Title, then a line carrying the eye to whatever comes next — the search,
		// or, with no classes to search, the one action worth taking.
		var titleWrap = el( 'div', 'tbt-notes-libbar__title' );
		titleWrap.appendChild( el( 'h2', 'tbt-notes-libbar__heading', t( 'yourClasses', 'Your classes' ) ) );
		var line = el( 'span', 'tbt-notes-libbar__line' );
		line.setAttribute( 'aria-hidden', 'true' );
		titleWrap.appendChild( line );
		bar.appendChild( titleWrap );

		var filter = el( 'div', 'tbt-notes-libbar__filter' );
		filter.setAttribute( 'role', 'search' );
		filter.hidden = ! hasClasses;

		var searchWrap = el( 'div', 'tbt-notes-libbar__search' );

		var input = el( 'input', 'tbt-notes-libbar__input' );
		input.type = 'text';
		input.id = 'tbt-notes-classfilter';
		input.placeholder = t( 'searchByClass', 'Search by class or student' );
		input.setAttribute( 'autocomplete', 'off' );
		input.setAttribute( 'spellcheck', 'false' );
		input.value = state.classFilter;

		var label = el( 'label', 'tbt-notes-sr-only', t( 'searchYourClasses', 'Search your classes' ) );
		label.setAttribute( 'for', input.id );

		var clearBtn = el( 'button', 'tbt-notes-libbar__clear', '\u00d7' );
		clearBtn.type = 'button';
		clearBtn.setAttribute( 'aria-label', t( 'clearSearch', 'Clear search' ) );
		clearBtn.hidden = true;

		searchWrap.appendChild( label );
		searchWrap.appendChild( searchIcon() );
		searchWrap.appendChild( input );
		searchWrap.appendChild( clearBtn );
		filter.appendChild( searchWrap );
		bar.appendChild( filter );

		// The run of line from the search to the button; without a search there is
		// nothing for it to start from, so the title's line covers the gap alone.
		if ( hasClasses ) {
			var endLine = el( 'span', 'tbt-notes-libbar__line tbt-notes-libbar__line--end' );
			endLine.setAttribute( 'aria-hidden', 'true' );
			bar.appendChild( endLine );
		}

		var cta = el(
			'button',
			'tbt-button tbt-button--primary tbt-button--large tbt-notes-libbar__cta',
			t( 'createNewClass', 'Create new class' )
		);
		cta.type = 'button';
		cta.addEventListener( 'click', createClassFlow );
		bar.appendChild( cta );

		body.appendChild( bar );

		// "2 of 9 classes · Clear filters", only while a search is running.
		var summary = el( 'p', 'tbt-notes-libbar__summary' );
		summary.hidden = true;
		summary.setAttribute( 'aria-live', 'polite' );
		var summaryText = el( 'span' );
		var summaryClear = el( 'button', 'tbt-notes-libbar__link', t( 'clearFilters', 'Clear filters' ) );
		summaryClear.type = 'button';
		summary.appendChild( summaryText );
		summary.appendChild( summaryClear );
		body.appendChild( summary );

		var grid = el( 'div', 'tbt-notes-classes-grid' );
		body.appendChild( grid );

		if ( ! hasClasses ) {
			body.appendChild( emptyBlock( t( 'noClassesTeacher', 'No classes yet.' ) ) );
			content.appendChild( body );
			return;
		}

		function clearFilter() {
			input.value = '';
			state.classFilter = '';
			renderGrid();
			input.focus();
		}

		function renderGrid() {
			var q     = fold( state.classFilter.trim() );
			var total = state.classes.length;
			var shown = 0;

			clear( grid );

			state.classes.forEach( function ( cls ) {
				var titleHit = fold( cls.title ).indexOf( q ) !== -1;
				var who      = ( cls.students || [] ).filter( function ( student ) {
					return fold( student.name ).indexOf( q ) !== -1;
				} ).map( function ( student ) {
					return student.name;
				} );

				if ( q && ! titleHit && ! who.length ) {
					return;
				}
				shown++;

				var card = classCard( cls );
				// Found by a student rather than by its name: say who, or the match
				// looks arbitrary.
				if ( q && ! titleHit && who.length ) {
					var cardBody = card.querySelector( '.tbt-notes-classcard__body' );
					if ( cardBody ) {
						cardBody.appendChild( el( 'div', 'tbt-notes-classcard__match', who.join( ', ' ) ) );
					}
				}
				grid.appendChild( card );
			} );

			if ( ! shown ) {
				var none = emptyBlock( t( 'noClassMatch', 'No classes match your search.' ) );
				var link = el( 'button', 'tbt-notes-libbar__link', t( 'clearFilters', 'Clear filters' ) );
				link.type = 'button';
				link.addEventListener( 'click', clearFilter );
				none.appendChild( link );
				grid.appendChild( none );
			}

			summary.hidden = ! q;
			if ( q ) {
				summaryText.textContent = fmt( t( 'classesOf', '%1$d of %2$d %3$s' ), [
					shown,
					total,
					total === 1 ? t( 'classOne', 'class' ) : t( 'classMany', 'classes' ),
				] );
			}
			clearBtn.hidden = ! input.value;
		}

		input.addEventListener( 'input', function () {
			state.classFilter = input.value;
			renderGrid();
		} );

		// Escape clears a running search. An empty field passes it through: page
		// mode registers no Escape handler of its own, and a modal above us must
		// keep seeing it.
		input.addEventListener( 'keydown', function ( e ) {
			if ( 'Escape' === e.key && input.value ) {
				e.preventDefault();
				clearFilter();
			}
		} );

		clearBtn.addEventListener( 'click', clearFilter );
		summaryClear.addEventListener( 'click', clearFilter );

		renderGrid();
		content.appendChild( body );
	}

	/**
	 * A single class card: a branded gradient header with a decorative TBT logo,
	 * then the class title and student/note counts. The whole card opens the
	 * class; the corner button deletes it.
	 *
	 * A student's card (her "Your classes" list) is read-only: the note count
	 * only, no student count and no delete button.
	 */
	function classCard( cls ) {
		var forTeacher = state.isTeacher;
		var card = el( 'div', 'tbt-notes-classcard' );

		var open = el( 'button', 'tbt-notes-classcard__open' );
		open.type = 'button';
		open.addEventListener( 'click', function () {
			openClass( cls );
		} );

		// Gradient header (deterministic per class) + decorative logo.
		var header = el( 'div', 'tbt-notes-classcard__header' );
		header.style.background = getGradientForClass( cls );
		// The logo is decorative: skip it entirely if the site has filtered it away
		// rather than requesting the current page as an image.
		if ( TBT_LOGO_URL ) {
			var logo = el( 'img', 'tbt-notes-classcard__logo' );
			logo.src = TBT_LOGO_URL;
			logo.alt = '';
			logo.setAttribute( 'aria-hidden', 'true' );
			logo.setAttribute( 'loading', 'lazy' );
			// If the remote logo ever fails, just drop it — the card still looks good.
			logo.addEventListener( 'error', function () {
				logo.style.display = 'none';
			} );
			header.appendChild( logo );
		}
		open.appendChild( header );

		// Body: title + metadata on separate lines, grammatically correct.
		var cbody = el( 'div', 'tbt-notes-classcard__body' );
		cbody.appendChild( el( 'div', 'tbt-notes-classcard__title', cls.title || t( 'untitledClass', 'Untitled class' ) ) );

		var students = cls.student_count != null ? cls.student_count : ( cls.students ? cls.students.length : 0 );
		var notes = cls.note_count != null ? cls.note_count : 0;
		var meta = el( 'div', 'tbt-notes-classcard__meta' );
		if ( forTeacher ) {
			meta.appendChild( el( 'span', null, students === 1
				? t( 'oneStudent', '1 student' )
				: ( students + ' ' + t( 'nStudents', 'students' ) ) ) );
		}
		meta.appendChild( el( 'span', null, notes === 1
			? t( 'oneNote', '1 note' )
			: ( notes + ' ' + t( 'nNotes', 'notes' ) ) ) );
		cbody.appendChild( meta );
		open.appendChild( cbody );

		card.appendChild( open );

		if ( ! forTeacher ) {
			return card;
		}

		// Delete stays available (edit lives behind opening the class → settings).
		var del = el( 'button', modeCls(
			'tbt-notes-classcard__delete tbt-icon-button tbt-icon-button--danger',
			'tbt-notes-classcard__delete'
		) );
		del.type = 'button';
		if ( isPageMode ) {
			del.appendChild( icon( 'trash' ) );
		} else {
			del.textContent = '🗑';
		}
		del.title = t( 'deleteClass', 'Delete class' );
		del.setAttribute( 'aria-label', t( 'deleteClass', 'Delete class' ) );
		del.addEventListener( 'click', function ( e ) {
			e.stopPropagation();
			deleteClassFlow( cls );
		} );
		card.appendChild( del );

		return card;
	}

	function iconDelete( label, onClick ) {
		var b = el( 'button', modeCls(
			'tbt-notes-listitem__delete tbt-icon-button tbt-icon-button--danger',
			'tbt-notes-listitem__delete'
		) );
		b.type = 'button';
		b.setAttribute( 'aria-label', label );
		b.title = label;
		if ( isPageMode ) {
			b.appendChild( icon( 'trash' ) );
		} else {
			b.textContent = '🗑';
		}
		b.addEventListener( 'click', function ( e ) {
			e.stopPropagation();
			onClick();
		} );
		return b;
	}

	/* ----------------------------------------------------------- Open a class */

	/**
	 * Look a class up in the list the `me` response returned.
	 *
	 * @param {number} id Class id from the hash.
	 * @return {Object|null}
	 */
	function findClassById( id ) {
		for ( var i = 0; i < state.classes.length; i++ ) {
			if ( ( parseInt( state.classes[ i ].id, 10 ) || 0 ) === id ) {
				return state.classes[ i ];
			}
		}
		return null;
	}

	/**
	 * Open a class, optionally on a named lesson.
	 *
	 * @param {Object} cls          The class to open.
	 * @param {number} [wantLessonId] Lesson to select, from the URL hash. When it
	 *                                names no lesson in this class — deleted since
	 *                                the URL was saved, or never in it — the first
	 *                                lesson opens as it always did and the next
	 *                                render() corrects the hash.
	 */
	function openClass( cls, wantLessonId ) {
		state.currentClass = cls;
		state.classIsNew = false;
		state.lessons = [];
		state.currentLesson = null;
		state.highlightFilter = 'full';
		state.view = 'class';
		state.loadingLessons = true;
		render();
		// Fired alongside the lessons request, never before or instead of it.
		loadExtras( cls.id );
		api( 'GET', 'classes/' + cls.id + '/lessons' ).then( function ( data ) {
			state.lessons = data.lessons || [];
			var wanted = null;
			if ( wantLessonId ) {
				for ( var i = 0; i < state.lessons.length; i++ ) {
					if ( ( parseInt( state.lessons[ i ].id, 10 ) || 0 ) === wantLessonId ) {
						wanted = state.lessons[ i ];
						break;
					}
				}
			}
			state.currentLesson = wanted || ( state.lessons.length ? state.lessons[ 0 ] : null );
			state.loadingLessons = false;
			render();
		} ).catch( function ( err ) {
			state.loadingLessons = false;
			state.error = err.message;
			render();
		} );
	}

	/* ------------------------------------------------------------- Class extras */

	/*
	 * "Extras" is the generic extension point: another plugin contributes groups
	 * of links for a class, Notes renders them without knowing what produced
	 * them. Three rules shape everything below.
	 *
	 * 1. The request runs in parallel with the lessons fetch and must never hold
	 *    it up, so the response paints itself into the sidebar rather than
	 *    triggering render() — a full re-render would re-mount the teacher's
	 *    editor mid-edit.
	 * 2. Failure and emptiness are silent. No error, no placeholder heading:
	 *    with no contributors installed the panel looks exactly as it always did.
	 * 3. Item text comes from teacher input, so it is only ever written as text
	 *    nodes (el() sets textContent) — never innerHTML.
	 *
	 * An item that names a lesson is drawn on that lesson's row. Everything else
	 * falls through to the group list below the lessons, which is the safety net
	 * described at renderExtrasGroups(): an item must never simply disappear.
	 */

	function loadExtras( classId ) {
		state.extras = [];
		state.extrasClassId = classId;
		state.extrasOpenGroups = {};
		state.extrasOpenItem = '';
		state.extrasOpenRow = '';

		api( 'GET', 'classes/' + classId + '/extras' ).then( function ( data ) {
			// The user may have moved to another class while this was in flight.
			if ( state.extrasClassId !== classId ) {
				return;
			}
			state.extras = Array.isArray( data ) ? data : [];
			paintExtras();
		} ).catch( function () {
			// Optional by design: on failure the class simply has no extras.
		} );
	}

	/**
	 * Every contributed item, flattened and tagged with the group it came from
	 * and a stable key. The key identifies an item across both surfaces (lesson
	 * row and fallback group), which is what keeps "only one open at a time"
	 * true when the two are mixed.
	 *
	 * @return {Array} Entries of { group, item, key, lessonId }.
	 */
	function extrasEntries() {
		var out = [];
		state.extras.forEach( function ( group ) {
			if ( ! group || ! group.key || ! Array.isArray( group.items ) ) {
				return;
			}
			group.items.forEach( function ( item, i ) {
				if ( ! item ) {
					return;
				}
				out.push( {
					group: group,
					item: item,
					key: group.key + ':' + i,
					lessonId: parseInt( item.lesson_id, 10 ) || 0
				} );
			} );
		} );
		return out;
	}

	/**
	 * Entries anchored to a lesson that is actually on screen, keyed by lesson
	 * ID. An item naming a lesson that no longer exists — deleted since the deck
	 * was made — is deliberately excluded so it falls through to the group list
	 * instead of pointing at a row that is not there.
	 *
	 * Entries keep the order groups arrive in (filter priority), so a lesson's
	 * entries are already contiguous per group; see lessonExtrasGroups().
	 *
	 * @return {Object} lessonId → entries.
	 */
	function extrasByLesson() {
		var known = {};
		state.lessons.forEach( function ( lesson ) {
			known[ lesson.id ] = true;
		} );

		var map = {};
		extrasEntries().forEach( function ( entry ) {
			if ( ! entry.lessonId || ! known[ entry.lessonId ] ) {
				return;
			}
			if ( ! map[ entry.lessonId ] ) {
				map[ entry.lessonId ] = [];
			}
			map[ entry.lessonId ].push( entry );
		} );
		return map;
	}

	/**
	 * One lesson's entries split by contributing group, in the order the groups
	 * arrived, so each tool gets its own control on the row.
	 *
	 * @param {Array} entries Entries anchored to one lesson.
	 * @return {Array} Of { group, entries }.
	 */
	function lessonExtrasGroups( entries ) {
		var out = [];
		var byKey = {};
		entries.forEach( function ( entry ) {
			var key = entry.group.key;
			if ( ! byKey[ key ] ) {
				byKey[ key ] = { group: entry.group, entries: [] };
				out.push( byKey[ key ] );
			}
			byKey[ key ].entries.push( entry );
		} );
		return out;
	}

	/**
	 * The open-state key, and focus-restore key, of one group's control on one
	 * lesson row.
	 *
	 * @param {number} lessonId Lesson the row belongs to.
	 * @param {Object} group    Contributing group.
	 * @return {string}
	 */
	function lessonExtrasKey( lessonId, group ) {
		return 'l:' + lessonId + ':' + group.key;
	}

	/**
	 * Only http(s) links are ever rendered. The server already drops anything
	 * else (esc_url_raw), so this is a second line of defence against a
	 * contributed javascript: URL reaching an href.
	 *
	 * @param {string} url Candidate URL.
	 * @return {string} The URL, or '' if it is not safe to link to.
	 */
	function safeExtrasUrl( url ) {
		return /^https?:\/\//i.test( String( url || '' ) ) ? String( url ) : '';
	}

	/**
	 * Repaint both extras surfaces: the icons on the lesson rows and the group
	 * list below them.
	 *
	 * @param {string} focusKey Optional data-tbt-extras-key to restore focus to,
	 *                          so keyboard users are not dropped to the top of
	 *                          the panel when a section opens or closes.
	 */
	function paintExtras( focusKey ) {
		paintLessonExtras();
		paintExtrasGroups();

		if ( focusKey ) {
			var target = content.querySelector( '[data-tbt-extras-key="' + focusKey + '"]' );
			if ( target ) {
				target.focus();
			}
		}
	}

	/**
	 * Draw the per-lesson controls onto the rows that have items.
	 *
	 * Rows are found in the DOM rather than re-rendered, because this runs when
	 * the extras response lands — after the lessons list is already on screen
	 * and possibly while the teacher is typing in the editor beside it.
	 */
	function paintLessonExtras() {
		var nav = content.querySelector( '.tbt-notes-lesson-nav' );
		if ( ! nav ) {
			return;
		}

		// Clear first: this is a repaint, and a lesson may have lost its items.
		Array.prototype.forEach.call( nav.querySelectorAll( '.tbt-notes-lesson-extras, .tbt-notes-lesson-extras__panel' ), function ( node ) {
			node.parentNode.removeChild( node );
		} );

		var byLesson = extrasByLesson();

		Array.prototype.forEach.call( nav.querySelectorAll( '[data-tbt-lesson-id]' ), function ( row ) {
			var lessonId = parseInt( row.getAttribute( 'data-tbt-lesson-id' ), 10 ) || 0;
			var entries = byLesson[ lessonId ];
			if ( ! entries || ! entries.length ) {
				row.classList.remove( 'has-extras', 'is-extras-open' );
				return;
			}

			var groups = lessonExtrasGroups( entries );
			var openGroup = null;
			// Before the delete control, so the destructive action stays last.
			var deleteBtn = row.querySelector( '.tbt-notes-listitem__delete' );

			groups.forEach( function ( g ) {
				var isOpen = state.extrasOpenRow === lessonExtrasKey( lessonId, g.group );
				if ( isOpen ) {
					openGroup = g;
				}
				var button = lessonExtrasButton( lessonId, g.group, g.entries, isOpen );
				if ( deleteBtn ) {
					row.insertBefore( button, deleteBtn );
				} else {
					row.appendChild( button );
				}
			} );

			row.classList.add( 'has-extras' );
			row.classList.toggle( 'is-extras-open', !! openGroup );

			if ( openGroup ) {
				row.appendChild( lessonExtrasPanel( openGroup.entries ) );
			}
		} );
	}

	/**
	 * One group's control on a lesson row: the contributor's mark, plus a count
	 * when that group has more than one item on the lesson. The label is the
	 * group's own `action`, falling back to the generic string.
	 *
	 * @param {number}  lessonId Lesson the row belongs to.
	 * @param {Object}  group    Contributing group.
	 * @param {Array}   entries  This group's items anchored to the lesson.
	 * @param {boolean} isOpen   Whether its panel is showing.
	 * @return {HTMLElement}
	 */
	function lessonExtrasButton( lessonId, group, entries, isOpen ) {
		var rowKey = lessonExtrasKey( lessonId, group );
		var label = group.action || t( 'extrasOpenDeck', 'Pokaż fiszki' );
		var button = el( 'button', 'tbt-notes-lesson-extras' + ( isOpen ? ' is-open' : '' ) );
		button.type = 'button';
		button.setAttribute( 'aria-expanded', isOpen ? 'true' : 'false' );
		button.setAttribute( 'data-tbt-extras-key', rowKey );
		button.setAttribute( 'aria-label', label );
		button.title = label;

		button.appendChild( extrasIcon( group ) );
		if ( entries.length > 1 ) {
			button.appendChild( el( 'span', 'tbt-notes-lesson-extras__count', String( entries.length ) ) );
		}

		button.addEventListener( 'click', function ( e ) {
			// The row itself opens the note. Without this, one tap would both
			// switch the note and open the deck.
			e.stopPropagation();
			var wasOpen = state.extrasOpenRow === rowKey;
			state.extrasOpenRow = wasOpen ? '' : rowKey;
			// Opening one closes every other, on either surface.
			state.extrasOpenItem = ( ! wasOpen && entries.length === 1 ) ? entries[ 0 ].key : '';
			paintExtras( rowKey );
		} );

		return button;
	}

	/**
	 * What a lesson row expands to. One item opens straight to its QR and link;
	 * several become a short list, one open at a time.
	 *
	 * @param {Array} entries Items anchored to this lesson.
	 * @return {HTMLElement}
	 */
	function lessonExtrasPanel( entries ) {
		var panel = el( 'div', 'tbt-notes-lesson-extras__panel' );

		if ( entries.length === 1 ) {
			var entry = entries[ 0 ];
			panel.appendChild( el( 'div', 'tbt-notes-extras__title', entry.item.title || '' ) );
			if ( entry.item.subtitle ) {
				panel.appendChild( el( 'div', 'tbt-notes-extras__subtitle', entry.item.subtitle ) );
			}
			panel.appendChild( extrasDetail( entry.item ) );
			return panel;
		}

		var list = el( 'ul', 'tbt-notes-extras__list' );
		entries.forEach( function ( entry ) {
			list.appendChild( extrasItem( entry.item, entry.key, true ) );
		} );
		panel.appendChild( list );
		return panel;
	}

	/**
	 * The contributor's icon, or a neutral built-in one.
	 *
	 * The supplied markup has already been through an SVG allowlist server-side.
	 * It is parsed here rather than assigned as innerHTML, and re-checked on the
	 * way through, so even a mistake in that allowlist cannot put a handler or a
	 * script into the page. Anything unexpected falls back to the built-in mark,
	 * which keeps the row's control working.
	 *
	 * @param {Object} group Group the item came from.
	 * @return {HTMLElement}
	 */
	function extrasIcon( group ) {
		var raw = group && typeof group.icon === 'string' ? group.icon : '';

		if ( raw && window.DOMParser ) {
			try {
				var parsed = new window.DOMParser().parseFromString( raw, 'text/html' );
				var svg = parsed.body ? parsed.body.querySelector( 'svg' ) : null;
				if ( svg && scrubSvg( svg ) ) {
					svg.setAttribute( 'aria-hidden', 'true' );
					svg.setAttribute( 'focusable', 'false' );
					svg.classList.add( 'tbt-notes-lesson-extras__icon' );
					return document.importNode( svg, true );
				}
			} catch ( e ) {
				// Fall through to the built-in mark.
			}
		}

		return defaultExtrasIcon();
	}

	/**
	 * Strip anything executable or fetching from a parsed icon.
	 *
	 * @param {Element} svg Parsed <svg>.
	 * @return {boolean} False if the icon is not worth rendering.
	 */
	function scrubSvg( svg ) {
		var banned = svg.querySelectorAll( 'script, foreignObject, use, image, a, style, animate, set, iframe, object, embed' );
		Array.prototype.forEach.call( banned, function ( node ) {
			node.parentNode.removeChild( node );
		} );

		var all = [ svg ].concat( Array.prototype.slice.call( svg.querySelectorAll( '*' ) ) );
		all.forEach( function ( node ) {
			Array.prototype.slice.call( node.attributes ).forEach( function ( attr ) {
				var name = attr.name.toLowerCase();
				if ( name.indexOf( 'on' ) === 0 || name === 'href' || name === 'xlink:href' || name === 'src' || name === 'style' ) {
					node.removeAttribute( attr.name );
				}
			} );
		} );

		// An icon with no shapes left is not an icon.
		return !! svg.querySelector( 'path, circle, rect, polygon, g' );
	}

	/**
	 * Neutral stand-in when a contributor supplies no usable icon: two stacked
	 * cards, drawn as elements so no markup is ever parsed.
	 *
	 * @return {SVGElement}
	 */
	function defaultExtrasIcon() {
		var NS = 'http://www.w3.org/2000/svg';
		var svg = document.createElementNS( NS, 'svg' );
		svg.setAttribute( 'viewBox', '0 0 24 24' );
		svg.setAttribute( 'width', '18' );
		svg.setAttribute( 'height', '18' );
		svg.setAttribute( 'aria-hidden', 'true' );
		svg.setAttribute( 'focusable', 'false' );
		svg.setAttribute( 'class', 'tbt-notes-lesson-extras__icon' );

		[ [ 3, 7 ], [ 7, 3 ] ].forEach( function ( xy ) {
			var rect = document.createElementNS( NS, 'rect' );
			rect.setAttribute( 'x', xy[ 0 ] );
			rect.setAttribute( 'y', xy[ 1 ] );
			rect.setAttribute( 'width', '14' );
			rect.setAttribute( 'height', '14' );
			rect.setAttribute( 'rx', '3' );
			rect.setAttribute( 'fill', 'none' );
			rect.setAttribute( 'stroke', 'currentColor' );
			rect.setAttribute( 'stroke-width', '1.6' );
			svg.appendChild( rect );
		} );

		return svg;
	}

	/**
	 * The group list under the lessons.
	 *
	 * It now renders only what no lesson row claimed: items with no lesson, and
	 * items naming a lesson that no longer exists. In day-to-day use it is
	 * empty and draws nothing. That is the point of keeping it — an item whose
	 * anchor has gone stale still has somewhere to appear, and quietly vanishing
	 * is the one failure here that looks like nothing at all.
	 */
	function paintExtrasGroups() {
		var host = content.querySelector( '[data-tbt-extras]' );
		if ( ! host ) {
			return;
		}
		clear( host );

		var claimed = extrasByLesson();
		var anchored = {};
		Object.keys( claimed ).forEach( function ( lessonId ) {
			claimed[ lessonId ].forEach( function ( entry ) {
				anchored[ entry.key ] = true;
			} );
		} );

		state.extras.forEach( function ( group ) {
			if ( ! group || ! group.key || ! Array.isArray( group.items ) ) {
				return;
			}
			var leftover = extrasEntries().filter( function ( entry ) {
				return entry.group === group && ! anchored[ entry.key ];
			} );
			// A group with nothing left over is dropped rather than shown empty.
			if ( ! leftover.length ) {
				return;
			}
			host.appendChild( extrasGroup( group, leftover ) );
		} );
	}

	function extrasGroup( group, entries ) {
		var isOpen = !! state.extrasOpenGroups[ group.key ];
		var section = el( 'section', 'tbt-notes-extras__group' + ( isOpen ? ' is-open' : '' ) );

		var toggle = el( 'button', 'tbt-notes-extras__toggle' );
		toggle.type = 'button';
		toggle.setAttribute( 'aria-expanded', isOpen ? 'true' : 'false' );
		toggle.setAttribute( 'data-tbt-extras-key', 'g:' + group.key );
		toggle.appendChild( el( 'span', 'tbt-notes-extras__caret', isOpen ? '▾' : '▸' ) );
		toggle.appendChild( el( 'span', 'tbt-notes-extras__label', group.label || '' ) );
		toggle.appendChild( el( 'span', 'tbt-notes-extras__count', '(' + entries.length + ')' ) );
		toggle.addEventListener( 'click', function () {
			state.extrasOpenGroups[ group.key ] = ! isOpen;
			paintExtras( 'g:' + group.key );
		} );
		section.appendChild( toggle );

		// Collapsed by default: the lessons list stays the focus of the sidebar.
		if ( isOpen ) {
			var list = el( 'ul', 'tbt-notes-extras__list' );
			entries.forEach( function ( entry ) {
				list.appendChild( extrasItem( entry.item, entry.key ) );
			} );
			section.appendChild( list );
		}

		return section;
	}

	/**
	 * One item row plus its expanded detail.
	 *
	 * @param {Object}  item          Contributed item.
	 * @param {string}  itemKey       Stable key, unique across both surfaces.
	 * @param {boolean} inLessonPanel True when rendered inside a lesson row's
	 *                                panel, where closing the lesson is the
	 *                                caller's business, not this row's.
	 * @return {HTMLElement}
	 */
	function extrasItem( item, itemKey, inLessonPanel ) {
		var isOpen = state.extrasOpenItem === itemKey;
		var li = el( 'li', 'tbt-notes-extras__item' + ( isOpen ? ' is-open' : '' ) );

		var row = el( 'button', 'tbt-notes-extras__row' );
		row.type = 'button';
		row.setAttribute( 'aria-expanded', isOpen ? 'true' : 'false' );
		row.setAttribute( 'data-tbt-extras-key', 'i:' + itemKey );
		row.appendChild( el( 'span', 'tbt-notes-extras__title', item.title || '' ) );
		if ( item.subtitle ) {
			row.appendChild( el( 'span', 'tbt-notes-extras__subtitle', item.subtitle ) );
		}
		row.addEventListener( 'click', function ( e ) {
			e.stopPropagation();
			// One open item at a time, counting both surfaces: opening an item
			// in the group list closes whatever a lesson row had open.
			state.extrasOpenItem = isOpen ? '' : itemKey;
			if ( ! inLessonPanel ) {
				state.extrasOpenRow = '';
			}
			paintExtras( 'i:' + itemKey );
		} );
		li.appendChild( row );

		if ( isOpen ) {
			li.appendChild( extrasDetail( item ) );
		}

		return li;
	}

	/**
	 * The expanded row: QR code and link, both visible at once. QR comes first
	 * because the classroom flow is students scanning it off a screen.
	 *
	 * @param {Object} item Extras item.
	 * @return {HTMLElement}
	 */
	function extrasDetail( item ) {
		var detail = el( 'div', 'tbt-notes-extras__detail' );
		var url = safeExtrasUrl( item.url );
		if ( ! url ) {
			return detail;
		}

		// Notes ships no QR library. Whichever plugin contributed the item may
		// provide one; if none did, the row degrades to the link alone — no
		// broken image, no console error.
		if ( window.TBTNotesQR && typeof window.TBTNotesQR.render === 'function' ) {
			var qr = el( 'div', 'tbt-notes-extras__qr' );
			detail.appendChild( qr );
			try {
				window.TBTNotesQR.render( qr, url );
			} catch ( e ) {
				// A broken adapter must not take the panel down with it.
				detail.removeChild( qr );
			}
		}

		var linkRow = el( 'div', 'tbt-notes-extras__linkrow' );

		// An anchor, not a button: this navigates. It is styled as a button
		// because opening the deck is the primary action here, but middle-click,
		// "open in new tab" and copy-link-address must keep working.
		var open = el( 'a', 'tbt-notes-btn tbt-notes-extras__open', t( 'extrasOpenDeck', 'Pokaż fiszki' ) );
		open.href = url;
		open.target = '_blank';
		open.rel = 'noopener noreferrer';
		linkRow.appendChild( open );

		var copy = el( 'button', 'tbt-notes-btn tbt-notes-extras__copy', t( 'extrasCopy', 'Kopiuj link' ) );
		copy.type = 'button';
		copy.addEventListener( 'click', function () {
			if ( ! navigator.clipboard || ! navigator.clipboard.writeText ) {
				return;
			}
			navigator.clipboard.writeText( url ).then( function () {
				// Brief, non-intrusive confirmation, as in the editor tooltip.
				copy.textContent = t( 'extrasCopied', 'Skopiowano' );
				copy.classList.add( 'is-copied' );
				window.setTimeout( function () {
					copy.textContent = t( 'extrasCopy', 'Kopiuj link' );
					copy.classList.remove( 'is-copied' );
				}, 1200 );
			} ).catch( function () {
				// Clipboard blocked/denied: the link itself is still right there.
			} );
		} );
		linkRow.appendChild( copy );

		detail.appendChild( linkRow );
		return detail;
	}

	/* ------------------------------------------------------- Master/detail view */

	function renderClassView( isTeacher ) {
		var cls = state.currentClass;

		// Back to top and Refresh lead the strip, right after the back arrow, and
		// are offered to students as well as teachers — a long lesson is long for
		// both.
		//
		// Page Mode only: there, the window scrolls and the strip is pinned, so
		// Back to top is always reachable and always does something. Overlay mode
		// locks body scroll and scrolls an inner container instead, so the same
		// control would be a dead glyph in a header that is a different visual
		// system — and a reload there would close the overlay.
		//
		// Refresh does not flush the saver itself: a flush sent now would go
		// without keepalive and be cancelled by the reload. The beforeunload
		// handler flushes with keepalive, and the hash brings the teacher back to
		// the same class and lesson.
		var leadButtons = [];
		if ( isPageMode ) {
			leadButtons.push( { symbol: '↑', icon: 'arrowUp', label: t( 'backToTop', 'Back to top' ), onClick: function () {
				window.scrollTo( { top: 0, behavior: 'smooth' } );
			} } );
			leadButtons.push( { symbol: '⟳', icon: 'refresh', label: t( 'refresh', 'Refresh' ), onClick: function () {
				window.location.reload();
			} } );
		}

		// Right-hand group, left to right: settings, print, search, lessons.
		var buttons = [];
		if ( isTeacher ) {
			buttons.push( { symbol: '⚙', icon: 'settings', label: t( 'manageClass', 'Class settings' ), onClick: function () {
				state.classIsNew = false;
				state.view = 'classSettings';
				render();
			} } );
		}
		buttons.push( { symbol: '⎙', icon: 'print', label: t( 'print', 'Print' ), onClick: function () {
			window.print();
		} } );
		// Search in notes: teachers in Page Mode only, between print and lessons.
		var withSearch = isPageMode && isTeacher;
		if ( withSearch ) {
			searchUi = { topbar: null, button: null };
			buttons.push( {
				symbol: '⌕',
				icon: 'search',
				label: t( 'searchNotes', 'Search notes' ),
				onClick: toggleSearch,
				setup: setupSearchButton,
			} );
		}
		buttons.push( { symbol: '☰', icon: 'lessons', label: t( 'toggleLessons', 'Show/hide lessons' ), onClick: toggleSidebar } );

		// Create the input field for the top bar if the teacher is editing a lesson
		var headerInput = null;
		if ( isTeacher && state.currentLesson ) {
			headerInput = el( 'input', 'tbt-notes-topbar__subtitle-input' );
			headerInput.type = 'text';
			headerInput.value = state.currentLesson.header || '';
			headerInput.placeholder = t( 'lessonHeaderPh', '' );
			headerInput.setAttribute( 'aria-label', t( 'lessonHeader', 'Lesson header' ) );
		}

		var topbar = buildTopbar( {
			title: cls ? ( cls.title || t( 'untitledClass', 'Untitled class' ) ) : '',
			subtitle: !isTeacher && state.currentLesson ? lessonTitlePart( state.currentLesson ) : null,
			subtitleEl: headerInput,
			onBack: isTeacher ? function () {
				flushActiveSaver();
				state.view = 'root';
				state.currentClass = null;
				state.lessons = [];
				state.currentLesson = null;
				render();
			} : ( state.classes.length > 1 ? function () {
				// A student in several classes goes back to her list; with one
				// class there is nowhere to go back to, so no arrow.
				state.view = 'studentClasses';
				state.currentClass = null;
				state.lessons = [];
				state.currentLesson = null;
				render();
			} : null ),
			leadButtons: leadButtons,
			buttons: buttons,
			after: withSearch && state.search.open ? buildSearchRow() : null,
		} );
		if ( withSearch ) {
			searchUi.topbar = topbar;
		}
		content.appendChild( topbar );

		var split = el( 'div', 'tbt-notes-split' + ( state.sidebarFolded ? ' is-folded' : '' ) );

		/* Sidebar: lessons list. */
		var sidebar = el( 'div', 'tbt-notes-sidebar' );
		var sbHead = el( 'div', 'tbt-notes-sidebar__head' );
		sbHead.appendChild( el( 'span', 'tbt-notes-sidebar__title', t( 'lessons', 'Lessons' ) ) );
		if ( isTeacher ) {
			// Same button as "+ NEW CLASS" on the classes page, one size down: both
			// are the create action for their view, so they take --primary and
			// differ only by --small. The pill, the uppercase and the tracking come
			// from the .tbt-button base; --primary adds only the filled colour and
			// --small only the metrics, so the two modifiers compose cleanly.
			var addLesson = el( 'button', modeCls(
				'tbt-button tbt-button--primary tbt-button--small',
				'tbt-notes-btn'
			), t( 'newLessonShort', '+ NEW' ) );
			addLesson.type = 'button';
			addLesson.addEventListener( 'click', createLessonFlow );
			sbHead.appendChild( addLesson );
		}
		sidebar.appendChild( sbHead );

		if ( state.loadingLessons ) {
			sidebar.appendChild( el( 'div', 'tbt-notes-loading', t( 'loading', 'Loading…' ) ) );
		} else if ( ! state.lessons.length ) {
			sidebar.appendChild( emptyBlock( t( 'noLessons', 'No lessons yet.' ) ) );
		} else {
			var nav = el( 'ul', 'tbt-notes-lesson-nav' );
			state.lessons.forEach( function ( lesson ) {
				nav.appendChild( lessonNavItem( lesson, isTeacher ) );
			} );
			sidebar.appendChild( nav );
		}

		// Contributed extras stack under the lessons list. The container is
		// always mounted so a late response can paint into it without a
		// re-render, and stays empty when there is nothing to show.
		var extrasHost = el( 'div', 'tbt-notes-extras' );
		extrasHost.setAttribute( 'data-tbt-extras', '' );
		sidebar.appendChild( extrasHost );

		split.appendChild( sidebar );

		/* Detail: selected lesson. */
		var detail = el( 'div', 'tbt-notes-detail' );

		/* Print-only header: class name + lesson and print date. Hidden on
		   screen, shown by the @media print rules in the stylesheet. */
		var printHead = el( 'div', 'tbt-notes-print-head' );
		printHead.appendChild( el( 'div', 'tbt-notes-print-head__class',
			cls ? ( cls.title || t( 'untitledClass', 'Untitled class' ) ) : '' ) );
		var printMeta = [];
		if ( state.currentLesson && state.currentLesson.header ) {
			printMeta.push( state.currentLesson.header );
		}
		printMeta.push( new Date().toLocaleDateString() );
		printHead.appendChild( el( 'div', 'tbt-notes-print-head__meta', printMeta.join( ' — ' ) ) );
		detail.appendChild( printHead );

		if ( state.loadingLessons ) {
			detail.appendChild( el( 'div', 'tbt-notes-loading', t( 'loading', 'Loading…' ) ) );
		} else if ( state.currentLesson ) {
			if ( isTeacher ) {
				// The filter lives inside the Quill toolbar; the editor stays
				// mounted and we toggle the extracted summary over it.
				renderEditorInto( detail, state.currentLesson, headerInput );
			} else {
				// Students have no toolbar, so keep a simple filter bar above the
				// read-only note and swap the content below it.
				var contentArea = el( 'div', 'tbt-notes-lesson-content' );
				detail.appendChild( buildFilterBar( state.currentLesson, contentArea ) );
				detail.appendChild( contentArea );
				renderLessonContent( contentArea, state.currentLesson );
				// A mount point for other TBT tools, outside the content area so
				// the filter buttons cannot destroy whatever is mounted in it.
				detail.appendChild( lessonFootSlot( state.currentLesson ) );
			}
		} else if ( isTeacher ) {
			var prompt = el( 'div', modeCls( 'tbt-empty', 'tbt-notes-empty' ) );
			prompt.appendChild( el( 'p', modeCls( 'tbt-empty__text', null ), t( 'noLessons', 'No lessons yet.' ) ) );
			var first = el( 'button', modeCls(
				'tbt-button tbt-button--primary',
				'tbt-notes-btn'
			), t( 'newLesson', 'New lesson' ) );
			first.type = 'button';
			first.addEventListener( 'click', createLessonFlow );
			prompt.appendChild( first );
			detail.appendChild( prompt );
		} else {
			detail.appendChild( emptyBlock( t( 'noLessons', 'No lessons yet.' ) ) );
		}
		split.appendChild( detail );

		content.appendChild( split );

		// Now that the sidebar is in the document, fill in whatever extras have
		// already arrived (a re-render for another reason must not lose them).
		paintExtras();
	}

	function toggleSidebar() {
		state.sidebarFolded = ! state.sidebarFolded;
		var split = content.querySelector( '.tbt-notes-split' );
		if ( split ) {
			split.classList.toggle( 'is-folded', state.sidebarFolded );
		}
	}

	function lessonNavItem( lesson, isTeacher ) {
		var li = el( 'li', 'tbt-notes-listitem' );
		// How paintLessonExtras() finds this row when the extras response lands.
		li.setAttribute( 'data-tbt-lesson-id', lesson.id );
		var active = state.currentLesson && state.currentLesson.id === lesson.id;
		var main = el( 'button', 'tbt-notes-listitem__main' + ( active ? ' is-active' : '' ) );
		main.type = 'button';
		// Lesson title only — the header is already a date, so no separate date line.
		// Untitled/legacy notes fall back to a safe dated title.
		main.appendChild( el( 'span', 'tbt-notes-listitem__title', lessonTitlePart( lesson ) ) );
		main.addEventListener( 'click', function () {
			selectLesson( lesson );
		} );
		li.appendChild( main );
		if ( isTeacher ) {
			li.appendChild( iconDelete( t( 'deleteLesson', 'Delete lesson' ), function () {
				deleteLessonFlow( lesson );
			} ) );
		}
		return li;
	}

	function selectLesson( lesson ) {
		if ( state.currentLesson && state.currentLesson.id === lesson.id ) {
			return;
		}
		flushActiveSaver();
		state.currentLesson = lesson;
		state.highlightFilter = 'full';
		render();
	}

	/* -------------------------------------------------------------- Read view */

	function renderReadInto( container, lesson ) {
		var wrap = el( 'div', 'tbt-notes-detail__scroll' );
		var read = el( 'div', 'tbt-notes-read' );
		read.innerHTML = lesson.body || ''; // Server-sanitised semantic HTML.
		wireAnswerReveal( read, false );
		wrap.appendChild( read );
		container.appendChild( wrap );
	}

	/* ----------------------------------------------------- Highlight filtering */

	/**
	 * Pull the highlighted fragments out of a lesson body, grouped by semantic
	 * category. Duplicates within a category are collapsed (keyed by normalised
	 * text) so a phrase highlighted twice only appears once.
	 *
	 * @param {string} html Lesson body HTML.
	 * @return {Object} Map of category key → { key, label, className, items }.
	 */
	function extractHighlights( html ) {
		var tmp = document.createElement( 'div' );
		tmp.innerHTML = html || '';
		var groups = {};
		( cfg.highlightColors || [] ).forEach( function ( c ) {
			groups[ c.key ] = {
				key: c.key,
				label: c.label,
				className: 'tbt-hl-' + c.key,
				items: [],
			};
		} );
		Object.keys( groups ).forEach( function ( key ) {
			var group = groups[ key ];
			var seen = {};
			highlightRuns( tmp, group.className ).forEach( function ( raw ) {
				var text = raw.replace( /\s+/g, ' ' ).trim();
				if ( text && ! Object.prototype.hasOwnProperty.call( seen, text ) ) {
					seen[ text ] = true;
					group.items.push( text );
				}
			} );
		} );
		return groups;
	}

	/**
	 * One highlight as the teacher made it, even when Quill stored it as
	 * several elements. A highlight over mixed formatting ("**interested** in",
	 * "water (UC)" with only "water" bold) is saved as one element per format
	 * run, each carrying the colour class. Reading element by element split it
	 * into separate items, so instead walk the text in document order and join
	 * consecutive highlighted text. Unhighlighted whitespace between two pieces
	 * joins them; any other unhighlighted text, a <br> or a new block ends the
	 * run. Mirrors TBT_Notes_Highlights::runs() on the server.
	 *
	 * @param {HTMLElement} root      Parsed lesson body.
	 * @param {string}      className Highlight class, e.g. 'tbt-hl-green'.
	 * @return {string[]} Raw run texts in document order (not yet normalised).
	 */
	function highlightRuns( root, className ) {
		var BLOCK = /^(P|LI|OL|UL|H[1-6]|BLOCKQUOTE|PRE|DIV|TABLE|TR|TD|TH)$/;
		var runs = [];
		var current = null;
		var gap = '';
		var lastBlock = null;

		function close() {
			if ( null !== current ) {
				runs.push( current );
			}
			current = null;
			gap = '';
		}

		function ancestorInfo( node ) {
			var block = root;
			var inHl = false;
			for ( var n = node.parentNode; n && n !== root; n = n.parentNode ) {
				if ( ! inHl && n.classList && n.classList.contains( className ) ) {
					inHl = true;
				}
				if ( block === root && BLOCK.test( n.nodeName ) ) {
					block = n;
				}
			}
			return { block: block, inHl: inHl };
		}

		var walker = document.createTreeWalker( root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT );
		var node;
		while ( ( node = walker.nextNode() ) ) {
			if ( 1 === node.nodeType ) {
				if ( 'BR' === node.nodeName || 'IMG' === node.nodeName ) {
					close();
				}
				continue;
			}
			var text = node.nodeValue || '';
			if ( '' === text ) {
				continue;
			}
			var info = ancestorInfo( node );
			if ( info.block !== lastBlock ) {
				close();
				lastBlock = info.block;
			}
			if ( info.inHl ) {
				current = ( null === current ? '' : current + gap ) + text;
				gap = '';
			} else if ( null !== current && ! /\S/.test( text ) ) {
				gap += text;
			} else {
				close();
			}
		}
		close();
		return runs;
	}

	/**
	 * Highlight filter control: one button per view instead of a dropdown.
	 * Category buttons are tinted with their highlight colour via data-color;
	 * 'full' and 'all' stay neutral because they are not categories. Exactly one
	 * button is pressed at a time. `onChange` runs after state is updated.
	 *
	 * Students get it above the read-only note. Teachers get it inside the Quill
	 * toolbar with `opts.compact`: short chip labels, the full name as the
	 * tooltip. The buttons carry no ql-* class, so Quill's Toolbar module leaves
	 * them alone. `wrap.tbtSync` refreshes the pressed state without a re-render.
	 *
	 * @param {Function} onChange Runs after state.highlightFilter changes.
	 * @param {Object}   [opts]   { compact: true } for the teacher toolbar.
	 */
	function buildHighlightFilterButtons( onChange, opts ) {
		var compact = !! ( opts && opts.compact );
		var wrap = el( 'div', 'tbt-notes-filterbtns' );
		wrap.setAttribute( 'role', 'group' );
		wrap.setAttribute( 'aria-label', t( 'show', 'Show' ) );

		wrap.appendChild( el( 'span', 'tbt-notes-filterbtns__label', t( 'show', 'Show' ) + ':' ) );

		var options = compact ? [
			{ value: 'full', label: t( 'filterFullChip', 'Full' ), title: t( 'fullNote', 'Full note' ), color: null },
			{ value: 'all', label: t( 'filterAllChip', 'All' ), title: t( 'allHighlights', 'All highlights' ), color: null },
		] : [
			{ value: 'full', label: t( 'fullNote', 'Full note' ), color: null },
			{ value: 'all', label: t( 'filterAllShort', 'Highlights' ), color: null },
		];
		( cfg.highlightColors || [] ).forEach( function ( c ) {
			options.push( compact ? {
				value: c.key,
				label: c.chip || c.short || c.label,
				title: c.label,
				color: c.key,
			} : { value: c.key, label: c.short || c.label, color: c.key } );
		} );

		var buttons = [];

		function sync() {
			var active = state.highlightFilter || 'full';
			buttons.forEach( function ( b ) {
				var on = b.getAttribute( 'data-filter' ) === active;
				b.setAttribute( 'aria-pressed', on ? 'true' : 'false' );
			} );
		}

		options.forEach( function ( o ) {
			var b = el( 'button', 'tbt-notes-filterbtn', o.label );
			b.type = 'button';
			b.setAttribute( 'data-filter', o.value );
			if ( o.title ) {
				b.title = o.title;
				b.setAttribute( 'aria-label', o.title );
			}
			if ( o.color ) {
				b.setAttribute( 'data-color', o.color );
			}
			b.addEventListener( 'click', function () {
				if ( state.highlightFilter === o.value ) {
					return;
				}
				state.highlightFilter = o.value;
				sync();
				if ( onChange ) {
					onChange();
				}
			} );
			buttons.push( b );
			wrap.appendChild( b );
		} );

		sync();
		wrap.tbtSync = sync;
		return wrap;
	}

	/**
	 * Student-only filter bar: the filter buttons above the read-only note.
	 */
	function buildFilterBar( lesson, contentArea ) {
		var bar = el( 'div', 'tbt-notes-filterbar' );
		bar.appendChild( buildHighlightFilterButtons( function () {
			renderLessonContent( contentArea, lesson );
		} ) );
		return bar;
	}

	/**
	 * Student-only mount point under the note: an empty element another TBT
	 * plugin can render into, carrying the two ids it needs.
	 *
	 * Deliberately a sibling of the content area rather than a child of it.
	 * Pressing a highlight filter clears and refills the content area, so
	 * anything mounted inside it would be destroyed by a filter press; out here
	 * the slot survives untouched.
	 *
	 * Empty and unstyled: Notes puts nothing in it and reserves no space for
	 * it, and the plugin that mounts into it owns every pixel it then shows.
	 * Students only — the teacher's editor branch gets no slot.
	 *
	 * @param {Object} lesson The open lesson.
	 * @return {HTMLElement} The empty slot element.
	 */
	function lessonFootSlot( lesson ) {
		var cls = state.currentClass;
		// The lesson's own class_id first, so the two ids always describe the
		// same note; the open class is only a fallback.
		var classId = parseInt( lesson.class_id, 10 ) || ( cls && parseInt( cls.id, 10 ) ) || 0;
		var slot = el( 'div', 'tbt-notes-slot' );
		slot.setAttribute( 'data-tbt-slot', 'lesson-foot' );
		slot.setAttribute( 'data-class-id', String( classId ) );
		slot.setAttribute( 'data-lesson-id', String( parseInt( lesson.id, 10 ) || 0 ) );
		return slot;
	}

	/**
	 * Render the read-only lesson content for the current filter: the full note
	 * when 'full', otherwise an extracted-highlights list. (Students only — the
	 * teacher editor toggles its summary in place without re-rendering Quill.)
	 */
	function renderLessonContent( container, lesson ) {
		clear( container );
		var filter = state.highlightFilter || 'full';
		if ( filter === 'full' ) {
			renderReadInto( container, lesson );
		} else {
			renderHighlightSummaryInto( container, lesson, filter, false );
		}
	}

	/**
	 * Render the extracted highlights as a grouped list. `filter` is either 'all'
	 * (every category) or a single category key. The 'pink' (Pronunciation)
	 * category is special: it shows a playable audio list instead of plain text.
	 */
	function renderHighlightSummaryInto( container, lesson, filter, isTeacher ) {
		if ( filter === 'pink' ) {
			renderPronunciationInto( container, lesson, !! isTeacher );
			return;
		}

		if ( filter === 'blue' ) {
			renderExpressionCardsInto( container, lesson, !! isTeacher );
			return;
		}

		var wrap = el( 'div', 'tbt-notes-detail__scroll' );
		var summary = el( 'div', 'tbt-notes-highlight-summary' );
		var groups = extractHighlights( lesson.body || '' );

		var keys = filter === 'all'
			? ( cfg.highlightColors || [] ).map( function ( c ) {
				return c.key;
			} )
			: [ filter ];

		var any = false;
		keys.forEach( function ( key ) {
			var group = groups[ key ];
			if ( ! group || ! group.items.length ) {
				return;
			}
			any = true;
			var section = el( 'section', 'tbt-notes-highlight-group' );
			section.appendChild( el( 'h2', null, group.label ) );
			var ul = el( 'ul' );
			group.items.forEach( function ( text ) {
				var li = el( 'li' );
				li.appendChild( el( 'span', group.className, text ) );
				ul.appendChild( li );
			} );
			section.appendChild( ul );
			summary.appendChild( section );
		} );

		if ( ! any ) {
			summary.appendChild( emptyBlock( t( 'noHighlightsFound', 'No highlighted items in this category.' ) ) );
		}

		wrap.appendChild( summary );
		container.appendChild( wrap );
	}

	/* ------------------------------------------------------ Pronunciation audio */

	/**
	 * Pronunciation (pink) view. Fetches the lesson's pronunciation items from
	 * the server (teacher: every pink item with audio flags; student: only
	 * generated ones) and renders a playable list. Audio is never shown in the
	 * full note — only here, under the Pronunciation filter.
	 */
	function renderPronunciationInto( container, lesson, isTeacher ) {
		var wrap = el( 'div', 'tbt-notes-detail__scroll' );
		var summary = el( 'div', 'tbt-notes-highlight-summary' );
		var section = el( 'section', 'tbt-notes-highlight-group' );
		section.appendChild( el( 'h2', null, t( 'pronunciation', 'Pronunciation' ) ) );
		var list = el( 'ul', 'tbt-pronunciation-list' );
		section.appendChild( list );
		summary.appendChild( section );
		wrap.appendChild( summary );
		container.appendChild( wrap );

		list.appendChild( el( 'li', 'tbt-notes-empty', t( 'loading', 'Loading…' ) ) );

		api( 'GET', 'lessons/' + lesson.id + '/pronunciations' ).then( function ( data ) {
			clear( list );
			var items = ( data && data.items ) || [];
			if ( ! items.length ) {
				var msg = isTeacher
					? t( 'noHighlightsFound', 'No highlighted items in this category.' )
					: t( 'noPronAudio', 'No pronunciation audio has been added yet.' );
				list.appendChild( el( 'li', 'tbt-notes-empty', msg ) );
				return;
			}
			items.forEach( function ( item ) {
				list.appendChild( pronunciationItem( lesson, item, isTeacher ) );
			} );
		} ).catch( function ( err ) {
			clear( list );
			var li = el( 'li' );
			li.appendChild( errorBlock( err.message ) );
			list.appendChild( li );
		} );
	}

	/**
	 * One row in the pronunciation list: the pink-highlighted text plus either a
	 * Play button (audio exists) or a Generate audio button. The Generate button
	 * is driven by the per-item can_generate flag from the server (which folds in
	 * the student-generation switch), not by isTeacher.
	 */
	function pronunciationItem( lesson, item, isTeacher ) {
		var li = el( 'li', 'tbt-pronunciation-item' );
		li.appendChild( el( 'span', 'tbt-pronunciation-text tbt-hl-pink', item.text ) );
		var actions = el( 'span', 'tbt-pronunciation-actions' );
		li.appendChild( actions );

		function renderPlay( url ) {
			clear( actions );
			var btn = el( 'button', 'tbt-notes-btn tbt-notes-btn--ghost tbt-pronunciation-play' );
			btn.type = 'button';
			btn.textContent = '▶ ' + t( 'play', 'Play' );
			var audio = null;
			btn.addEventListener( 'click', function () {
				if ( ! audio ) {
					audio = new Audio( url );
					audio.addEventListener( 'ended', function () {
						btn.textContent = '▶ ' + t( 'play', 'Play' );
					} );
					audio.addEventListener( 'error', function () {
						btn.textContent = '▶ ' + t( 'play', 'Play' );
					} );
				}
				if ( ! audio.paused ) {
					audio.pause();
					audio.currentTime = 0;
					btn.textContent = '▶ ' + t( 'play', 'Play' );
					return;
				}
				btn.textContent = t( 'playing', 'Playing…' );
				audio.play().catch( function () {
					btn.textContent = '▶ ' + t( 'play', 'Play' );
				} );
			} );
			actions.appendChild( btn );
		}

		function renderGenerate() {
			clear( actions );
			var btn = el( 'button', 'tbt-notes-btn tbt-pronunciation-generate' );
			btn.type = 'button';
			btn.textContent = t( 'generateAudio', 'Generate audio' );
			btn.addEventListener( 'click', function () {
				btn.disabled = true;
				btn.textContent = t( 'generating', 'Generating…' );
				api( 'POST', 'lessons/' + lesson.id + '/pronunciations', { text: item.text } ).then( function ( data ) {
					if ( data && data.item && data.item.audio_url ) {
						renderPlay( data.item.audio_url );
					} else {
						throw new Error( t( 'audioError', 'Could not generate audio. Please try again.' ) );
					}
				} ).catch( function ( err ) {
					btn.disabled = false;
					btn.textContent = t( 'generateAudio', 'Generate audio' );
					actions.appendChild( el( 'span', 'tbt-pronunciation-error', err.message ) );
				} );
			} );
			actions.appendChild( btn );
		}

		if ( item.has_audio && item.audio_url ) {
			renderPlay( item.audio_url );
		} else if ( item.can_generate ) {
			renderGenerate();
		}
		return li;
	}

	/* ------------------------------------------------------ Expression cards */

	/**
	 * Expression-card (blue) view. Fetches the lesson's blue "Useful expression"
	 * items from the server (teacher: every blue item with card flags; student:
	 * only approved cards) and renders them. Cards never appear in the full note —
	 * only here, under the Useful expression filter.
	 */
	function renderExpressionCardsInto( container, lesson, isTeacher ) {
		var wrap = el( 'div', 'tbt-notes-detail__scroll' );
		var summary = el( 'div', 'tbt-notes-highlight-summary' );
		var section = el( 'section', 'tbt-notes-highlight-group' );
		section.appendChild( el( 'h2', null, t( 'usefulExpression', 'Useful expression' ) ) );
		var list = el( 'ul', 'tbt-expression-list' );
		section.appendChild( list );
		summary.appendChild( section );
		wrap.appendChild( summary );
		container.appendChild( wrap );

		list.appendChild( el( 'li', 'tbt-notes-empty', t( 'loading', 'Loading…' ) ) );

		api( 'GET', 'lessons/' + lesson.id + '/expression-cards' ).then( function ( data ) {
			clear( list );
			var items = ( data && data.items ) || [];
			if ( ! items.length ) {
				var msg = isTeacher
					? t( 'noHighlightsFound', 'No highlighted items in this category.' )
					: t( 'noExpressionCards', 'No useful expression cards have been added yet.' );
				list.appendChild( el( 'li', 'tbt-notes-empty', msg ) );
				return;
			}
			items.forEach( function ( item ) {
				list.appendChild( expressionCardItem( lesson, item, isTeacher ) );
			} );
		} ).catch( function ( err ) {
			clear( list );
			var li = el( 'li' );
			li.appendChild( errorBlock( err.message ) );
			list.appendChild( li );
		} );
	}

	/**
	 * One row in the expression-card list.
	 *
	 * Teacher: the blue text plus either a "Generate card" button (no card yet) or
	 * an editable card (Polish + example textareas, status, Save/Approve/
	 * Regenerate). Student: a static, read-only card (any status); when the server
	 * allows it (item.can_generate on a cardless item) a "Generate card" button
	 * that produces the same read-only card in place.
	 */
	function expressionCardItem( lesson, item, isTeacher ) {
		var li = el( 'li', 'tbt-expression-item' );

		// ---- Student: read-only card, plus (when allowed) a Generate button. ----
		if ( ! isTeacher ) {
			// Same head structure as the teacher card, so the add-to-dictionary
			// control sits in the same right-aligned actions slot in both views.
			var studentHead = el( 'div', 'tbt-expression-head' );
			studentHead.appendChild( el( 'span', 'tbt-expression-text tbt-hl-blue', item.text ) );
			var studentActions = el( 'span', 'tbt-expression-actions' );
			studentHead.appendChild( studentActions );
			li.appendChild( studentHead );
			var studentBody = el( 'div', 'tbt-expression-body' );
			li.appendChild( studentBody );

			// Read-only Polish + Example rows. Reads only polish_translation /
			// example_sentence; status and card_id are ignored for students.
			function renderStudentCard( data ) {
				clear( studentBody );
				var card = el( 'div', 'tbt-expression-card' );
				var pRow = el( 'div', 'tbt-expression-readrow' );
				pRow.appendChild( el( 'strong', null, t( 'polishLabel', 'Polish' ) + ': ' ) );
				pRow.appendChild( document.createTextNode( data.polish_translation || '' ) );
				card.appendChild( pRow );
				var eRow = el( 'div', 'tbt-expression-readrow' );
				eRow.appendChild( el( 'strong', null, t( 'exampleLabel', 'Example' ) + ': ' ) );
				eRow.appendChild( document.createTextNode( data.example_sentence || '' ) );
				card.appendChild( eRow );
				studentBody.appendChild( card );
				// Any card a student can see is addable: read-only students only
				// ever receive approved cards, and can-generate students see their
				// own fresh cards, whose status the server deliberately omits.
				clear( studentActions );
				studentActions.appendChild( dictAddControl( lesson, item.text, function () {
					return data.polish_translation || '';
				} ) );
			}

			if ( item.has_card ) {
				renderStudentCard( item );
			} else if ( item.can_generate ) {
				var genBtn = el( 'button', 'tbt-notes-btn tbt-expression-generate' );
				genBtn.type = 'button';
				genBtn.textContent = t( 'generateCard', 'Generate card' );
				genBtn.addEventListener( 'click', function () {
					genBtn.disabled = true;
					genBtn.textContent = t( 'generating', 'Generating…' );
					api( 'POST', 'lessons/' + lesson.id + '/expression-cards', { text: item.text } ).then( function ( data ) {
						if ( data && data.item && data.item.has_card ) {
							renderStudentCard( data.item );
						} else {
							throw new Error( t( 'cardError', 'Could not generate the expression card. Please try again.' ) );
						}
					} ).catch( function ( err ) {
						genBtn.disabled = false;
						genBtn.textContent = t( 'generateCard', 'Generate card' );
						studentActions.appendChild( el( 'span', 'tbt-expression-error', err.message ) );
					} );
				} );
				// In the head's actions slot, so it sits on the item's line like
				// the teacher's button and the pronunciation Generate audio button.
				studentActions.appendChild( genBtn );
			}
			// else: no card and generation is off → render nothing extra (the
			// server won't send cardless items to students in that case anyway).
			return li;
		}

		// ---- Teacher: header (text + optional inline action) and a body. ----
		var head = el( 'div', 'tbt-expression-head' );
		head.appendChild( el( 'span', 'tbt-expression-text tbt-hl-blue', item.text ) );
		var headActions = el( 'span', 'tbt-expression-actions' );
		head.appendChild( headActions );
		li.appendChild( head );

		var body = el( 'div', 'tbt-expression-body' );
		li.appendChild( body );

		// Re-render the row's body for the given item state.
		function paint( current ) {
			clear( headActions );
			clear( body );
			if ( current.has_card ) {
				renderCard( current );
			} else {
				renderGenerate();
			}
		}

		function renderGenerate() {
			var btn = el( 'button', 'tbt-notes-btn tbt-expression-generate' );
			btn.type = 'button';
			btn.textContent = t( 'generateCard', 'Generate card' );
			btn.addEventListener( 'click', function () {
				btn.disabled = true;
				btn.textContent = t( 'generating', 'Generating…' );
				api( 'POST', 'lessons/' + lesson.id + '/expression-cards', { text: item.text } ).then( function ( data ) {
					if ( data && data.item && data.item.has_card ) {
						paint( data.item );
					} else {
						throw new Error( t( 'cardError', 'Could not generate the expression card. Please try again.' ) );
					}
				} ).catch( function ( err ) {
					btn.disabled = false;
					btn.textContent = t( 'generateCard', 'Generate card' );
					headActions.appendChild( el( 'span', 'tbt-expression-error', err.message ) );
				} );
			} );
			headActions.appendChild( btn );
		}

		function renderCard( current ) {
			var card = el( 'div', 'tbt-expression-card' );

			// Polish field.
			var pField = el( 'div', 'tbt-expression-field' );
			pField.appendChild( el( 'label', null, t( 'polishLabel', 'Polish' ) ) );
			var pArea = el( 'textarea' );
			pArea.value = current.polish_translation || '';
			pField.appendChild( pArea );
			card.appendChild( pField );

			// Example field.
			var eField = el( 'div', 'tbt-expression-field' );
			eField.appendChild( el( 'label', null, t( 'exampleLabel', 'Example' ) ) );
			var eArea = el( 'textarea' );
			eArea.value = current.example_sentence || '';
			eField.appendChild( eArea );
			card.appendChild( eField );

			// Status line.
			var statusRow = el( 'div', 'tbt-expression-status' );
			statusRow.appendChild( el( 'span', null, t( 'statusLabel', 'Status' ) + ': ' ) );
			var isApproved = current.status === 'approved';
			var badge = el(
				'span',
				'tbt-expression-status--' + ( isApproved ? 'approved' : 'draft' ),
				isApproved ? t( 'statusApproved', 'Approved' ) : t( 'statusDraft', 'Draft' )
			);
			statusRow.appendChild( badge );
			card.appendChild( statusRow );

			// Actions.
			var actions = el( 'div', 'tbt-expression-actions' );
			var msgSlot = el( 'span', 'tbt-expression-msg' );

			var saveBtn = el( 'button', 'tbt-notes-btn' );
			saveBtn.type = 'button';
			saveBtn.textContent = t( 'save', 'Save' );

			var approveBtn = null;
			if ( ! isApproved ) {
				approveBtn = el( 'button', 'tbt-notes-btn' );
				approveBtn.type = 'button';
				approveBtn.textContent = t( 'approve', 'Approve' );
			}

			var regenBtn = el( 'button', 'tbt-notes-btn tbt-notes-btn--ghost' );
			regenBtn.type = 'button';
			regenBtn.textContent = t( 'regenerate', 'Regenerate' );

			// Copy: the example sentence exactly as it stands in the box, unsaved
			// edits included. Deliberately outside setBusy() — copying never
			// conflicts with a save.
			var copyBtn = el( 'button', 'tbt-notes-btn tbt-notes-btn--ghost tbt-expression-copy' );
			copyBtn.type = 'button';
			copyBtn.textContent = t( 'copy', 'Copy' );
			var copyTimer = 0;

			function syncCopyBtn() {
				copyBtn.disabled = '' === eArea.value.trim();
			}
			syncCopyBtn();
			eArea.addEventListener( 'input', syncCopyBtn );

			function setBusy( busy ) {
				saveBtn.disabled = busy;
				if ( approveBtn ) {
					approveBtn.disabled = busy;
				}
				regenBtn.disabled = busy;
			}

			function showError( text ) {
				clear( msgSlot );
				msgSlot.className = 'tbt-expression-error';
				msgSlot.textContent = text;
			}

			function showSaved() {
				clear( msgSlot );
				msgSlot.className = 'tbt-expression-msg';
				msgSlot.textContent = t( 'cardSaved', 'Saved' );
			}

			// Save keeps the current status (preferred v1 behaviour).
			saveBtn.addEventListener( 'click', function () {
				setBusy( true );
				clear( msgSlot );
				api( 'PATCH', 'expression-cards/' + current.card_id, {
					polish_translation: pArea.value,
					example_sentence: eArea.value
				} ).then( function ( data ) {
					if ( data && data.item ) {
						paint( data.item );
					} else {
						setBusy( false );
						showSaved();
					}
				} ).catch( function ( err ) {
					setBusy( false );
					showError( err.message );
				} );
			} );

			if ( approveBtn ) {
				// Approve saves any edits first, then sets status=approved.
				approveBtn.addEventListener( 'click', function () {
					setBusy( true );
					clear( msgSlot );
					api( 'PATCH', 'expression-cards/' + current.card_id, {
						polish_translation: pArea.value,
						example_sentence: eArea.value,
						status: 'approved'
					} ).then( function ( data ) {
						paint( ( data && data.item ) || current );
					} ).catch( function ( err ) {
						setBusy( false );
						showError( err.message );
					} );
				} );
			}

			function copyFeedback() {
				// One timer per card; a second click restarts it. Success is shown
				// on the button, not in msgSlot, so a "Saved" message survives.
				window.clearTimeout( copyTimer );
				copyBtn.textContent = t( 'copied', 'Copied ✓' );
				copyBtn.classList.add( 'is-copied' );
				copyTimer = window.setTimeout( function () {
					copyTimer = 0;
					copyBtn.textContent = t( 'copy', 'Copy' );
					copyBtn.classList.remove( 'is-copied' );
				}, 1500 );
			}

			function copyFallback() {
				var ok = false;
				var text = eArea.value.trim();
				var start = eArea.value.indexOf( text );
				try {
					eArea.focus();
					eArea.select();
					// Select only the trimmed sentence, matching the clipboard path.
					eArea.setSelectionRange( start, start + text.length );
					ok = document.execCommand( 'copy' );
				} catch ( err ) {
					ok = false;
				}
				if ( ok ) {
					copyFeedback();
				} else {
					showError( t( 'copyFailed', 'Copy failed — select the sentence and press Ctrl+C' ) );
				}
			}

			copyBtn.addEventListener( 'click', function () {
				var text = eArea.value.trim();
				if ( ! text ) {
					return;
				}
				if ( navigator.clipboard && navigator.clipboard.writeText ) {
					navigator.clipboard.writeText( text ).then( copyFeedback, copyFallback );
				} else {
					copyFallback();
				}
			} );

			regenBtn.addEventListener( 'click', function () {
				setBusy( true );
				clear( msgSlot );
				regenBtn.textContent = t( 'generating', 'Generating…' );
				api( 'POST', 'lessons/' + lesson.id + '/expression-cards', {
					text: item.text,
					force: true
				} ).then( function ( data ) {
					paint( ( data && data.item ) || current );
				} ).catch( function ( err ) {
					setBusy( false );
					regenBtn.textContent = t( 'regenerate', 'Regenerate' );
					showError( err.message );
				} );
			} );

			actions.appendChild( saveBtn );
			if ( approveBtn ) {
				actions.appendChild( approveBtn );
			}
			actions.appendChild( regenBtn );
			actions.appendChild( copyBtn );
			actions.appendChild( msgSlot );
			card.appendChild( actions );

			body.appendChild( card );

			// Approved cards get the add-to-dictionary control in the head row
			// (paint() cleared it, so approval state is always current — a
			// regenerated card drops back to draft and loses the +). Polish is
			// read from the textarea at click time, so unsaved edits carry over.
			if ( isApproved ) {
				headActions.appendChild( dictAddControl( lesson, item.text, function () {
					return pArea.value;
				} ) );
			}
		}

		paint( item );
		return li;
	}

	/* ---------------------------------------- Add to TBT Dictionary (blue) */

	// Bridge to the TBT Dictionary plugin (tbt-dictionary/v1 REST, cookie +
	// wp_rest nonce, the same nonce Notes already sends). The Dictionary scopes
	// every read and write to the session user and awards the new-word point
	// itself. cfg.dictRestUrl is only set while the Dictionary is active; without
	// it the + control is not shown at all.

	// Expressions added this session, keyed by lesson + expression text, so a
	// re-render (filter change, card repaint) keeps the "Added ✓" state and a
	// second click cannot double-insert. Deliberately not persisted — the
	// Dictionary refuses duplicates itself, and a page reload resetting the
	// affordance is acceptable per spec.
	var dictAdded = {};

	function dictKey( lesson, word ) {
		return ( lesson && lesson.id ) + '\u0001' + word;
	}

	var DICT_ERR = 'Could not add to your dictionary. Please try again.';

	// Same inline-SVG approach as TOOLTIP_ICONS: a static, trusted string.
	var DICT_ADD_ICON =
		'<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
		'<path d="M12 5v14"/><path d="M5 12h14"/></svg>';

	function dictAvailable() {
		return !! cfg.dictRestUrl;
	}

	/**
	 * One Dictionary REST call. Mirrors api() (JSON, nonce, same-origin), but
	 * keeps the error's code and data so a 409 can be read, and falls back to
	 * the generic message when the server sent none.
	 */
	function dictApi( method, path, body ) {
		var opts = {
			method: method,
			headers: {
				'Content-Type': 'application/json',
				'X-WP-Nonce': cfg.nonce,
			},
			credentials: 'same-origin',
		};
		if ( body !== undefined ) {
			opts.body = JSON.stringify( body );
		}
		return fetch( cfg.dictRestUrl + path, opts ).then( function ( res ) {
			return res.json().catch( function () {
				return null;
			} ).then( function ( data ) {
				if ( ! res.ok ) {
					var err = new Error( ( data && data.code && 0 === String( data.code ).indexOf( 'tbtdic_' ) && data.message ) || t( 'dictError', DICT_ERR ) );
					err.status = res.status;
					err.code = ( data && data.code ) || '';
					err.data = ( data && data.data ) || {};
					throw err;
				}
				return data;
			} );
		} ).catch( function ( err ) {
			if ( err && err.status ) {
				throw err;
			}
			throw new Error( t( 'dictError', DICT_ERR ) ); // Network failure.
		} );
	}

	/**
	 * The learner's dictionary groups, newest first: [{ id, name }]. The
	 * Dictionary lists them oldest first; the newest is the likeliest target.
	 */
	function pdFetchGroups() {
		return dictApi( 'GET', 'state' ).then( function ( data ) {
			var rows = ( data && Array.isArray( data.groups ) ) ? data.groups : [];
			var out = [];
			rows.forEach( function ( row ) {
				var id = parseInt( row && row.id, 10 );
				if ( id > 0 ) {
					out.push( { id: id, name: String( ( row && row.name ) || '' ) } );
				}
			} );
			return out.reverse();
		} );
	}

	/**
	 * Insert one word. A word already in the dictionary (409 tbtdic_duplicate)
	 * counts as done: the learner has it, and the + should not keep inviting a
	 * second try. A fresh word gets its AI fill-in (phonetics, example,
	 * missing translation) started at once, as the Dictionary page does;
	 * fire-and-forget, as a failure there leaves the word as typed.
	 */
	function pdAddWord( groupId, word, translation ) {
		return dictApi( 'POST', 'words', {
			group_id: groupId,
			term: word,
			translation: translation || '',
		} ).then( function ( data ) {
			var id = parseInt( data && data.word && data.word.id, 10 );
			if ( ! ( id > 0 ) ) {
				throw new Error( t( 'dictError', DICT_ERR ) );
			}
			if ( data.word.ai_status === 'pending' ) {
				dictApi( 'POST', 'words/' + id + '/fill' ).catch( function () {} );
			}
			return data;
		}, function ( err ) {
			if ( err && 'tbtdic_duplicate' === err.code ) {
				return { duplicate: true };
			}
			throw err;
		} );
	}

	/**
	 * Create a group and resolve its id. A name the learner already uses
	 * (409 tbtdic_group_exists) resolves to that group.
	 */
	function pdCreateGroup( name ) {
		return dictApi( 'POST', 'groups', { name: name } ).then( function ( data ) {
			var id = parseInt( data && data.group && data.group.id, 10 );
			if ( ! ( id > 0 ) ) {
				throw new Error( t( 'dictError', DICT_ERR ) );
			}
			return id;
		}, function ( err ) {
			var id = parseInt( err && err.data && err.data.group && err.data.group.id, 10 );
			if ( err && 'tbtdic_group_exists' === err.code && id > 0 ) {
				return id;
			}
			throw err;
		} );
	}

	/* -- Group-picker menu: one shared floating panel, anchored to a + button -- */

	var dictMenuEl = null;
	var dictMenuState = null; // { anchor, onPick, busy }

	function ensureDictMenu() {
		if ( dictMenuEl ) {
			return dictMenuEl;
		}
		// Lives on <body>: the notes panel is transformed (overlay slide), which
		// would re-anchor position:fixed descendants, and its scroll containers
		// would clip an absolutely positioned menu. The tbt-notes-app class is
		// carried along so the --tbt-* design tokens still apply.
		dictMenuEl = el( 'div', 'tbt-notes-app tbt-dict-menu' );
		dictMenuEl.hidden = true;
		// Same guard as the highlight popup: pressing inside the menu must not
		// blur the editor or drop a Quill selection. The new-group input is
		// exempt so it can still take focus.
		dictMenuEl.addEventListener( 'mousedown', function ( e ) {
			if ( ! e.target || 'INPUT' !== e.target.tagName ) {
				e.preventDefault();
			}
		} );
		document.body.appendChild( dictMenuEl );
		return dictMenuEl;
	}

	/**
	 * Anchor the menu to the + button: right-aligned below it, flipped above
	 * when it would overflow the viewport bottom — the same measure-then-flip
	 * approach as the selection highlight popup, in fixed coordinates.
	 */
	function positionDictMenu( anchor ) {
		var rect = anchor.getBoundingClientRect();
		dictMenuEl.hidden = false; // Must be visible to measure its size.
		var mw = dictMenuEl.offsetWidth;
		var mh = dictMenuEl.offsetHeight;
		var left = rect.right - mw;
		var maxLeft = window.innerWidth - mw - 8;
		if ( left > maxLeft ) {
			left = maxLeft;
		}
		if ( left < 8 ) {
			left = 8;
		}
		var top = rect.bottom + 6;
		if ( top + mh > window.innerHeight - 8 ) {
			top = rect.top - mh - 6;
			if ( top < 8 ) {
				top = rect.bottom + 6;
			}
		}
		dictMenuEl.style.left = left + 'px';
		dictMenuEl.style.top = top + 'px';
	}

	function onDictDocMousedown( e ) {
		var anchor = dictMenuState && dictMenuState.anchor;
		if ( dictMenuEl.contains( e.target ) || ( anchor && anchor.contains( e.target ) ) ) {
			return;
		}
		closeDictMenu();
	}

	function onDictDocKeydown( e ) {
		if ( 'Escape' === e.key ) {
			// Capture-phase + stopPropagation so Escape closes only the menu, not
			// the notes overlay behind it.
			e.stopPropagation();
			closeDictMenu();
		}
	}

	function onDictReflow( e ) {
		// Scrolling the group list itself must not dismiss it; any outer scroll
		// or resize closes the menu (its fixed anchor point is gone).
		if ( e && 'scroll' === e.type && e.target && 1 === e.target.nodeType && dictMenuEl.contains( e.target ) ) {
			return;
		}
		closeDictMenu();
	}

	function closeDictMenu() {
		if ( ! dictMenuState ) {
			return;
		}
		var anchor = dictMenuState.anchor;
		dictMenuState = null;
		dictMenuEl.hidden = true;
		clear( dictMenuEl );
		if ( anchor ) {
			anchor.setAttribute( 'aria-expanded', 'false' );
		}
		document.removeEventListener( 'mousedown', onDictDocMousedown, true );
		document.removeEventListener( 'keydown', onDictDocKeydown, true );
		window.removeEventListener( 'scroll', onDictReflow, true );
		window.removeEventListener( 'resize', onDictReflow );
	}

	/**
	 * Open the picker for one + button. onPick( {id, name} ) performs the add
	 * and resolves on success; the menu shows Adding…/errors around it.
	 */
	function openDictMenu( anchor, onPick ) {
		if ( dictMenuState && dictMenuState.anchor === anchor ) {
			closeDictMenu(); // Second click on the same + toggles the menu shut.
			return;
		}
		closeDictMenu();
		ensureDictMenu();

		var state = { anchor: anchor, onPick: onPick, busy: false };
		dictMenuState = state;
		anchor.setAttribute( 'aria-expanded', 'true' );

		document.addEventListener( 'mousedown', onDictDocMousedown, true );
		document.addEventListener( 'keydown', onDictDocKeydown, true );
		window.addEventListener( 'scroll', onDictReflow, true );
		window.addEventListener( 'resize', onDictReflow );

		renderDictMenuMessage( t( 'loading', 'Loading…' ), false );
		positionDictMenu( anchor );

		pdFetchGroups().then( function ( groups ) {
			if ( dictMenuState !== state ) {
				return;
			}
			renderDictMenuGroups( state, groups );
			positionDictMenu( anchor );
		} ).catch( function ( err ) {
			if ( dictMenuState !== state ) {
				return;
			}
			renderDictMenuMessage( ( err && err.message ) || t( 'dictError', DICT_ERR ), true );
			positionDictMenu( anchor );
		} );
	}

	function renderDictMenuMessage( text, isError ) {
		clear( dictMenuEl );
		dictMenuEl.appendChild(
			el( 'div', 'tbt-dict-menu__msg' + ( isError ? ' tbt-dict-menu__msg--error' : '' ), text )
		);
	}

	/**
	 * Menu content: a row per group, or — for a learner with no groups yet — an
	 * inline "＋ New group" name input that creates the group and continues the
	 * same add in one interaction.
	 */
	function renderDictMenuGroups( state, groups ) {
		clear( dictMenuEl );
		dictMenuEl.appendChild( el( 'div', 'tbt-dict-menu__label', t( 'dictGroupsLabel', 'Add to dictionary group' ) ) );

		var msg = el( 'div', 'tbt-dict-menu__msg' );
		msg.hidden = true;

		function showMsg( text, isError ) {
			msg.hidden = false;
			msg.className = 'tbt-dict-menu__msg' + ( isError ? ' tbt-dict-menu__msg--error' : '' );
			msg.textContent = text;
		}

		function setDisabled( disabled ) {
			var controls = dictMenuEl.querySelectorAll( 'button, input' );
			for ( var i = 0; i < controls.length; i++ ) {
				controls[ i ].disabled = disabled;
			}
		}

		function beginBusy() {
			state.busy = true;
			setDisabled( true );
			showMsg( t( 'dictAdding', 'Adding…' ), false );
			positionDictMenu( state.anchor );
		}

		function failBusy( err ) {
			state.busy = false;
			if ( dictMenuState !== state ) {
				return;
			}
			setDisabled( false );
			showMsg( ( err && err.message ) || t( 'dictError', DICT_ERR ), true );
			positionDictMenu( state.anchor );
		}

		// Run the actual add; close on success, report + re-enable on failure.
		function runAdd( group ) {
			state.onPick( group ).then( function () {
				if ( dictMenuState === state ) {
					closeDictMenu();
				}
			} ).catch( failBusy );
		}

		function groupRow( group ) {
			var row = el( 'button', 'tbt-dict-menu__item', group.name );
			row.type = 'button';
			row.addEventListener( 'click', function () {
				if ( state.busy ) {
					return;
				}
				beginBusy();
				runAdd( group );
			} );
			return row;
		}

		if ( groups.length ) {
			var list = el( 'div', 'tbt-dict-menu__list' );
			groups.forEach( function ( group ) {
				list.appendChild( groupRow( group ) );
			} );
			dictMenuEl.appendChild( list );
		} else {
			var wrap = el( 'div', 'tbt-dict-menu__new' );
			var input = el( 'input', 'tbt-notes-input tbt-dict-menu__input' );
			input.type = 'text';
			input.placeholder = t( 'dictNewGroupPh', 'New group name' );
			input.setAttribute( 'aria-label', t( 'dictNewGroup', '＋ New group' ) );
			var createBtn = el( 'button', 'tbt-notes-btn tbt-dict-menu__create', t( 'dictCreate', 'Create' ) );
			createBtn.type = 'button';

			function submitNewGroup() {
				if ( state.busy ) {
					return;
				}
				var name = input.value.trim();
				if ( '' === name ) {
					input.focus();
					return;
				}
				beginBusy();
				pdCreateGroup( name ).then( function ( groupId ) {
					if ( dictMenuState !== state ) {
						return;
					}
					// The group now exists: swap the form for a normal pick row so
					// a failed add can be retried without duplicating the group.
					var group = { id: groupId, name: name };
					var list = el( 'div', 'tbt-dict-menu__list' );
					list.appendChild( groupRow( group ) );
					dictMenuEl.replaceChild( list, wrap );
					setDisabled( true );
					runAdd( group );
				} ).catch( failBusy );
			}

			createBtn.addEventListener( 'click', submitNewGroup );
			input.addEventListener( 'keydown', function ( e ) {
				if ( 'Enter' === e.key ) {
					e.preventDefault();
					submitNewGroup();
				}
			} );

			wrap.appendChild( input );
			wrap.appendChild( createBtn );
			dictMenuEl.appendChild( wrap );
		}

		dictMenuEl.appendChild( msg );
	}

	function dictAddedBadge() {
		var badge = el( 'span', 'tbt-dict-added', t( 'dictAdded', 'Added ✓' ) );
		badge.title = t( 'dictAddedTitle', 'Added to your dictionary' );
		return badge;
	}

	/**
	 * The per-card control: a hover-revealed + (link-tooltip icon-button style)
	 * that opens the group picker, or the session "Added ✓" badge once the
	 * expression is in the dictionary. `getTranslation` is read at click time so
	 * the teacher's unsaved Polish edits carry over. The Example is intentionally
	 * never sent.
	 */
	function dictAddControl( lesson, word, getTranslation ) {
		if ( ! dictAvailable() ) {
			return document.createDocumentFragment(); // Dictionary not active.
		}
		if ( dictAdded[ dictKey( lesson, word ) ] ) {
			return dictAddedBadge();
		}

		var btn = el( 'button', 'tbt-dict-add' );
		btn.type = 'button';
		btn.title = t( 'dictAdd', 'Add to my dictionary' );
		btn.setAttribute( 'aria-label', t( 'dictAdd', 'Add to my dictionary' ) );
		btn.setAttribute( 'aria-haspopup', 'true' );
		btn.setAttribute( 'aria-expanded', 'false' );
		btn.innerHTML = DICT_ADD_ICON;
		// Same guard as the highlight popup: pressing the control must not blur
		// the editor, drop a Quill selection, or steal focus from a card field.
		btn.addEventListener( 'mousedown', function ( e ) {
			e.preventDefault();
		} );
		btn.addEventListener( 'click', function () {
			openDictMenu( btn, function ( group ) {
				return pdAddWord( group.id, word, getTranslation() ).then( function () {
					dictAdded[ dictKey( lesson, word ) ] = true;
					if ( btn.parentNode ) {
						btn.parentNode.replaceChild( dictAddedBadge(), btn );
					}
				} );
			} );
		} );
		return btn;
	}

	/* ---------------------------------------------------------- Class settings */

	/**
	 * One panel, two jobs.
	 *
	 * The teacher reaches this screen either from "+ New class" (creating) or
	 * from a class's settings icon (editing). The fields are identical, so the
	 * two share one DOM and swap heading, support line and buttons on
	 * `state.classIsNew` rather than growing a second screen.
	 *
	 * Autosave is unchanged: the class row already exists, the title still
	 * debounce-saves and students still save on add/remove. The primary button is
	 * a confirmation step — it flushes the pending title save and then either
	 * shows the "Class created" panel or a brief ✓ Saved tag.
	 */
	function renderClassSettings() {
		var cls = state.currentClass;
		var isNew = !! state.classIsNew;

		// Nothing to settle without a class — fall back to the grid rather than
		// rendering a panel bound to nothing.
		if ( ! cls ) {
			state.classIsNew = false;
			state.view = 'root';
			renderTeacherRoot();
			return;
		}

		/* -------------------------------------------------------- Chrome */

		var topbar = buildTopbar( {
			title: cls.title || ( isNew
				? t( 'newClass', 'New class' )
				: t( 'untitledClass', 'Untitled class' ) ),
			onBack: function () {
				leaveScreen();
			},
		} );
		content.appendChild( topbar );
		var topTitle = topbar.querySelector( '.tbt-notes-topbar__title' );

		// Page Mode paints a canvas behind one centred panel; overlay mode keeps
		// the body wrapper it has always used, so it looks exactly as it did.
		var wrap = el( 'div', modeCls(
			'tbt-notes-settings tbt-notes-settings--page',
			'tbt-notes-body tbt-notes-settings'
		) );
		var panel = el( 'div', modeCls(
			'tbt-notes-settings__panel tbt-panel',
			'tbt-notes-settings__panel'
		) );

		panel.appendChild( el( 'h2', modeCls(
			'tbt-notes-settings__heading',
			'tbt-notes-settings__heading tbt-notes-field__label'
		), isNew ? t( 'newClass', 'New class' ) : t( 'classSettingsTitle', 'Class settings' ) ) );
		panel.appendChild( el( 'p', modeCls(
			'tbt-notes-settings__support',
			'tbt-notes-settings__support tbt-notes-hint'
		), isNew
			? t( 'newClassSupport', 'Name the class and add the students who should see its notes. You can change both later.' )
			: t( 'editClassSupport', 'Change the class name or who it is shared with.' ) ) );

		/* --------------------------------------------------------- Fields */

		var titleField = el( 'div', 'tbt-notes-field' );
		var titleLabel = el( 'label', 'tbt-notes-field__label', t( 'classTitle', 'Class name' ) );
		titleLabel.htmlFor = 'tbt-notes-class-title';
		titleField.appendChild( titleLabel );
		var titleInput = el( 'input', modeCls( 'tbt-input', 'tbt-notes-input' ) );
		titleInput.type = 'text';
		titleInput.id = 'tbt-notes-class-title';
		titleInput.value = cls.title || '';
		titleInput.placeholder = t( 'classTitlePh', '' );
		titleInput.setAttribute( 'autocomplete', 'off' );
		titleField.appendChild( titleInput );
		titleField.appendChild( el( 'p', 'tbt-notes-hint', t( 'classTitleHint', '' ) ) );
		panel.appendChild( titleField );

		var studentField = el( 'div', 'tbt-notes-field' );
		studentField.appendChild( el( 'label', 'tbt-notes-field__label', t( 'students', 'Students' ) ) );
		buildStudentPicker( studentField, cls );
		panel.appendChild( studentField );

		/* -------------------------------------------------------- Actions */

		var actions = el( 'div', 'tbt-notes-settings__actions' );

		var primary = el( 'button', modeCls(
			'tbt-button tbt-button--primary',
			'tbt-notes-btn'
		), isNew ? t( 'createClass', 'Create class' ) : t( 'saveChanges', 'Save changes' ) );
		primary.type = 'button';
		actions.appendChild( primary );

		var secondary = el( 'button', modeCls(
			'tbt-button tbt-button--secondary',
			'tbt-notes-btn tbt-notes-btn--ghost'
		), isNew ? t( 'cancel', 'Cancel' ) : t( 'backToClass', 'Back to class' ) );
		secondary.type = 'button';
		secondary.addEventListener( 'click', function () {
			leaveScreen();
		} );
		actions.appendChild( secondary );

		// Edit mode only in practice — creating navigates away instead.
		var saved = el( 'span', modeCls(
			'tbt-notes-settings__saved tbt-tag tbt-tag--success',
			'tbt-notes-settings__saved tbt-notes-hint'
		), '✓ ' + t( 'savedTag', 'Saved' ) );
		saved.hidden = true;
		saved.setAttribute( 'role', 'status' );
		actions.appendChild( saved );

		panel.appendChild( actions );

		// A failed save is reported here, inside the panel: never navigate away
		// from work that did not persist.
		var msg = el( 'div', 'tbt-notes-settings__msg' );
		panel.appendChild( msg );

		wrap.appendChild( panel );

		// Deleting is destructive and rare, so it sits outside the panel and below
		// the actions the teacher actually came for.
		if ( ! isNew ) {
			var danger = el( 'div', 'tbt-notes-settings__danger' );
			var del = el( 'button', modeCls(
				'tbt-button tbt-button--danger',
				'tbt-notes-btn tbt-notes-btn--danger tbt-notes-btn--block'
			), t( 'deleteClass', 'Delete class' ) );
			del.type = 'button';
			if ( ! isPageMode ) {
				del.style.marginTop = '8px';
			}
			del.addEventListener( 'click', function () {
				deleteClassFlow( cls );
			} );
			danger.appendChild( del );
			wrap.appendChild( danger );
		}

		content.appendChild( wrap );

		/* -------------------------------------------------------- Wiring */

		var titleTimer = null;
		var savedTimer = null;

		function setPrimaryEnabled( on ) {
			primary.disabled = ! on;
			primary.setAttribute( 'aria-disabled', on ? 'false' : 'true' );
		}

		// Creating needs a name; editing an existing class never blocks saving.
		setPrimaryEnabled( ! isNew || !! titleInput.value.trim() );

		titleInput.addEventListener( 'input', function () {
			var value = titleInput.value;
			// Keep the header in step with what is being typed so it never reads
			// "Untitled class" over a name the teacher has already entered.
			if ( topTitle ) {
				topTitle.textContent = value.trim() || ( isNew
					? t( 'newClass', 'New class' )
					: t( 'untitledClass', 'Untitled class' ) );
			}
			if ( isNew ) {
				setPrimaryEnabled( !! value.trim() );
			}
			clearTimeout( titleTimer );
			titleTimer = setTimeout( function () {
				saveClassField( cls, { title: value } );
			}, 500 );
		} );

		/**
		 * Save the typed name now rather than waiting out the debounce, so the
		 * confirmation step always acts on what is on screen.
		 *
		 * @return {Promise}
		 */
		function flushTitle() {
			clearTimeout( titleTimer );
			return saveClassField( cls, { title: titleInput.value.trim() } );
		}

		primary.addEventListener( 'click', function () {
			if ( primary.disabled ) {
				return;
			}
			var label = primary.textContent;
			setPrimaryEnabled( false );
			primary.textContent = t( 'saving', 'Saving…' );
			clear( msg );
			flushTitle().then( function () {
				if ( isNew ) {
					state.classIsNew = false;
					state.view = 'classCreated';
					render();
					return;
				}
				primary.textContent = label;
				setPrimaryEnabled( true );
				saved.hidden = false;
				clearTimeout( savedTimer );
				savedTimer = setTimeout( function () {
					saved.hidden = true;
				}, 2200 );
			} ).catch( function ( err ) {
				primary.textContent = label;
				setPrimaryEnabled( true );
				clear( msg );
				msg.appendChild( errorBlock( err.message ) );
			} );
		} );

		/**
		 * Cancel / "Back to class" / the topbar arrow all leave the same way, so
		 * the new-class flag is cleared in exactly one place.
		 */
		function leaveScreen() {
			state.classIsNew = false;
			if ( ! isNew ) {
				state.view = 'class';
				render();
				return;
			}
			// Creation happens up front, so backing out of an untouched new class
			// would otherwise leave an empty row in the grid.
			if ( ! titleInput.value.trim() && ! classStudentCount( cls ) && ! classNoteCount( cls ) ) {
				clearTimeout( titleTimer );
				discardEmptyClass( cls );
				return;
			}
			showClassesRoot();
		}
	}

	/**
	 * The panel shown straight after "Create class": what was made, who can see
	 * it, and the two things the teacher is likely to do next.
	 */
	function renderClassCreated() {
		var cls = state.currentClass;
		if ( ! cls ) {
			state.view = 'root';
			renderTeacherRoot();
			return;
		}
		var name = cls.title || t( 'untitledClass', 'Untitled class' );

		content.appendChild( buildTopbar( {
			title: name,
			onBack: showClassesRoot,
		} ) );

		var wrap = el( 'div', modeCls(
			'tbt-notes-settings tbt-notes-settings--page',
			'tbt-notes-body tbt-notes-settings'
		) );
		var panel = el( 'div', modeCls(
			'tbt-notes-settings__panel tbt-panel',
			'tbt-notes-settings__panel'
		) );

		panel.appendChild( el( 'h2', modeCls(
			'tbt-notes-settings__heading',
			'tbt-notes-settings__heading tbt-notes-field__label'
		), t( 'classCreated', 'Class created' ) ) );

		var notice = el( 'div', modeCls( 'tbt-notice', 'tbt-notes-inlinemsg' ) );
		notice.appendChild( el( 'strong', null, name ) );
		notice.appendChild( document.createTextNode(
			' — ' + t( 'classCreatedBody', 'Notes you write in this class will be visible to its students.' )
		) );
		panel.appendChild( notice );

		var students = classStudentCount( cls );
		panel.appendChild( el( 'p', 'tbt-notes-settings__summary', name + ' · ' + ( students === 1
			? t( 'oneStudent', '1 student' )
			: ( students + ' ' + t( 'nStudents', 'students' ) ) ) ) );

		var actions = el( 'div', 'tbt-notes-settings__actions' );

		var open = el( 'button', modeCls(
			'tbt-button tbt-button--primary',
			'tbt-notes-btn'
		), t( 'openClass', 'Open class' ) );
		open.type = 'button';
		open.addEventListener( 'click', function () {
			// Same path as the class card, so the lessons load exactly once and in
			// exactly one place.
			openClass( cls );
		} );
		actions.appendChild( open );

		var back = el( 'button', modeCls(
			'tbt-button tbt-button--secondary',
			'tbt-notes-btn tbt-notes-btn--ghost'
		), t( 'backToClasses', 'Back to classes' ) );
		back.type = 'button';
		back.addEventListener( 'click', showClassesRoot );
		actions.appendChild( back );

		panel.appendChild( actions );
		wrap.appendChild( panel );
		content.appendChild( wrap );
	}

	function classStudentCount( cls ) {
		if ( cls.students ) {
			return cls.students.length;
		}
		return cls.student_count != null ? cls.student_count : 0;
	}

	function classNoteCount( cls ) {
		return cls.note_count != null ? cls.note_count : 0;
	}

	/**
	 * Back to the class grid, forgetting whatever class was open.
	 */
	function showClassesRoot() {
		state.classIsNew = false;
		state.currentClass = null;
		state.lessons = [];
		state.currentLesson = null;
		state.view = 'root';
		render();
	}

	/**
	 * Drop a class the teacher created and immediately abandoned, then return to
	 * the grid. Only ever called once the caller has established that the class
	 * has no name, no students and no notes.
	 *
	 * Navigation does not wait on the request and does not depend on it: an
	 * orphan empty row is a cosmetic problem, and refusing to leave the screen
	 * over a failed cleanup would be a worse one.
	 */
	function discardEmptyClass( cls ) {
		state.classes = state.classes.filter( function ( c ) {
			return c.id !== cls.id;
		} );
		api( 'DELETE', 'classes/' + cls.id ).catch( function () {} );
		showClassesRoot();
	}

	/**
	 * Multi-student picker: current students as removable chips + a username/
	 * name/email search to add more.
	 */
	function buildStudentPicker( container, cls ) {
		cls.students = cls.students || [];
		var chips = el( 'div', 'tbt-notes-chips' );
		var input = el( 'input', modeCls( 'tbt-input', 'tbt-notes-input' ) );
		input.type = 'text';
		input.placeholder = t( 'searchStudents', 'Search by username, name or email…' );
		input.setAttribute( 'autocomplete', 'off' );
		var results = el( 'ul', 'tbt-notes-userresults' );
		results.hidden = true;
		var hint = el( 'p', 'tbt-notes-hint', t( 'studentsHint', 'Students see the notes for this class in their own Notes page.' ) );
		var msg = el( 'div' );

		function syncClass() {
			// Keep the cached class object's roster in step for list meta.
			for ( var i = 0; i < state.classes.length; i++ ) {
				if ( state.classes[ i ].id === cls.id ) {
					state.classes[ i ].students = cls.students;
					state.classes[ i ].student_count = cls.students.length;
				}
			}
		}

		function renderChips() {
			clear( chips );
			if ( ! cls.students.length ) {
				chips.appendChild( el( 'p', modeCls(
					'tbt-notes-roster-empty',
					'tbt-notes-roster-empty tbt-notes-hint'
				), t( 'noStudentsYet', 'No students yet. Search below to add one.' ) ) );
				return;
			}
			cls.students.forEach( function ( s ) {
				var chip = el( 'div', 'tbt-notes-chip' );
				chip.appendChild( el( 'span', 'tbt-notes-chip__name', s.name || s.username ) );
				var rm = el( 'button', 'tbt-notes-chip__remove' );
				rm.type = 'button';
				rm.textContent = '✕';
				rm.setAttribute( 'aria-label', t( 'unassign', 'Remove student' ) );
				rm.addEventListener( 'click', function () {
					removeStudent( s.id );
				} );
				chip.appendChild( rm );
				chips.appendChild( chip );
			} );
		}

		function addStudent( id ) {
			clear( msg );
			api( 'POST', 'classes/' + cls.id + '/students', { user_id: id } ).then( function ( data ) {
				cls.students = data.students || [];
				syncClass();
				input.value = '';
				results.hidden = true;
				clear( results );
				renderChips();
			} ).catch( function ( err ) {
				msg.appendChild( errorBlock( err.message ) );
			} );
		}

		function removeStudent( id ) {
			clear( msg );
			api( 'DELETE', 'classes/' + cls.id + '/students/' + id ).then( function ( data ) {
				cls.students = data.students || [];
				syncClass();
				renderChips();
			} ).catch( function ( err ) {
				msg.appendChild( errorBlock( err.message ) );
			} );
		}

		function inThisClass( id ) {
			for ( var i = 0; i < cls.students.length; i++ ) {
				if ( cls.students[ i ].id === id ) {
					return true;
				}
			}
			return false;
		}

		function renderResults( students ) {
			clear( results );
			if ( ! students.length ) {
				var none = el( 'li' );
				none.appendChild( el( 'div', 'tbt-notes-userresult', t( 'noResults', 'No matches' ) ) );
				results.appendChild( none );
				results.hidden = false;
				return;
			}
			students.forEach( function ( s ) {
				var li = el( 'li' );
				var b = el( 'button', 'tbt-notes-userresult' );
				b.type = 'button';
				b.appendChild( el( 'span', 'tbt-notes-userresult__user', s.name || s.username ) );
				var sub = '@' + s.username + ( s.email ? ' · ' + s.email : '' );
				if ( inThisClass( s.id ) ) {
					b.disabled = true;
					sub += ' · ' + t( 'added', 'added' );
				} else {
					// A student can be in several classes: say where else she is,
					// and let her be added here too.
					var titles = ( s.assigned_classes || [] ).filter( function ( c ) {
						return c.id !== cls.id;
					} ).map( function ( c ) {
						return c.title || t( 'untitledClass', 'Untitled class' );
					} );
					if ( titles.length ) {
						sub += ' · ' + t( 'alsoIn', 'also in: ' ) + titles.join( ', ' );
					}
				}
				b.appendChild( document.createElement( 'br' ) );
				b.appendChild( el( 'span', 'tbt-notes-userresult__sub', sub ) );
				if ( ! b.disabled ) {
					b.addEventListener( 'click', function () {
						addStudent( s.id );
					} );
				}
				li.appendChild( b );
				results.appendChild( li );
			} );
			results.hidden = false;
		}

		var timer = null;
		input.addEventListener( 'input', function () {
			clearTimeout( timer );
			var term = input.value.trim();
			if ( ! term ) {
				results.hidden = true;
				clear( results );
				return;
			}
			timer = setTimeout( function () {
				api( 'GET', 'students?search=' + encodeURIComponent( term ) + '&number=20' ).then( function ( data ) {
					renderResults( data.students || [] );
				} ).catch( function ( err ) {
					clear( results );
					var li = el( 'li' );
					li.appendChild( errorBlock( err.message ) );
					results.appendChild( li );
					results.hidden = false;
				} );
			}, 250 );
		} );

		container.appendChild( chips );
		container.appendChild( input );
		container.appendChild( results );
		container.appendChild( hint );
		container.appendChild( msg );
		renderChips();
	}

	function saveClassField( cls, fields ) {
		return api( 'PATCH', 'classes/' + cls.id, fields ).then( function ( data ) {
			if ( data && data.class ) {
				for ( var i = 0; i < state.classes.length; i++ ) {
					if ( state.classes[ i ].id === data.class.id ) {
						// Preserve the roster we track locally.
						data.class.students = cls.students || state.classes[ i ].students;
						state.classes[ i ] = data.class;
					}
				}
				cls.title = data.class.title;
			}
			return data;
		} );
	}

	/* ----------------------------------------------------------------- Flows */

	function createClassFlow() {
		api( 'POST', 'classes', { title: '' } ).then( function ( data ) {
			data.class.students = data.class.students || [];
			state.classes.unshift( data.class );
			state.currentClass = data.class;
			state.lessons = [];
			state.currentLesson = null;
			// The row exists from here on (autosave is unchanged); the panel's
			// "Create class" button is a confirmation step, not the thing that
			// persists the class.
			state.classIsNew = true;
			state.view = 'classSettings';
			render();
		} ).catch( function ( err ) {
			window.alert( err.message );
		} );
	}

	function deleteClassFlow( cls ) {
		if ( ! window.confirm( t( 'confirmClass', 'Delete this class and all its lessons?' ) ) ) {
			return;
		}
		api( 'DELETE', 'classes/' + cls.id ).then( function () {
			state.classes = state.classes.filter( function ( c ) {
				return c.id !== cls.id;
			} );
			state.currentClass = null;
			state.lessons = [];
			state.currentLesson = null;
			state.classIsNew = false;
			state.view = 'root';
			render();
		} ).catch( function ( err ) {
			window.alert( err.message );
		} );
	}

	/**
	 * Keep the cached class's note count in step with the loaded lessons so the
	 * class-card grid shows an accurate "N notes" when the teacher navigates back.
	 */
	function syncCurrentClassNoteCount() {
		if ( ! state.currentClass ) {
			return;
		}
		var count = state.lessons.length;
		state.currentClass.note_count = count;
		for ( var i = 0; i < state.classes.length; i++ ) {
			if ( state.classes[ i ].id === state.currentClass.id ) {
				state.classes[ i ].note_count = count;
			}
		}
	}

	function createLessonFlow() {
		openTemplateDialog( createLessonFromTemplate );
	}

	/**
	 * Create a note from the chosen template. The server computes the
	 * auto-numbered header ("{n} - {date}") when an empty header is sent; both
	 * header and body become normal editable content immediately.
	 *
	 * @param {Object} tpl A member of noteTemplates.
	 */
	function createLessonFromTemplate( tpl ) {
		api( 'POST', 'classes/' + state.currentClass.id + '/lessons', {
			header: '',
			body: tpl.html,
		} ).then( function ( data ) {
			state.lessons.unshift( data.lesson );
			state.currentLesson = data.lesson;
			syncCurrentClassNoteCount();
			render();
		} ).catch( function ( err ) {
			window.alert( err.message );
		} );
	}

	function deleteLessonFlow( lesson ) {
		if ( ! window.confirm( t( 'confirmLesson', 'Delete this lesson?' ) ) ) {
			return;
		}
		api( 'DELETE', 'lessons/' + lesson.id ).then( function () {
			state.lessons = state.lessons.filter( function ( l ) {
				return l.id !== lesson.id;
			} );
			if ( state.currentLesson && state.currentLesson.id === lesson.id ) {
				state.currentLesson = state.lessons.length ? state.lessons[ 0 ] : null;
			}
			syncCurrentClassNoteCount();
			render();
		} ).catch( function ( err ) {
			window.alert( err.message );
		} );
	}

	/* --------------------------------------------------------------- Editor */

	function renderEditorInto( container, lesson, headerInput ) {
		var wrap = el( 'div', 'tbt-notes-editorwrap' );

		// Quill toolbar + (summary panel | editor). The summary panel sits below
		// the toolbar and overlays the editor when a highlight filter is active;
		// the editor stays mounted so Quill is never re-initialised.
		var quillWrap = el( 'div', 'tbt-notes-editor-quillwrap' );
		var summaryPanel = el( 'div', 'tbt-notes-filter-summary' );
		summaryPanel.hidden = true;
		var editorEl = el( 'div' );

		var toolbar = buildToolbar();

		quillWrap.appendChild( toolbar );
		quillWrap.appendChild( summaryPanel );
		quillWrap.appendChild( editorEl );
		wrap.appendChild( quillWrap );

		// Footer: save indicator + delete.
		var footer = el( 'div', 'tbt-notes-editor-footer' );
		var indicator = el( 'span', 'tbt-notes-saveind is-saved', t( 'saved', 'All changes saved' ) );
		footer.appendChild( indicator );
		var del = el( 'button', 'tbt-notes-btn tbt-notes-btn--danger', t( 'deleteLesson', 'Delete lesson' ) );
		del.type = 'button';
		del.addEventListener( 'click', function () {
			deleteLessonFlow( lesson );
		} );
		footer.appendChild( del );
		wrap.appendChild( footer );

		container.appendChild( wrap );

		initEditor( editorEl, toolbar, headerInput, lesson, indicator );

		// Insert the filter chips AFTER Quill is built, as the toolbar's first
		// group. Quill's Toolbar module and the Snow theme only process controls
		// that exist at construction time (buildPickers() would also turn any
		// <select> into a broken picker), so adding the row now keeps it entirely
		// our own.
		var filterGroup = el( 'span', 'ql-formats tbt-filter-group' );
		var filterChips = buildHighlightFilterButtons( function () {
			applyTeacherFilter( lesson, editorEl, summaryPanel );
		}, { compact: true } );
		filterGroup.appendChild( filterChips );
		toolbar.insertBefore( filterGroup, toolbar.firstChild );

		// Honour any pre-selected filter (normally reset to 'full' per lesson).
		applyTeacherFilter( lesson, editorEl, summaryPanel );

		setActiveEditor( lesson, editorEl, summaryPanel, filterChips.tbtSync );
	}

	/**
	 * Teacher view: toggle between the live editor and the extracted-highlights
	 * summary without tearing Quill down. 'full' shows the editor; any other
	 * filter shows a summary rebuilt from the latest lesson.body.
	 */
	function applyTeacherFilter( lesson, editorEl, summaryPanel ) {
		var filter = state.highlightFilter || 'full';
		if ( filter === 'full' ) {
			summaryPanel.hidden = true;
			clear( summaryPanel );
			editorEl.style.display = '';
			return;
		}
		clear( summaryPanel );
		renderHighlightSummaryInto( summaryPanel, lesson, filter, true );
		summaryPanel.hidden = false;
		editorEl.style.display = 'none';
	}

	function buildToolbar() {
		var bar = el( 'div', 'tbt-notes-quill-toolbar' );

		function group() {
			return el( 'span', 'ql-formats' );
		}
		function qbtn( cls, value, label ) {
			var b = el( 'button' );
			b.type = 'button';
			b.className = cls;
			if ( value != null ) {
				b.value = value;
			}
			if ( label ) {
				b.setAttribute( 'aria-label', label );
				b.title = label;
			}
			return b;
		}

		// 1. Inline text tools.
		var g1 = group();
		g1.appendChild( qbtn( 'ql-bold', null, t( 'bold', 'Bold' ) ) );
		g1.appendChild( qbtn( 'ql-italic', null, t( 'italic', 'Italic' ) ) );
		g1.appendChild( qbtn( 'ql-underline', null, t( 'underline', 'Underline' ) ) );
		g1.appendChild( qbtn( 'ql-strike', null, t( 'strike', 'Strikethrough' ) ) );
		bar.appendChild( g1 );

		// 2. Link + photo upload. A custom (non-ql) image button so we never get
		//    Quill's default "paste an image URL" prompt: uploads go through our
		//    own file picker + REST route instead (wired up in initEditor).
		var g2 = group();
		g2.appendChild( qbtn( 'ql-link', null, t( 'link', 'Link' ) ) );
		var imgBtn = el( 'button', 'tbt-image-trigger' );
		imgBtn.type = 'button';
		imgBtn.setAttribute( 'aria-label', t( 'addPhoto', 'Add photo' ) );
		imgBtn.title = t( 'addPhoto', 'Add photo' );
		imgBtn.textContent = '🖼';
		g2.appendChild( imgBtn );
		bar.appendChild( g2 );

		// 3. Lists + indentation.
		var g3 = group();
		g3.appendChild( qbtn( 'ql-list', 'ordered', t( 'orderedList', 'Numbered list' ) ) );
		g3.appendChild( qbtn( 'ql-list', 'bullet', t( 'bulletList', 'Bulleted list' ) ) );
		g3.appendChild( qbtn( 'ql-indent', '-1', t( 'outdent', 'Decrease indent' ) ) );
		g3.appendChild( qbtn( 'ql-indent', '+1', t( 'indent', 'Increase indent' ) ) );
		bar.appendChild( g3 );

		// 4. Structure: headings + blockquote.
		var g4 = group();
		g4.appendChild( qbtn( 'ql-header', '2', t( 'heading2', 'H2' ) ) );
		g4.appendChild( qbtn( 'ql-header', '3', t( 'heading3', 'H3' ) ) );
		g4.appendChild( qbtn( 'ql-blockquote', null, t( 'blockquote', 'Quote' ) ) );
		bar.appendChild( g4 );

		// 5. AI Quick Note launcher. Plain (non-ql) button so the Snow theme
		//    leaves it alone; wired up after Quill is built (see initEditor).
		if ( cfg.aiEnabled ) {
			var g5 = group();
			var ai = el( 'button', 'tbt-ai-trigger' );
			ai.type = 'button';
			ai.setAttribute( 'aria-label', t( 'aiAsk', 'Ask AI' ) );
			ai.title = t( 'aiAsk', 'Ask AI' ) + ' — /ai';
			ai.appendChild( el( 'span', 'tbt-ai-trigger__icon', '✨' ) );
			ai.appendChild( el( 'span', 'tbt-ai-trigger__label', t( 'aiAsk', 'Ask AI' ) ) );
			g5.appendChild( ai );
			bar.appendChild( g5 );
		}

		return bar;
	}

	var highlightRegistered = false;

	function registerHighlightFormat() {
		if ( highlightRegistered || typeof window.Quill === 'undefined' ) {
			return;
		}
		var Parchment = window.Quill.import( 'parchment' );
		var HighlightClass = new Parchment.ClassAttributor( 'highlight', 'tbt-hl', {
			scope: Parchment.Scope.INLINE,
			whitelist: ( cfg.highlightColors || [] ).map( function ( c ) {
				return c.key;
			} ),
		} );
		window.Quill.register( HighlightClass, true );
		// Hidden answers: class "tbt-answer-<value>" (prefix + '-' + value).
		// "hidden" is the AI Grammar "Answers:" line (revealed as a whole line);
		// "gap" is one AI Exercise gap (revealed on its own). See wireAnswerReveal.
		var AnswerClass = new Parchment.ClassAttributor( 'answer', 'tbt-answer', {
			scope: Parchment.Scope.INLINE,
			whitelist: [ 'hidden', 'gap' ],
		} );
		window.Quill.register( AnswerClass, true );
		highlightRegistered = true;
	}

	/**
	 * Click (or Enter/Space in the read view) on a hidden answer shows it;
	 * another click hides it again. Every hidden piece in the same line toggles
	 * together, so an answer Quill split over formatting reveals as one. An
	 * Exercise gap (.tbt-answer-gap) toggles only itself.
	 *
	 * The shown state is a runtime class only ("is-shown"): the sanitiser's
	 * class allowlist drops it on save, and Quill ignores it (not a format), so
	 * every reload starts hidden again.
	 *
	 * @param {HTMLElement} root     Editor root (.ql-editor) or read view.
	 * @param {boolean}     editable True inside Quill: skip while selecting text,
	 *                               and add no attributes to the content.
	 */
	function wireAnswerReveal( root, editable ) {
		var BLOCKS = 'p, li, blockquote, h1, h2, h3, h4, h5, h6';
		var TARGETS = '.tbt-answer-hidden, .tbt-answer-gap';

		function toggle( target ) {
			var parts;
			if ( target.classList.contains( 'tbt-answer-gap' ) ) {
				parts = [ target ];
			} else {
				var line = target.closest( BLOCKS ) || root;
				parts = line.querySelectorAll( '.tbt-answer-hidden' );
			}
			var show = ! target.classList.contains( 'is-shown' );
			Array.prototype.forEach.call( parts, function ( p ) {
				p.classList.toggle( 'is-shown', show );
				if ( ! editable ) {
					p.setAttribute( 'aria-pressed', show ? 'true' : 'false' );
				}
			} );
		}

		if ( ! editable ) {
			Array.prototype.forEach.call( root.querySelectorAll( TARGETS ), function ( p ) {
				p.setAttribute( 'role', 'button' );
				p.setAttribute( 'tabindex', '0' );
				p.setAttribute( 'aria-pressed', 'false' );
				p.title = t( 'revealAnswer', 'Click to show or hide the answer' );
			} );
		}

		// Listeners once per root (the AI preview re-renders into the same one).
		if ( root.tbtAnswerRevealWired ) {
			return;
		}
		root.tbtAnswerRevealWired = true;

		if ( ! editable ) {
			root.addEventListener( 'keydown', function ( e ) {
				var target = e.target && e.target.closest ? e.target.closest( TARGETS ) : null;
				if ( target && ( 'Enter' === e.key || ' ' === e.key ) ) {
					e.preventDefault();
					toggle( target );
				}
			} );
		}

		root.addEventListener( 'click', function ( e ) {
			var target = e.target && e.target.closest ? e.target.closest( TARGETS ) : null;
			if ( ! target || ! root.contains( target ) ) {
				return;
			}
			if ( editable ) {
				var sel = window.getSelection && window.getSelection();
				if ( sel && ! sel.isCollapsed ) {
					return; // Selecting text, not revealing.
				}
			}
			toggle( target );
		} );
	}

	/**
	 * Apply (or toggle off) a highlight colour over a range. Shared by the
	 * margin pie, the selection pop-up path and the Alt+number shortcuts.
	 * `color` '' clears the highlight.
	 */
	function applyHighlightFormat( quill, color, range ) {
		if ( ! range ) {
			return;
		}
		if ( range.length > 0 ) {
			var value = color ? color : false;
			if ( color ) {
				var fmt = quill.getFormat( range.index, range.length );
				if ( fmt.highlight === color ) {
					value = false; // Re-applying the same colour toggles it off.
				}
			}
			quill.formatText( range.index, range.length, 'highlight', value, 'user' );
			quill.setSelection( range.index, range.length, 'silent' );
		} else {
			quill.format( 'highlight', color ? color : false, 'user' );
		}
	}

	// Inline SVGs for the link-tooltip actions (no icon font / CDN). These are
	// static, trusted strings, so innerHTML is safe here.
	var TOOLTIP_ICONS = {
		copy:
			'<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
			'<rect x="9" y="9" width="12" height="12" rx="2"/>' +
			'<path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
		check:
			'<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
			'<path d="M20 6 9 17l-5-5"/></svg>',
		open:
			'<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
			'<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>' +
			'<path d="M15 3h6v6"/><path d="M10 14 21 3"/></svg>',
	};

	/**
	 * Extend Quill's built-in Snow link tooltip (Edit + Remove) with Copy and Open,
	 * Notion-style. The native Edit/Remove elements and handlers are left untouched;
	 * we only add two icon buttons and read the currently targeted link's href from
	 * the tooltip's preview anchor (which Quill points at the clicked link).
	 */
	function enhanceLinkTooltip( quill ) {
		var tooltip = quill.theme && quill.theme.tooltip ? quill.theme.tooltip.root : null;
		if ( ! tooltip && quill.container ) {
			tooltip = quill.container.querySelector( '.ql-tooltip' );
		}
		if ( ! tooltip || tooltip.querySelector( '.ql-tbt-copy' ) ) {
			return;
		}
		var preview = tooltip.querySelector( 'a.ql-preview' );
		var action = tooltip.querySelector( 'a.ql-action' );
		if ( ! preview || ! action ) {
			return;
		}

		function currentHref() {
			return preview.getAttribute( 'href' ) || preview.textContent || '';
		}

		var copyBtn = el( 'a', 'ql-tbt-copy' );
		copyBtn.setAttribute( 'role', 'button' );
		copyBtn.setAttribute( 'aria-label', t( 'copyLink', 'Copy link' ) );
		copyBtn.title = t( 'copyLink', 'Copy link' );
		copyBtn.innerHTML = TOOLTIP_ICONS.copy;
		var copyRevert = null;
		copyBtn.addEventListener( 'click', function ( e ) {
			e.preventDefault();
			var href = currentHref();
			if ( ! href || ! navigator.clipboard || ! navigator.clipboard.writeText ) {
				return;
			}
			navigator.clipboard.writeText( href ).then( function () {
				// Brief, non-intrusive confirmation: swap to a check for ~1s.
				copyBtn.innerHTML = TOOLTIP_ICONS.check;
				copyBtn.classList.add( 'is-copied' );
				window.clearTimeout( copyRevert );
				copyRevert = window.setTimeout( function () {
					copyBtn.innerHTML = TOOLTIP_ICONS.copy;
					copyBtn.classList.remove( 'is-copied' );
				}, 1000 );
			} ).catch( function () {
				// Clipboard blocked/denied: fail quietly, leave the tooltip intact.
			} );
		} );

		var openBtn = el( 'a', 'ql-tbt-open' );
		openBtn.setAttribute( 'role', 'button' );
		openBtn.setAttribute( 'aria-label', t( 'openLink', 'Open link' ) );
		openBtn.title = t( 'openLink', 'Open link' );
		openBtn.innerHTML = TOOLTIP_ICONS.open;
		openBtn.addEventListener( 'click', function ( e ) {
			e.preventDefault();
			var href = currentHref();
			if ( href ) {
				// Mirror the plugin's link policy (target="_blank" rel="noopener…").
				window.open( href, '_blank', 'noopener,noreferrer' );
			}
		} );

		// Order left-to-right: Copy, Open, Edit, Remove — insert ours before Edit.
		tooltip.insertBefore( copyBtn, action );
		tooltip.insertBefore( openBtn, action );
	}

	/**
	 * A floating highlight popup: on a non-empty selection inside the editor, show
	 * the five colour swatches + a remove control just above the selection. Each
	 * control routes through the same applyHighlightFormat() the keyboard shortcuts
	 * use, so the markup is identical. Teacher editor only (wired to the editable
	 * Quill instance).
	 */
	function setupSelectionHighlightPopup( quill, quillWrap ) {
		if ( ! quillWrap ) {
			return;
		}

		var popup = el( 'div', 'tbt-hl-popup' );
		popup.hidden = true;
		// A mousedown inside the popup must not blur the editor or drop the
		// selection before the format is applied (Quill selection-preservation).
		popup.addEventListener( 'mousedown', function ( e ) {
			e.preventDefault();
		} );

		var savedRange = null;

		function applyFromPopup( color ) {
			var range = savedRange || quill.getSelection();
			if ( ! range || range.length === 0 ) {
				return;
			}
			applyHighlightFormat( quill, color, range );
			// applyHighlightFormat re-selects the range ('silent'), which fires a
			// selection-change that keeps the popup in place for another colour.
			savedRange = quill.getSelection() || range;
		}

		( cfg.highlightColors || [] ).forEach( function ( c, i ) {
			var sw = el( 'button', 'tbt-hl-popup__swatch' );
			sw.type = 'button';
			sw.setAttribute( 'data-color', c.key );
			var hint = c.label + ' — Alt+' + ( i + 1 );
			sw.setAttribute( 'aria-label', hint );
			sw.title = hint;
			sw.addEventListener( 'click', function () {
				applyFromPopup( c.key );
			} );
			popup.appendChild( sw );
		} );

		var removeBtn = el( 'button', 'tbt-hl-popup__remove' );
		removeBtn.type = 'button';
		removeBtn.textContent = '✕';
		removeBtn.setAttribute( 'data-color', '' );
		removeBtn.setAttribute( 'aria-label', t( 'removeHighlight', 'No highlight' ) + ' — Alt+0' );
		removeBtn.title = t( 'removeHighlight', 'No highlight' ) + ' — Alt+0';
		removeBtn.addEventListener( 'click', function () {
			applyFromPopup( '' );
		} );
		popup.appendChild( removeBtn );

		quillWrap.appendChild( popup );

		function hide() {
			if ( ! popup.hidden ) {
				popup.hidden = true;
			}
		}

		function position( range ) {
			if ( ! range || range.length === 0 || ! quill.hasFocus() ) {
				hide();
				return;
			}
			var bounds = quill.getBounds( range.index, range.length );
			if ( ! bounds ) {
				hide();
				return;
			}
			// Bounds are relative to quill.container; hide when the selection has
			// scrolled out of the editor's visible area.
			var containerRect = quill.container.getBoundingClientRect();
			if ( bounds.bottom < 0 || bounds.top > containerRect.height ) {
				hide();
				return;
			}
			popup.hidden = false; // Must be visible to measure its size.
			var pw = popup.offsetWidth;
			var ph = popup.offsetHeight;
			var wrapRect = quillWrap.getBoundingClientRect();
			var selTopVp = containerRect.top + bounds.top;
			var selBottomVp = containerRect.top + bounds.bottom;
			var centerXVp = containerRect.left + bounds.left + bounds.width / 2;
			var leftAbs = ( centerXVp - wrapRect.left ) - pw / 2;
			var topAbs = ( selTopVp - wrapRect.top ) - ph - 8;
			// If it would overflow above the editor, flip below the selection.
			if ( selTopVp - ph - 8 < containerRect.top ) {
				topAbs = ( selBottomVp - wrapRect.top ) + 8;
			}
			// Keep it inside the wrapper horizontally (itself within the viewport).
			var maxLeft = wrapRect.width - pw - 4;
			if ( leftAbs > maxLeft ) {
				leftAbs = maxLeft;
			}
			if ( leftAbs < 4 ) {
				leftAbs = 4;
			}
			popup.style.left = leftAbs + 'px';
			popup.style.top = topAbs + 'px';
		}

		// Show on a non-empty focused selection; hide on collapse, blur or typing
		// (typing replaces the selection, which fires a collapsed selection-change).
		quill.on( 'selection-change', function ( range ) {
			if ( range && range.length > 0 && quill.hasFocus() ) {
				savedRange = range;
				position( range );
			} else {
				savedRange = null;
				hide();
			}
		} );

		// Keep it glued to the selection as the editor or page scrolls / resizes.
		// position() re-shows or hides depending on whether the selection is still
		// in view, so a scroll-out then scroll-back behaves sensibly.
		function reflow() {
			if ( savedRange ) {
				position( savedRange );
			}
		}
		window.addEventListener( 'scroll', reflow, true );
		window.addEventListener( 'resize', reflow );
	}

	/**
	 * Armed highlight colours, shown and picked from a pie in the margin.
	 *
	 * With text selected, a slice highlights the selection, as a swatch always
	 * did. With nothing selected it *arms* that colour instead, and everything
	 * typed from then on comes out highlighted until the colour is changed or
	 * cleared. The pie sits in the editor's left gutter, tracks the caret's line,
	 * and always shows all five colours: faded while unarmed, the armed slice
	 * vivid and pulled slightly outward, a white centre while nothing is armed.
	 *
	 * Arming is nothing more than Quill's own cursor format — quill.format() on a
	 * collapsed selection changes no document content, only what the next
	 * insertion inherits — so the markup produced is identical to the
	 * select-then-click path. No span-wrapping, no beforeinput interception.
	 *
	 * The armed colour lives in this closure, one per Quill instance, so two
	 * editors on a page never share it, and it is never persisted: every page load
	 * starts disarmed.
	 *
	 * @param {Object}   quill       The editable Quill instance.
	 * @param {Function} getLastRange Returns the last selection seen, or null.
	 * @return {{toggle: Function, handleEscape: Function}} Arming controls.
	 */
	function setupArmedHighlight( quill, getLastRange ) {
		var container = quill.container;
		var armedColour = null;
		// quill.format() can itself emit selection-change; without this guard the
		// re-apply below recurses.
		var reentrant = false;
		var frame = 0;
		var PIE_SIZE = 40;
		var SVG_NS = 'http://www.w3.org/2000/svg';

		var pie = el( 'div', 'tbt-hl-pie' );
		pie.setAttribute( 'role', 'group' );
		pie.setAttribute( 'aria-label', t( 'highlightColour', 'Highlight colour' ) );
		var slices = [];

		container.appendChild( pie );

		/* ------------------------------------------------------------- Arming */

		function colourFor( key ) {
			var found = null;
			( cfg.highlightColors || [] ).forEach( function ( c ) {
				if ( c.key === key ) {
					found = c;
				}
			} );
			return found;
		}

		/**
		 * Mark the armed slice pressed (CSS turns it vivid and pulls it out) and
		 * move the roving tab stop to it, or to the first slice when unarmed.
		 */
		function refreshPie() {
			var stop = 0;
			slices.forEach( function ( slice, i ) {
				var on = slice.getAttribute( 'data-color' ) === armedColour;
				slice.setAttribute( 'aria-pressed', on ? 'true' : 'false' );
				if ( on ) {
					stop = i;
				}
			} );
			slices.forEach( function ( slice, i ) {
				slice.setAttribute( 'tabindex', i === stop ? '0' : '-1' );
			} );
			if ( armedColour ) {
				pie.setAttribute( 'data-armed', armedColour );
			} else {
				pie.removeAttribute( 'data-armed' );
			}
		}

		/**
		 * Arm `value` (a colour key), or disarm with null. Focuses the editor and
		 * restores the caret first: the slice that armed the colour may have taken
		 * focus away from it.
		 */
		function setArmed( value ) {
			armedColour = value || null;
			quill.focus();
			var range = quill.getSelection();
			if ( ! range ) {
				var previous = getLastRange();
				if ( previous ) {
					quill.setSelection( previous.index, 0, 'silent' );
					range = quill.getSelection();
				}
			}
			if ( range ) {
				reentrant = true;
				quill.format( 'highlight', armedColour ? armedColour : false, 'user' );
				reentrant = false;
			}
			refreshPie();
			reposition();
		}

		/**
		 * A pie slice (or Alt+digit) with nothing selected. Colour '' (Alt+0)
		 * always disarms, the armed colour's own slice toggles off, anything else
		 * arms.
		 */
		function toggle( color ) {
			setArmed( ( ! color || color === armedColour ) ? null : color );
		}

		/**
		 * Escape disarms. Returns whether it was used, so the caller can leave
		 * Escape alone when nothing is armed.
		 */
		function handleEscape() {
			if ( armedColour ) {
				setArmed( null );
				return true;
			}
			return false;
		}

		/* ---------------------------------------------------------- The pie */

		/**
		 * Track the caret's line. quill.getBounds() is measured against
		 * .ql-container's visible box; the pie is an absolutely positioned child of
		 * that same container, which scrolls in Overlay Mode, so the container's
		 * scrollTop turns the visible offset into a content-relative one. In Page
		 * Mode the container does not scroll and scrollTop is 0.
		 */
		function reposition( range ) {
			if ( ! document.contains( container ) ) {
				return;
			}
			var r = range || quill.getSelection() || getLastRange();
			if ( ! r ) {
				return;
			}
			var bounds = null;
			try {
				bounds = quill.getBounds( r.index, 0 );
			} catch ( err ) {
				bounds = null;
			}
			if ( ! bounds ) {
				return;
			}
			var top = bounds.top + bounds.height / 2 - PIE_SIZE / 2 + container.scrollTop;
			// Keep it inside the container: an absolutely positioned child that
			// overflows would give the (overflow:auto) container its own scrollbar.
			// The pie is a status indicator, so it rests at the nearest edge rather
			// than vanishing when the caret's line is scrolled out of view.
			var maxTop = container.clientHeight - PIE_SIZE + container.scrollTop;
			if ( top > maxTop ) {
				top = maxTop;
			}
			if ( top < container.scrollTop ) {
				top = container.scrollTop;
			}
			pie.style.top = top + 'px';
		}

		function scheduleReposition() {
			if ( frame ) {
				return;
			}
			frame = window.requestAnimationFrame( function () {
				frame = 0;
				reposition();
			} );
		}

		// The editor is rebuilt whenever the teacher opens another lesson, so a
		// detached instance unhooks itself rather than tracking a dead container.
		function onViewportChange() {
			if ( ! document.contains( container ) ) {
				window.removeEventListener( 'scroll', onViewportChange, true );
				window.removeEventListener( 'resize', onViewportChange );
				return;
			}
			scheduleReposition();
		}

		/* --------------------------------------------------- Building the pie */

		function svgEl( name, attrs ) {
			var node = document.createElementNS( SVG_NS, name );
			Object.keys( attrs || {} ).forEach( function ( k ) {
				node.setAttribute( k, attrs[ k ] );
			} );
			return node;
		}

		/** Point on the circle `deg` degrees clockwise from 12 o'clock. */
		function polar( deg, radius ) {
			var rad = ( deg - 90 ) * Math.PI / 180;
			return {
				x: 20 + radius * Math.cos( rad ),
				y: 20 + radius * Math.sin( rad ),
			};
		}

		function round( n ) {
			return Math.round( n * 1000 ) / 1000;
		}

		/**
		 * A slice with nothing selected arms (or disarms) its colour; with text
		 * selected it highlights the selection — the same branch as Alt+1…5.
		 */
		function activateSlice( key ) {
			var r = quill.getSelection() || getLastRange();
			if ( r && r.length > 0 ) {
				applyHighlightFormat( quill, key, r );
				return;
			}
			toggle( key );
		}

		var svg = svgEl( 'svg', {
			viewBox: '0 0 40 40',
			width: String( PIE_SIZE ),
			height: String( PIE_SIZE ),
			focusable: 'false',
		} );
		var colours = cfg.highlightColors || [];
		var sweep = colours.length ? 360 / colours.length : 360;

		// Clockwise from 12 o'clock in config order: blue at the top, then the
		// rest in Alt+1…5 order.
		colours.forEach( function ( c, i ) {
			var a0 = i * sweep;
			var a1 = a0 + sweep;
			var p0 = polar( a0, 19 );
			var p1 = polar( a1, 19 );
			var d = 'M20 20 L' + round( p0.x ) + ' ' + round( p0.y ) +
				' A19 19 0 ' + ( sweep > 180 ? 1 : 0 ) + ' 1 ' + round( p1.x ) + ' ' + round( p1.y ) + ' Z';
			// The armed slice moves 2px outward along its bisector.
			var mid = polar( a0 + sweep / 2, 2 );
			var hint = c.label + ' — Alt+' + ( i + 1 );

			var slice = svgEl( 'path', {
				'class': 'tbt-hl-pie__slice',
				d: d,
				'data-color': c.key,
				role: 'button',
				'aria-pressed': 'false',
				'aria-label': hint,
				tabindex: '-1',
			} );
			slice.style.setProperty( '--tbtn-pie-dx', round( mid.x - 20 ) + 'px' );
			slice.style.setProperty( '--tbtn-pie-dy', round( mid.y - 20 ) + 'px' );
			var title = svgEl( 'title' );
			title.textContent = hint;
			slice.appendChild( title );

			// Keep the editor's selection, as the toolbar swatches did.
			slice.addEventListener( 'mousedown', function ( e ) {
				e.preventDefault();
			} );
			slice.addEventListener( 'click', function () {
				activateSlice( c.key );
			} );
			slice.addEventListener( 'keydown', function ( e ) {
				if ( 'Escape' === e.key ) {
					if ( handleEscape() ) {
						e.preventDefault();
						e.stopPropagation();
					}
					return;
				}
				if ( 'Enter' === e.key || ' ' === e.key || 'Spacebar' === e.key ) {
					e.preventDefault();
					activateSlice( c.key );
					return;
				}
				var step = 0;
				if ( 'ArrowRight' === e.key || 'ArrowDown' === e.key ) {
					step = 1;
				} else if ( 'ArrowLeft' === e.key || 'ArrowUp' === e.key ) {
					step = -1;
				}
				if ( ! step ) {
					return;
				}
				e.preventDefault();
				var next = slices[ ( i + step + slices.length ) % slices.length ];
				slices.forEach( function ( s2 ) {
					s2.setAttribute( 'tabindex', s2 === next ? '0' : '-1' );
				} );
				next.focus();
			} );

			slices.push( slice );
			svg.appendChild( slice );
		} );

		svg.appendChild( svgEl( 'circle', {
			'class': 'tbt-hl-pie__centre',
			cx: '20',
			cy: '20',
			r: '5',
			'aria-hidden': 'true',
		} ) );
		pie.appendChild( svg );

		/**
		 * Put the armed colour back on the caret — but never from inside a
		 * Quill event. selection-change is emitted while Quill is still in the
		 * middle of its own update (typing fires one per keystroke), and calling
		 * quill.format() from there re-inserts Quill's cursor blot into a tree
		 * it has not finished reconciling. The tree is left corrupted, and the
		 * next update — the disarm on Escape, Alt+0 or ✕ — never returns: the
		 * page freezes. Deferring to the next task lets Quill finish first, the
		 * same reason the Enter binding below already defers.
		 */
		var reapplyTimer = 0;
		function scheduleReapply() {
			if ( reapplyTimer ) {
				return;
			}
			reapplyTimer = window.setTimeout( function () {
				reapplyTimer = 0;
				var r = quill.getSelection();
				if ( ! r || r.length > 0 || ! armedColour ) {
					return;
				}
				reentrant = true;
				quill.format( 'highlight', armedColour, 'api' );
				reentrant = false;
			}, 0 );
		}

		/* ------------------------------------------------------------- Wiring */

		// Quill drops a cursor format whenever the selection moves. Putting it back
		// here is what makes an armed colour survive Enter, the arrow keys and a
		// click elsewhere in the note.
		//
		// There is deliberately no "is it already this colour?" short-circuit:
		// getFormat() on a collapsed caret reports the format inherited from the
		// preceding leaf, not the cursor's own pending format. Straight after Enter
		// that preceding leaf is the last — highlighted — character of the previous
		// line, so the check reads "already armed" and skips the re-apply the new
		// line actually needs. Re-applying a format that is already set is a no-op
		// in Quill, so there is nothing to save by guarding it.
		quill.on( 'selection-change', function ( range ) {
			reposition( range );
			if ( ! range || range.length > 0 || null === armedColour || reentrant ) {
				return;
			}
			scheduleReapply();
		} );

		quill.on( 'text-change', function () {
			scheduleReposition();
		} );

		// Belt and braces: selection-change ordering around Quill's own Enter
		// handling is not guaranteed across builds, so re-arm explicitly too.
		// shiftKey: null matches Quill's own Enter registration, so Shift+Enter is
		// covered explicitly rather than by accident.
		quill.keyboard.addBinding( { key: 'Enter', shiftKey: null }, function () {
			if ( armedColour ) {
				// Re-arm after Quill's own Enter handling has finished; the caret
				// format is set on the new line, not the old one.
				window.setTimeout( function () {
					var r = quill.getSelection();
					if ( ! r || r.length > 0 || ! armedColour ) {
						return;
					}
					reentrant = true;
					quill.format( 'highlight', armedColour, 'api' );
					reentrant = false;
				}, 0 );
			}
			return true; // Let Quill's default Enter handler run.
		} );

		// Quill's own handleEnter returns undefined, which halts the binding chain,
		// so anything appended after it never runs. Bindings are matched in array
		// order, so ours has to sit at the front — it returns true, so handleEnter
		// still runs straight after and the newline behaviour is unchanged.
		var enterBindings = quill.keyboard.bindings.Enter;
		enterBindings.unshift( enterBindings.pop() );

		window.addEventListener( 'scroll', onViewportChange, true );
		window.addEventListener( 'resize', onViewportChange );

		refreshPie();
		reposition( { index: 0, length: 0 } );

		return {
			toggle: toggle,
			handleEscape: handleEscape,
		};
	}

	function initEditor( editorEl, toolbar, headerInput, lesson, indicator ) {
		if ( typeof window.Quill === 'undefined' ) {
			editorEl.appendChild( errorBlock( t( 'genericError', 'Editor failed to load.' ) ) );
			return;
		}
		registerHighlightFormat();

		var quill = new window.Quill( editorEl, {
			theme: 'snow',
			modules: { toolbar: toolbar },
			formats: [
				'bold',
				'italic',
				'underline',
				'strike',
				'link',
				'list',
				'indent',
				'header',
				'blockquote',
				'highlight',
				'answer',
				'image',
			],
		} );

		if ( lesson.body && lesson.body.trim() ) {
			quill.clipboard.dangerouslyPasteHTML( 0, lesson.body, 'silent' );
		}
		wireAnswerReveal( quill.root, true );
		// Quill carries inline formats onto a new line on Enter; a hidden answer
		// must not, or whatever the teacher types next comes out blurred.
		quill.on( 'text-change', function ( delta, oldDelta, source ) {
			if ( 'user' !== source ) {
				return;
			}
			var r = quill.getSelection();
			if ( ! r || r.length || ( r.index > 0 && '\n' !== quill.getText( r.index - 1, 1 ) ) ) {
				return;
			}
			if ( quill.getFormat( r ).answer ) {
				quill.format( 'answer', false, 'api' );
			}
		} );
		// Quill also carries an inline format onto text typed at its right edge.
		// For an Exercise gap that would blur whatever follows, so text inserted
		// right after a gap (gap before it, no gap after it) leaves the gap.
		// Retyping a whole selected gap has no gap before it, so it stays one.
		quill.on( 'text-change', function ( delta, oldDelta, source ) {
			if ( 'user' !== source ) {
				return;
			}
			var index = 0;
			var fixes = [];
			delta.ops.forEach( function ( op ) {
				if ( typeof op.retain === 'number' ) {
					index += op.retain;
				} else if ( typeof op.insert === 'string' ) {
					var len = op.insert.length;
					if ( op.attributes && 'gap' === op.attributes.answer ) {
						fixes.push( [ index, len ] );
					}
					index += len;
				}
			} );
			fixes.forEach( function ( f ) {
				var at = f[ 0 ];
				var len = f[ 1 ];
				var before = at > 0 ? quill.getFormat( at - 1, 1 ).answer : null;
				var after = quill.getFormat( at + len, 1 ).answer;
				if ( 'gap' === before && 'gap' !== after ) {
					quill.formatText( at, len, 'answer', false, 'api' );
				}
			} );
		} );

		var saver = createSaver( lesson, indicator );
		activeSaver = saver;

		var lastRange = null;
		quill.on( 'selection-change', function ( range ) {
			if ( range ) {
				lastRange = range;
			}
		} );

		// The Alt shortcuts (like the margin pie) branch on the selection only.
		// With a real selection this is the retroactive fix it has always been
		// and the armed colour is left alone; with nothing selected the colour is
		// armed instead, so everything typed next comes out highlighted.
		var armed = setupArmedHighlight( quill, function () {
			return lastRange;
		} );

		function highlightWithFallbackRange( color ) {
			var range = quill.getSelection() || lastRange;
			if ( range && range.length > 0 ) {
				applyHighlightFormat( quill, color, range );
				return;
			}
			armed.toggle( color );
		}

		// Keyboard shortcuts: Alt+1..5 apply highlight colours over a selection and
		// arm them when there is none; Alt+0 clears or disarms. Keyed off e.code
		// (physical key) so they work whatever character Alt produces — Option
		// types typographic characters on macOS, which preventDefault() swallows —
		// and bound to the editor root so they never fire in other inputs/selects
		// or elsewhere on the site.
		var shortcutMap = {};
		( cfg.highlightColors || [] ).forEach( function ( c, i ) {
			shortcutMap[ 'Digit' + ( i + 1 ) ] = c.key;
			shortcutMap[ 'Numpad' + ( i + 1 ) ] = c.key;
		} );
		shortcutMap.Digit0 = '';
		shortcutMap.Numpad0 = '';
		quill.root.addEventListener( 'keydown', function ( e ) {
			// Escape disarms, but is never swallowed when nothing is armed —
			// other components may want it.
			if ( 'Escape' === e.key ) {
				if ( armed.handleEscape() ) {
					e.stopPropagation();
				}
				return;
			}
			if ( ! e.altKey || e.ctrlKey || e.metaKey ) {
				return;
			}
			if ( ! Object.prototype.hasOwnProperty.call( shortcutMap, e.code ) ) {
				return;
			}
			e.preventDefault();
			highlightWithFallbackRange( shortcutMap[ e.code ] );
		} );

		// Mouse-driven highlighting: a floating popup over the current selection,
		// and Copy/Open on the link tooltip. Both are editor-only (this instance).
		setupSelectionHighlightPopup( quill, editorEl.parentNode );
		enhanceLinkTooltip( quill );

		var ai = cfg.aiEnabled ? createAiQuickNote( quill, editorEl.parentNode, lesson, headerInput ) : null;
		if ( ai ) {
			var aiBtn = toolbar.querySelector( '.tbt-ai-trigger' );
			if ( aiBtn ) {
				aiBtn.addEventListener( 'mousedown', function ( e ) {
					e.preventDefault();
				} );
				aiBtn.addEventListener( 'click', function () {
					ai.openFromButton();
				} );
			}
		}

		quill.on( 'text-change', function ( delta, old, source ) {
			if ( source !== 'user' ) {
				return;
			}
			var html = quill.getSemanticHTML();
			lesson.body = html;

			// A user-driven change that leaves the editor empty is a real clear, not a
			// failed load — tell the server so its empty-overwrite guard stands aside.
			// getText() does not include embeds, so an image-only note must not count
			// as empty.
			var payload = { body: html };
			if ( '' === quill.getText().trim() && ! quill.root.querySelector( 'img' ) ) {
				payload.allow_empty = true;
			}
			saver.queue( payload );

			// Typing "/ai" opens the AI Quick Note panel (and removes the trigger).
			if ( ai ) {
				ai.maybeTriggerSlash();
			}
		} );

		setupImageUpload( quill, toolbar, editorEl, lesson, saver, indicator );

		headerInput.addEventListener( 'input', function () {
			lesson.header = headerInput.value;
			saver.queue( { header: headerInput.value } );
			// Reflect the header in the sidebar nav item live.
			var navTitle = content.querySelector( '.tbt-notes-listitem__main.is-active .tbt-notes-listitem__title' );
			if ( navTitle ) {
				navTitle.textContent = lessonTitlePart( lesson );
			}
			// Keep the shared tab title (Teams) current as the teacher types.
			updateDocTitle();
		} );

		window.setTimeout( function () {
			// A search that just landed on this note keeps the caret in its field.
			var active = document.activeElement;
			if ( active && active.closest && active.closest( '.tbt-notes-search-row' ) ) {
				return;
			}
			if ( ! lesson.header ) {
				headerInput.focus();
			} else {
				quill.focus();
			}
		}, 60 );
	}

	/**
	 * Wire the toolbar photo button to a hidden file input and the upload route,
	 * and add a small "Replace / Delete" overlay that appears when the teacher
	 * clicks an image in the editor. Selecting a JPG/PNG uploads it, inserts it at
	 * the caret (or replaces the selected image), and lets the existing autosave
	 * persist the new body. The upload path (uploadLessonImage + insertUploadedImage)
	 * is deliberately generic so a future paste-from-clipboard feature can reuse it
	 * with a File pulled from clipboardData.
	 */
	function setupImageUpload( quill, toolbar, editorEl, lesson, saver, indicator ) {
		var imgBtn = toolbar.querySelector( '.tbt-image-trigger' );
		var wrap = editorEl.parentNode || editorEl;

		// Hidden native picker: JPG/PNG only. Lives in the editor wrapper so it is
		// torn down with the editor.
		var imageInput = document.createElement( 'input' );
		imageInput.type = 'file';
		imageInput.accept = 'image/jpeg,image/png,.jpg,.jpeg,.png';
		imageInput.hidden = true;
		wrap.appendChild( imageInput );

		// Floating Replace/Delete controls, shown over the clicked image. Anchored
		// inside the (position:relative) editor wrap.
		var controls = el( 'div', 'tbt-notes-image-controls' );
		controls.hidden = true;
		var replaceBtn = el( 'button', 'tbt-notes-image-controls__btn', t( 'replacePhoto', 'Replace' ) );
		replaceBtn.type = 'button';
		var deleteBtn = el( 'button', 'tbt-notes-image-controls__btn tbt-notes-image-controls__btn--danger', t( 'deletePhoto', 'Delete' ) );
		deleteBtn.type = 'button';
		controls.appendChild( replaceBtn );
		controls.appendChild( deleteBtn );
		wrap.appendChild( controls );

		var uploading = false;
		var selectedImg = null;   // Image currently showing the controls.
		var replaceTarget = null; // Image being replaced by the next upload.

		function setBusy( busy ) {
			uploading = busy;
			if ( imgBtn ) {
				imgBtn.disabled = busy;
				imgBtn.title = busy ? t( 'imageUploading', 'Uploading…' ) : t( 'addPhoto', 'Add photo' );
			}
			if ( indicator && busy ) {
				indicator.className = 'tbt-notes-saveind is-saving';
				indicator.textContent = t( 'imageUploadingSave', 'Uploading image…' );
			}
		}

		// Resolve an <img> DOM node to its Quill document index (or -1).
		function imageIndex( node ) {
			if ( ! node || typeof window.Quill === 'undefined' || ! window.Quill.find ) {
				return -1;
			}
			var blot = window.Quill.find( node );
			if ( ! blot ) {
				return -1;
			}
			try {
				return quill.getIndex( blot );
			} catch ( e ) {
				return -1;
			}
		}

		function positionControls() {
			if ( ! selectedImg ) {
				return;
			}
			// Hide the controls if the image has scrolled out of the editor viewport.
			var contRect = editorEl.getBoundingClientRect();
			var imgRect = selectedImg.getBoundingClientRect();
			if ( imgRect.bottom < contRect.top || imgRect.top > contRect.bottom ) {
				controls.hidden = true;
				return;
			}
			controls.hidden = false;
			var wrapRect = wrap.getBoundingClientRect();
			var top = Math.max( imgRect.top - wrapRect.top + 8, contRect.top - wrapRect.top + 8 );
			var left = imgRect.right - wrapRect.left - controls.offsetWidth - 8;
			controls.style.top = top + 'px';
			controls.style.left = Math.max( left, 8 ) + 'px';
		}

		function selectImage( node ) {
			if ( selectedImg && selectedImg !== node ) {
				selectedImg.classList.remove( 'is-selected' );
			}
			selectedImg = node;
			selectedImg.classList.add( 'is-selected' );
			controls.hidden = false;
			positionControls();
		}

		function deselectImage() {
			if ( selectedImg ) {
				selectedImg.classList.remove( 'is-selected' );
			}
			selectedImg = null;
			controls.hidden = true;
		}

		// Click an image to select it; click anywhere else in the editor to clear.
		quill.root.addEventListener( 'click', function ( e ) {
			if ( e.target && 'IMG' === e.target.tagName ) {
				selectImage( e.target );
			} else {
				deselectImage();
			}
		} );

		// Keep the overlay glued to the image as the editor scrolls or reflows.
		editorEl.addEventListener( 'scroll', function () {
			if ( selectedImg ) {
				positionControls();
			}
		}, true );
		window.addEventListener( 'resize', function () {
			if ( selectedImg ) {
				positionControls();
			}
		} );
		quill.on( 'text-change', function () {
			if ( ! selectedImg ) {
				return;
			}
			// The selected image may have been removed (e.g. undo); drop the overlay.
			if ( ! selectedImg.parentNode ) {
				deselectImage();
			} else {
				positionControls();
			}
		} );
		quill.root.addEventListener( 'keydown', function ( e ) {
			if ( 'Escape' === e.key && selectedImg ) {
				deselectImage();
			}
		} );

		// Don't let a mousedown on the controls steal focus/selection from Quill.
		controls.addEventListener( 'mousedown', function ( e ) {
			e.preventDefault();
		} );

		deleteBtn.addEventListener( 'click', function () {
			if ( ! selectedImg ) {
				return;
			}
			var index = imageIndex( selectedImg );
			deselectImage();
			if ( index < 0 ) {
				return;
			}
			quill.deleteText( index, 1, 'user' );
			// deleteText('user') fires text-change (body + autosave); belt-and-braces.
			var html = quill.getSemanticHTML();
			lesson.body = html;
			// Deleting the last image can empty the note outright — same signal as the
			// text-change path, or the server refuses the write.
			var payload = { body: html };
			if ( '' === quill.getText().trim() && ! quill.root.querySelector( 'img' ) ) {
				payload.allow_empty = true;
			}
			saver.queue( payload );
		} );

		replaceBtn.addEventListener( 'click', function () {
			if ( uploading || ! selectedImg ) {
				return;
			}
			replaceTarget = selectedImg; // Remember which image to swap.
			deselectImage();
			imageInput.click();
		} );

		if ( imgBtn ) {
			// Keep the editor selection while clicking the toolbar button.
			imgBtn.addEventListener( 'mousedown', function ( e ) {
				e.preventDefault();
			} );
			imgBtn.addEventListener( 'click', function () {
				if ( ! uploading ) {
					replaceTarget = null; // Toolbar button always inserts a new image.
					imageInput.click();
				}
			} );
		}

		imageInput.addEventListener( 'change', function () {
			var file = imageInput.files && imageInput.files[ 0 ];
			if ( ! file ) {
				return;
			}
			var problem = validateImageFile( file );
			if ( problem ) {
				window.alert( problem );
				imageInput.value = ''; // Allow re-selecting the same file later.
				replaceTarget = null;
				return;
			}

			var target = replaceTarget; // Capture for the async callback.
			replaceTarget = null;
			setBusy( true );
			uploadLessonImage( lesson.id, file ).then( function ( data ) {
				if ( ! data || ! data.image || ! data.image.url ) {
					throw new Error( t( 'imageError', 'Could not upload the image. Please try again.' ) );
				}
				insertUploadedImage( quill, lesson, saver, data.image, imageIndex( target ) );
			} ).catch( function ( err ) {
				window.alert( ( err && err.message ) || t( 'imageError', 'Could not upload the image. Please try again.' ) );
			} ).then( function () {
				// Runs on success and failure alike (finally).
				setBusy( false );
				imageInput.value = '';
			} );
		} );
	}

	/**
	 * Insert an already-uploaded image into Quill, then make sure the new body is
	 * queued for autosave. When replaceIndex points at an existing image (>= 0),
	 * that image is swapped in place; otherwise the image is inserted at the
	 * current caret (or the end of the document). Only trusted, server-returned
	 * upload URLs are ever inserted — never a local blob: or data: URL.
	 */
	function insertUploadedImage( quill, lesson, saver, image, replaceIndex ) {
		if ( replaceIndex != null && replaceIndex >= 0 ) {
			// Swap in place: drop the old embed, drop a new one where it stood. The
			// trailing newline after the old image is left untouched.
			quill.deleteText( replaceIndex, 1, 'user' );
			quill.insertEmbed( replaceIndex, 'image', image.url, 'user' );
			quill.setSelection( replaceIndex + 1, 0, 'silent' );
		} else {
			var range = quill.getSelection( true );
			var index = range ? range.index : quill.getLength();
			quill.insertEmbed( index, 'image', image.url, 'user' );
			quill.insertText( index + 1, '\n', 'user' );
			quill.setSelection( index + 2, 0, 'silent' );
		}

		// insertEmbed/deleteText with source 'user' fires text-change (which updates
		// lesson.body + queues a save); do it explicitly too so the change is never
		// left unsaved.
		var html = quill.getSemanticHTML();
		lesson.body = html;
		saver.queue( { body: html } );
	}

	/* ----------------------------------------------------------- AI Quick Note */

	/**
	 * HTML-escape a string for safe insertion into innerHTML / pasted markup.
	 *
	 * @param {string} s Raw text.
	 * @return {string}
	 */
	function escapeHtml( s ) {
		var d = document.createElement( 'div' );
		d.textContent = String( s == null ? '' : s );
		return d.innerHTML;
	}

	/**
	 * Convert the small Markdown subset the AI returns into HTML so Quill renders
	 * real formatting instead of literal "##"/"**"/"1." characters. Supported:
	 *   - "# " / "## "   -> <h2>          (note title)
	 *   - "### "+        -> <h3>          (subheadings)
	 *   - "1. " etc.     -> <ol><li>      (consecutive lines group into one list)
	 *   - "- " / "* "    -> <ul><li>
	 *   - "> "           -> <blockquote>
	 *   - **bold**       -> <strong>
	 *   - *italic*       -> <em>
	 *
	 * Every tag the sanitiser allows, and nothing it does not.
	 *
	 * LOAD-BEARING: tags are concatenated with no whitespace between them. The
	 * preview (.tbt-ai-response__text) is white-space: pre-wrap, so any newline
	 * or indentation added here shows up as a visible gap in the panel.
	 *
	 * @param {string} answer Raw Markdown from the endpoint.
	 * @return {string} HTML.
	 */
	function answerToHtml( answer ) {
		var lines = String( answer == null ? '' : answer ).split( /\r?\n/ );
		var html = '';
		var openList = '';  // 'ol', 'ul', or '' when no list is open.

		function closeList() {
			if ( openList ) {
				html += '</' + openList + '>';
				openList = '';
			}
		}

		/**
		 * Inline formatting. Escape first, then promote markers, so no
		 * AI-authored angle bracket can ever become a tag. Bold runs before
		 * italic: "**x**" must not be read as an empty italic wrapping "*x*".
		 *
		 * @param {string} s Raw line content.
		 * @return {string}
		 */
		function inline( s ) {
			return escapeHtml( s )
				// Exercise gap token "{{answer}}": a blurred gap, revealed by a click.
				.replace( /\{\{([^{}\n]+?)\}\}/g, '<span class="tbt-answer-gap">$1</span>' )
				.replace( /\*\*([^*]+)\*\*/g, '<strong>$1</strong>' )
				.replace( /(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>' );
		}

		for ( var i = 0; i < lines.length; i++ ) {
			var line = lines[ i ].trim();

			if ( '' === line ) {
				// A blank line ends a list but is not itself rendered.
				closeList();
				continue;
			}

			// Headings.
			var heading = line.match( /^(#{1,6})\s+(.*)$/ );
			if ( heading ) {
				closeList();
				html += '<' + ( heading[ 1 ].length <= 2 ? 'h2' : 'h3' ) + '>'
					+ inline( heading[ 2 ] )
					+ '</' + ( heading[ 1 ].length <= 2 ? 'h2' : 'h3' ) + '>';
				continue;
			}

			// Ordered list item: "1. ", "2) ", etc.
			var ordered = line.match( /^\d+[.)]\s+(.*)$/ );
			if ( ordered ) {
				if ( 'ol' !== openList ) {
					closeList();
					html += '<ol>';
					openList = 'ol';
				}
				html += '<li>' + inline( ordered[ 1 ] ) + '</li>';
				continue;
			}

			// Bulleted list item: "- ", "* ", "• ". Requires the trailing space,
			// so an italic line starting with "*word*" is not mistaken for a bullet.
			var bulleted = line.match( /^[-*•]\s+(.*)$/ );
			if ( bulleted ) {
				if ( 'ul' !== openList ) {
					closeList();
					html += '<ul>';
					openList = 'ul';
				}
				html += '<li>' + inline( bulleted[ 1 ] ) + '</li>';
				continue;
			}

			// Blockquote.
			var quoted = line.match( /^>\s+(.*)$/ );
			if ( quoted ) {
				closeList();
				html += '<blockquote>' + inline( quoted[ 1 ] ) + '</blockquote>';
				continue;
			}

			// "**Answers:** ..." (Grammar "Your turn"): the answers go in a
			// hidden span, revealed by a click in the note.
			var answers = line.match( /^\*{0,2}Answers?:\*{0,2}\s*(.+)$/i );
			if ( answers ) {
				closeList();
				html += '<p><strong>Answers:</strong> '
					+ '<span class="tbt-answer-hidden">' + inline( answers[ 1 ] ) + '</span></p>';
				continue;
			}

			closeList();
			html += '<p>' + inline( line ) + '</p>';
		}

		closeList();
		return html;
	}

	/**
	 * In-editor "Ask AI" helper. Opened by typing `/ai` or clicking the toolbar
	 * button. The teacher types a short prompt, gets a concise answer from the
	 * server-side endpoint, and inserts it into the note (or discards it). The
	 * OpenAI key never touches the browser — this only talks to our REST route.
	 *
	 * @param {object} quill      The Quill instance.
	 * @param {Element} quillWrap The positioned wrapper the panel is mounted in.
	 * @param {object} lesson     The current lesson (for title context, future use).
	 * @param {Element} headerInput The lesson header field.
	 * @return {{ openFromButton: Function, maybeTriggerSlash: Function }}
	 */
	function createAiQuickNote( quill, quillWrap, lesson, headerInput ) {
		var panel = null;
		var input = null;
		var statusEl = null;
		var responseEl = null;
		var responseText = null;
		var submitBtn = null;
		var presetButtons = [];
		var exRow = null;        // Exercise options row (shown only for Exercise).
		var exLevel = null;
		var exType = null;
		var exCount = null;
		var exCountLabel = null;
		var insertIndex = 0;     // Where Insert will drop the answer.
		var activePreset = '';   // Currently selected preset key, or ''.
		var busy = false;        // A request is in flight.
		var suppress = false;    // Guards against our own edits re-triggering /ai.
		var lastAnswer = '';

		function ensurePanel() {
			if ( panel ) {
				return;
			}
			panel = el( 'div', 'tbt-ai-panel' );
			panel.setAttribute( 'role', 'dialog' );
			panel.setAttribute( 'aria-label', t( 'aiPanelTitle', 'Ask AI' ) );

			// Header: title + close.
			var head = el( 'div', 'tbt-ai-panel__head' );
			head.appendChild( el( 'span', 'tbt-ai-panel__title', '✨ ' + t( 'aiPanelTitle', 'Ask AI' ) ) );
			var closeBtn = el( 'button', 'tbt-ai-panel__close' );
			closeBtn.type = 'button';
			closeBtn.textContent = '✕';
			closeBtn.setAttribute( 'aria-label', t( 'aiClose', 'Close' ) );
			closeBtn.title = t( 'aiClose', 'Close' );
			closeBtn.addEventListener( 'click', close );
			head.appendChild( closeBtn );
			panel.appendChild( head );

			// Preset chips (define, translate, …). Optional; backend keeps the wording.
			var presets = cfg.aiPresets || [];
			if ( presets.length ) {
				var presetRow = el( 'div', 'tbt-ai-presets' );
				presets.forEach( function ( p ) {
					var b = el( 'button', 'tbt-ai-preset', p.label );
					b.type = 'button';
					b.setAttribute( 'data-preset', p.key );
					b.addEventListener( 'click', function () {
						setPreset( activePreset === p.key ? '' : p.key );
						input.focus();
					} );
					presetRow.appendChild( b );
					presetButtons.push( b );
				} );
				panel.appendChild( presetRow );
			}

			buildExerciseRow();

			// Prompt input + submit.
			var inputRow = el( 'div', 'tbt-ai-input-row' );
			input = el( 'textarea', 'tbt-ai-input' );
			input.rows = 2;
			input.placeholder = t( 'aiPlaceholder', 'Ask AI…' );
			input.addEventListener( 'keydown', function ( e ) {
				// Enter submits; Shift+Enter inserts a newline.
				if ( e.key === 'Enter' && ! e.shiftKey ) {
					e.preventDefault();
					submit();
				}
			} );
			inputRow.appendChild( input );
			submitBtn = el( 'button', 'tbt-notes-btn tbt-ai-submit', t( 'aiSubmit', 'Ask' ) );
			submitBtn.type = 'button';
			submitBtn.addEventListener( 'click', submit );
			inputRow.appendChild( submitBtn );
			panel.appendChild( inputRow );

			// Status (loading / error) and response card.
			statusEl = el( 'div', 'tbt-ai-status' );
			statusEl.hidden = true;
			panel.appendChild( statusEl );

			responseEl = el( 'div', 'tbt-ai-response' );
			responseEl.hidden = true;
			responseText = el( 'div', 'tbt-ai-response__text' );
			responseEl.appendChild( responseText );
			var actions = el( 'div', 'tbt-ai-response__actions' );
			var insertBtn = el( 'button', 'tbt-notes-btn', t( 'aiInsert', 'Insert' ) );
			insertBtn.type = 'button';
			insertBtn.addEventListener( 'click', function () {
				insertAnswer( lastAnswer );
			} );
			var regenBtn = el( 'button', 'tbt-notes-btn tbt-notes-btn--ghost', t( 'aiRegenerate', 'Regenerate' ) );
			regenBtn.type = 'button';
			regenBtn.addEventListener( 'click', submit );
			var discardBtn = el( 'button', 'tbt-notes-btn tbt-notes-btn--ghost', t( 'aiDiscard', 'Discard' ) );
			discardBtn.type = 'button';
			discardBtn.addEventListener( 'click', close );
			actions.appendChild( insertBtn );
			actions.appendChild( regenBtn );
			actions.appendChild( discardBtn );
			responseEl.appendChild( actions );
			panel.appendChild( responseEl );

			// Escape closes the AI panel only (not the whole Notes panel).
			panel.addEventListener( 'keydown', function ( e ) {
				if ( e.key === 'Escape' ) {
					e.stopPropagation();
					close();
				}
			} );

			quillWrap.appendChild( panel );
		}

		/**
		 * Remembered Exercise options. Storage can be unavailable (private
		 * mode, blocked site data), so every access is guarded.
		 */
		function exRead( key, allowed, fallback ) {
			var v = null;
			try {
				v = window.localStorage.getItem( key );
			} catch ( e ) {
				v = null;
			}
			return allowed.indexOf( v ) !== -1 ? v : fallback;
		}

		function exWrite( key, value ) {
			try {
				window.localStorage.setItem( key, value );
			} catch ( e ) {
				// Not remembered this time; the select still works.
			}
		}

		function exField( id, label, options, value, storeKey ) {
			var field = el( 'div', 'tbt-ai-exercise__field' );
			var lab = el( 'label', 'tbt-ai-exercise__label', label );
			lab.setAttribute( 'for', id );
			var sel = el( 'select', 'tbt-ai-exercise__select' );
			sel.id = id;
			options.forEach( function ( o ) {
				var opt = document.createElement( 'option' );
				opt.value = o[ 0 ];
				opt.textContent = o[ 1 ];
				sel.appendChild( opt );
			} );
			sel.value = value;
			sel.addEventListener( 'change', function () {
				exWrite( storeKey, sel.value );
			} );
			field.appendChild( lab );
			field.appendChild( sel );
			exRow.appendChild( field );
			return { select: sel, label: lab };
		}

		function syncCountLabel() {
			exCountLabel.textContent = 'items' === exType.value
				? t( 'aiExCountItems', 'Items' )
				: t( 'aiExCountGaps', 'Gaps' );
		}

		function buildExerciseRow() {
			exRow = el( 'div', 'tbt-ai-exercise' );
			exRow.hidden = true;

			var levels = [ 'A1', 'A2', 'B1', 'B2', 'C1' ];
			exLevel = exField( 'tbt-ai-ex-level', t( 'aiExLevel', 'Level' ), levels.map( function ( l ) {
				return [ l, l ];
			} ), exRead( 'tbtn_ai_ex_level', levels, 'B1' ), 'tbtn_ai_ex_level' ).select;

			exType = exField( 'tbt-ai-ex-type', t( 'aiExType', 'Type' ), [
				[ 'items', t( 'aiExItems', 'Items' ) ],
				[ 'dialogue', t( 'aiExDialogue', 'Dialogue' ) ],
				[ 'story', t( 'aiExStory', 'Story' ) ],
			], exRead( 'tbtn_ai_ex_type', [ 'items', 'dialogue', 'story' ], 'items' ), 'tbtn_ai_ex_type' ).select;

			var counts = [ '3', '4', '5', '6', '7', '8', '9' ];
			var count = exField( 'tbt-ai-ex-count', t( 'aiExCountItems', 'Items' ), counts.map( function ( c ) {
				return [ c, c ];
			} ), exRead( 'tbtn_ai_ex_count', counts, '6' ), 'tbtn_ai_ex_count' );
			exCount = count.select;
			exCountLabel = count.label;

			exType.addEventListener( 'change', syncCountLabel );
			syncCountLabel();

			panel.appendChild( exRow );
		}

		function setPreset( key ) {
			activePreset = key || '';
			presetButtons.forEach( function ( b ) {
				if ( b.getAttribute( 'data-preset' ) === activePreset ) {
					b.classList.add( 'is-active' );
				} else {
					b.classList.remove( 'is-active' );
				}
			} );
			var isExercise = 'exercise' === activePreset;
			if ( exRow ) {
				exRow.hidden = ! isExercise;
			}
			if ( input ) {
				input.placeholder = isExercise
					? t( 'aiExPlaceholder', 'What should the student practise? e.g. past simple vs past continuous' )
					: t( 'aiPlaceholder', 'Ask AI…' );
			}
		}

		function showStatus( msg, isError ) {
			responseEl.hidden = true;
			statusEl.hidden = false;
			statusEl.textContent = msg;
			statusEl.className = 'tbt-ai-status' + ( isError ? ' is-error' : '' );
		}

		function clearStatus() {
			statusEl.hidden = true;
			statusEl.textContent = '';
		}

		function showResponse( answer ) {
			lastAnswer = answer;
			clearStatus();
			// Preview the formatted result (headings/bold) so it matches what Insert
			// will drop into the note. Safe: server-cleaned text, re-escaped here.
			responseText.innerHTML = answerToHtml( answer );
			wireAnswerReveal( responseText, false );
			responseEl.hidden = false;
			// The panel just grew; re-clamp so the answer doesn't push it off-screen.
			position();
		}

		function position() {
			// Anchor just below the caret, clamped to the wrapper on both axes so the
			// panel never spills off the editor area. Falls back to the top-left of
			// the editor if Quill cannot report bounds.
			panel.style.top = '8px';
			panel.style.left = '8px';
			try {
				var b = quill.getBounds( insertIndex );
				if ( ! b ) {
					return;
				}
				var contRect = quill.container.getBoundingClientRect();
				var wrapRect = quillWrap.getBoundingClientRect();

				var left = ( contRect.left - wrapRect.left ) + b.left;
				var maxLeft = quillWrap.clientWidth - panel.offsetWidth - 12;
				if ( left > maxLeft ) {
					left = maxLeft;
				}
				if ( left < 8 ) {
					left = 8;
				}

				var top = ( contRect.top - wrapRect.top ) + b.top + b.height + 8;
				var maxTop = quillWrap.clientHeight - panel.offsetHeight - 12;
				if ( top > maxTop ) {
					top = maxTop;
				}
				if ( top < 8 ) {
					top = 8;
				}

				panel.style.top = top + 'px';
				panel.style.left = left + 'px';
			} catch ( e ) {
				// Keep the fallback position.
			}
		}

		function open( index ) {
			ensurePanel();
			insertIndex = typeof index === 'number' ? index : quill.getLength();
			clearStatus();
			responseEl.hidden = true;
			lastAnswer = '';
			panel.hidden = false;
			position();
			window.setTimeout( function () {
				input.focus();
			}, 0 );
		}

		function close() {
			if ( ! panel ) {
				return;
			}
			panel.hidden = true;
			busy = false;
			setBusy( false );
			// Return focus to the editor so the teacher keeps typing.
			quill.focus();
		}

		function setBusy( on ) {
			busy = on;
			if ( submitBtn ) {
				submitBtn.disabled = on;
			}
		}

		function submit() {
			if ( busy ) {
				return;
			}
			var prompt = input.value.trim();
			if ( ! prompt ) {
				showStatus( 'exercise' === activePreset
					? t( 'aiExEmpty', 'Type what the student should practise.' )
					: t( 'aiEmptyPrompt', 'Please type a prompt for the AI.' ), true );
				input.focus();
				return;
			}

			setBusy( true );
			showStatus( t( 'aiThinking', 'Thinking…' ), false );

			// MVP sends prompt + preset only. Note title / selected text / surrounding
			// text are accepted by the backend but intentionally not wired here yet
			// (see spec §21 "Future features": use selected text / note title as context).
			var payload = { prompt: prompt };
			if ( activePreset ) {
				payload.preset = activePreset;
			}
			// Exercise options are read at send time, so Regenerate resends the
			// current values.
			if ( 'exercise' === activePreset && exRow ) {
				payload.level = exLevel.value;
				payload.exerciseType = exType.value;
				payload.exerciseCount = exCount.value;
			}

			api( 'POST', 'ai-quick-note', payload ).then( function ( data ) {
				setBusy( false );
				if ( ! data || ! data.answer ) {
					showStatus( t( 'aiError', 'AI is not available at the moment. Please try again.' ), true );
					return;
				}
				showResponse( data.answer );
			} ).catch( function ( err ) {
				setBusy( false );
				showStatus( ( err && err.message ) || t( 'aiError', 'AI is not available at the moment. Please try again.' ), true );
			} );
		}

		function insertAnswer( answer ) {
			if ( ! answer ) {
				return;
			}
			quill.focus();
			var at = Math.min( insertIndex, quill.getLength() );
			suppress = true;
			// Render the answer's Markdown headings/bold as real formatting (h2/h3,
			// <strong>); plain-text presets just become paragraphs. Pasted as 'user'
			// so autosave picks it up — mirrors how the lesson body is loaded.
			var before = quill.getLength();
			quill.clipboard.dangerouslyPasteHTML( at, answerToHtml( answer ), 'user' );
			var added = Math.max( quill.getLength() - before, 0 );
			quill.setSelection( at + added, 0, 'silent' );
			suppress = false;
			close();
		}

		function openFromButton() {
			var range = quill.getSelection();
			open( range ? range.index : quill.getLength() );
		}

		function maybeTriggerSlash() {
			if ( suppress ) {
				return;
			}
			var range = quill.getSelection();
			if ( ! range || range.length !== 0 ) {
				return;
			}
			var index = range.index;
			if ( index < 3 ) {
				return;
			}
			if ( quill.getText( index - 3, 3 ) !== '/ai' ) {
				return;
			}
			// Only at a word boundary so it never fires mid-word (e.g. "a/air").
			if ( index - 3 > 0 ) {
				var before = quill.getText( index - 4, 1 );
				if ( before && ! /\s/.test( before ) ) {
					return;
				}
			}

			suppress = true;
			quill.deleteText( index - 3, 3, 'user' );
			suppress = false;

			open( index - 3 );
		}

		return {
			openFromButton: openFromButton,
			maybeTriggerSlash: maybeTriggerSlash,
		};
	}

	/* ---------------------------------------------------- Sticky header (page) */

	/**
	 * Page-mode sticky class header — a single, persistent controller bound at
	 * startup. It re-finds the live elements on every scroll, so it does not
	 * depend on the render lifecycle.
	 *
	 * Three members pin, in this order, as an ordered group:
	 *
	 *   1. the class title strip (.tbt-notes-topbar) — so the class name is
	 *      visible at every scroll position;
	 *   2. the Quill editor toolbar (.ql-toolbar);
	 *   3. the student's highlight filter bar (.tbt-notes-filterbar), so a long
	 *      note can be re-filtered without scrolling back to the top.
	 *
	 * Each member is optional, and 2 and 3 never compete: a teacher has the
	 * toolbar and no filter bar, a student the reverse. The strip still pins on
	 * its own.
	 *
	 * All are MOVED (never cloned) into a position:fixed host mounted on <body>,
	 * with an in-flow spacer holding each one's place. Cloning would silently
	 * break them — the strip carries the live lesson-header input bound to the
	 * autosave controller, the toolbar is bound to the Quill instance, and the
	 * filter buttons are bound to the content area they re-render. The host
	 * lives on <body> rather than using position:sticky because a theme
	 * wrapper (e.g. a Divi element with overflow or transform) creates a
	 * containing block that traps a sticky element; see the matching note in
	 * tbt-notes.css.
	 *
	 * @return {Object} Controller with update() and unpinAll().
	 */
	function initPageStickyHeader() {
		var host = null;
		var toolbarSlot = null;
		var filterSlot = null;
		var lastOffset = null;
		// A focused element moved by pin/unpin, still to be given focus back.
		var refocus = null;

		// Ordered group, top to bottom. `find` locates the live element, `owner`
		// the block it belongs to (once that block has scrolled past, the member
		// unpins), and `mount` puts it in the right slot inside the host.
		var members = [
			{
				name: 'topbar',
				spacerCls: 'tbt-notes-topbar-spacer',
				find: function ( appEl ) {
					return appEl.querySelector( '.tbt-notes-topbar' );
				},
				owner: function ( elm ) {
					return elm.parentNode;
				},
				mount: function ( elm ) {
					// Always ahead of the toolbar slot, whatever order they pin in.
					host.insertBefore( elm, toolbarSlot );
				},
				el: null,
				spacer: null,
				box: null,
			},
			{
				name: 'toolbar',
				spacerCls: 'tbt-notes-toolbar-spacer',
				find: function ( appEl ) {
					return appEl.querySelector( '.tbt-notes-editor-quillwrap .ql-toolbar' );
				},
				owner: function ( elm ) {
					return elm.closest( '.tbt-notes-editor-quillwrap' );
				},
				mount: function ( elm ) {
					toolbarSlot.appendChild( elm );
				},
				el: null,
				spacer: null,
				box: null,
			},
			{
				name: 'filterbar',
				spacerCls: 'tbt-notes-filterbar-spacer',
				find: function ( appEl ) {
					return appEl.querySelector( '.tbt-notes-filterbar' );
				},
				// The lesson pane, so the bar unpins once the note itself has
				// scrolled past — the same rule the toolbar follows.
				owner: function ( elm ) {
					return elm.closest( '.tbt-notes-detail' );
				},
				mount: function ( elm ) {
					filterSlot.appendChild( elm );
				},
				el: null,
				spacer: null,
				box: null,
			},
		];

		function ensureHost() {
			if ( host ) {
				return;
			}
			// The app classes come along so the moved elements keep their Page Mode
			// styling and can still resolve the --tbtn-* variables.
			host = el( 'div', 'tbt-notes-app tbt-notes-app--page tbt-notes-sticky-host' );
			// The toolbar's own styling is written against this wrapper.
			toolbarSlot = el( 'div', 'tbt-notes-editor-quillwrap' );
			host.appendChild( toolbarSlot );
			// Last, so a pinned filter bar sits under the strip. The topbar
			// member inserts itself ahead of the toolbar slot, so the three
			// stack in members order whatever order they pin in.
			filterSlot = el( 'div', 'tbt-notes-sticky-filterslot' );
			host.appendChild( filterSlot );
			document.body.appendChild( host );
		}

		/**
		 * Distance from the top of the viewport to the first pixel this strip may
		 * occupy: the bottom edge of whatever is currently fixed above it (the WP
		 * admin bar, the theme's fixed menu, or both).
		 *
		 * Recomputed on every tick rather than cached, because a fixed theme header
		 * that shrinks on scroll makes any value measured at load wrong within one
		 * screen of scrolling.
		 *
		 * Uses the largest bottom edge rather than a sum of heights: an admin bar
		 * and a fixed menu are already stacked, so summing double-counts.
		 */
		function topOffset() {
			var total = 0;
			var selectors = cfg.stickySelectors && cfg.stickySelectors.length
				? cfg.stickySelectors
				: [ '#wpadminbar' ];
			selectors.forEach( function ( sel ) {
				var elm;
				try {
					elm = document.querySelector( sel );
				} catch ( e ) {
					return; // A filtered-in selector that the browser cannot parse.
				}
				if ( ! elm ) {
					return;
				}
				var cs = window.getComputedStyle( elm );
				if ( cs.position !== 'fixed' || cs.display === 'none' ) {
					return;
				}
				var r = elm.getBoundingClientRect();
				if ( r.top > 4 ) {
					return; // Fixed, but not pinned to the top of the viewport.
				}
				total = Math.max( total, r.bottom );
			} );
			return total;
		}

		// Published so CSS can react to the same measurement instead of the page
		// growing a second, independently drifting one.
		function publishOffset( offset ) {
			if ( offset === lastOffset ) {
				return;
			}
			lastOffset = offset;
			document.documentElement.style.setProperty( '--tbtn-offset-top', offset + 'px' );
		}

		/**
		 * Moving a node blurs whatever inside it had focus, so a field in the
		 * strip (the search box, the lesson header) would lose the caret the
		 * moment the page scrolls far enough to pin or unpin it.
		 */
		function keepFocus( elm, move ) {
			var focused = document.activeElement;
			var inside = focused && focused !== document.body && elm.contains( focused );
			move();
			if ( inside ) {
				// The host may still be hidden at this point; update() retries.
				refocus = focused;
				restoreFocus();
			}
		}

		function restoreFocus() {
			if ( refocus && document.activeElement !== refocus && refocus.isConnected ) {
				refocus.focus( { preventScroll: true } );
			}
			if ( ! refocus || document.activeElement === refocus || ! refocus.isConnected ) {
				refocus = null;
			}
		}

		function pin( member, elm, box, height ) {
			ensureHost();
			var spacer = el( 'div', member.spacerCls );
			spacer.style.height = height + 'px';
			elm.parentNode.insertBefore( spacer, elm );
			keepFocus( elm, function () {
				member.mount( elm );
			} );
			member.el = elm;
			member.spacer = spacer;
			member.box = box;
		}

		function unpin( member ) {
			if ( member.el ) {
				// Back to where the spacer is holding its place. If the spacer is gone
				// (the view was rebuilt under us), drop the orphan instead.
				if ( member.spacer && member.spacer.parentNode ) {
					var spacer = member.spacer;
					keepFocus( member.el, function () {
						spacer.parentNode.insertBefore( member.el, spacer );
					} );
					spacer.parentNode.removeChild( spacer );
				} else if ( member.el.parentNode ) {
					member.el.parentNode.removeChild( member.el );
				}
			}
			member.el = null;
			member.spacer = null;
			member.box = null;
		}

		function unpinAll() {
			members.forEach( unpin );
			if ( host ) {
				host.style.display = 'none';
			}
		}

		function update() {
			var offset = topOffset();
			publishOffset( offset );

			var appEl = document.getElementById( 'tbt-notes-app' );
			if ( ! appEl ) {
				unpinAll();
				return;
			}

			var appRect = appEl.getBoundingClientRect();
			var stackTop = offset;
			var pinnedAny = false;

			members.forEach( function ( member ) {
				if ( member.el ) {
					// A re-render detaches our spacer (and the owning block). Nothing
					// left to return the element to, so let it go.
					if ( ! member.spacer || ! member.spacer.isConnected ||
						! member.box || ! member.box.isConnected ) {
						unpin( member );
						return;
					}
					var height = member.el.offsetHeight;
					// The strip can change height while pinned (the search row
					// opens or closes), so the spacer follows it.
					if ( member.spacer.style.height !== height + 'px' ) {
						member.spacer.style.height = height + 'px';
					}
					var spacerTop = member.spacer.getBoundingClientRect().top;
					var boxBottom = member.box.getBoundingClientRect().bottom;
					// Stay pinned while the original position is still above the line
					// and the block it belongs to has not scrolled past.
					if ( spacerTop <= stackTop + 1 && boxBottom > stackTop + height ) {
						stackTop += height;
						pinnedAny = true;
						placeMember( member, appRect );
					} else {
						unpin( member );
					}
					return;
				}

				var elm = member.find( appEl );
				if ( ! elm ) {
					return;
				}
				var box = member.owner( elm );
				if ( ! box ) {
					return;
				}
				var h = elm.offsetHeight;
				if ( elm.getBoundingClientRect().top <= stackTop &&
					box.getBoundingClientRect().bottom > stackTop + h ) {
					pin( member, elm, box, h );
					stackTop += h;
					pinnedAny = true;
					placeMember( member, appRect );
				}
			} );

			if ( ! host ) {
				return;
			}
			if ( pinnedAny ) {
				host.style.top = offset + 'px';
				host.style.left = appRect.left + 'px';
				host.style.width = appRect.width + 'px';
				host.style.display = 'block';
			} else {
				host.style.display = 'none';
			}
			restoreFocus();
		}

		/**
		 * The strip spans the workspace, but the toolbar and the filter bar each
		 * have to keep the width and inset of the column they came from, so their
		 * slots are offset inside the host rather than filling it.
		 *
		 * Offsetting the slot rather than the moved element is what keeps unpin()
		 * free of new cleanup: it still just puts the element back beside its
		 * spacer, and the styles stay on the slot it left behind.
		 */
		function placeMember( member, appRect ) {
			var slot = 'toolbar' === member.name ? toolbarSlot
				: ( 'filterbar' === member.name ? filterSlot : null );
			if ( ! slot ) {
				return;
			}
			var boxRect = member.box.getBoundingClientRect();
			slot.style.marginLeft = ( boxRect.left - appRect.left ) + 'px';
			slot.style.width = boxRect.width + 'px';
		}

		window.addEventListener( 'scroll', update, true );
		window.addEventListener( 'resize', update );

		return {
			update: update,
			unpinAll: unpinAll,
		};
	}

	/* --------------------------------------------------------- Search in notes */

	/*
	 * Teacher-only, Page Mode only. One row under the class strip searches the
	 * open note, every lesson in the open class (bodies are already in
	 * state.lessons) or every class the teacher manages (GET /search).
	 *
	 * Marks in the open note are painted with the CSS Custom Highlight API over
	 * DOM Ranges. Nothing is ever formatted, wrapped or otherwise written into the
	 * note, so a search can never reach the autosaver.
	 *
	 * render() rebuilds the strip, so the row is rebuilt with it. Everything done
	 * inside the row (typing, scope, previous/next) updates it in place instead,
	 * so a keystroke never re-mounts the editor.
	 */

	var SEARCH_ROW_ID = 'tbt-notes-search-row';
	var SEARCH_INPUT_ID = 'tbt-notes-search-q';
	var SEARCH_RESULTS_ID = 'tbt-notes-search-results';
	var SEARCH_BLOCKS = 'p, li, h1, h2, h3, h4, h5, h6, blockquote, pre';
	var SEARCH_MAX_RESULTS = 50;
	var hasHighlightApi = typeof CSS !== 'undefined' && !! CSS.highlights && typeof window.Highlight === 'function';

	// The open lesson's editor handles; set by renderEditorInto(), reset by render().
	var activeEditor = null;
	// The row's live elements for the current render, or null with no strip search.
	var searchUi = null;
	// This note: one Range per hit, in document order.
	var noteHits = [];
	// The dropdown's current content (class/all), so the count can follow it.
	var searchView = null;
	var noteTimer = null;
	var classTimer = null;
	var allTimer = null;
	var allSeq = 0;
	var allCache = null;
	var classTextCache = {};
	var searchPrefill = null;
	var dropdownDismissed = false;
	var searchOutsideBound = false;

	function searchQuery() {
		return String( state.search.q || '' ).replace( /\s+/g, ' ' ).trim();
	}

	function prefersReducedMotion() {
		return !! ( window.matchMedia && window.matchMedia( '(prefers-reduced-motion: reduce)' ).matches );
	}

	/**
	 * fold() with exactly one output character per input character, so a
	 * position found in the folded text is also a position in the original.
	 *
	 * @param {string} text Raw text.
	 * @return {string}
	 */
	function foldAligned( text ) {
		var whole = fold( text );
		if ( whole.length === text.length ) {
			return whole;
		}
		var out = '';
		for ( var i = 0; i < text.length; i++ ) {
			var f = fold( text.charAt( i ) );
			out += 1 === f.length ? f : text.charAt( i );
		}
		return out;
	}

	/**
	 * Visible text of stored lesson HTML, by the same rule as the server's
	 * TBT_Notes_Search::plain_text(): block ends and <br> are word breaks. The
	 * DOMParser document is inert — no scripts run and no images load.
	 *
	 * @param {string} html Sanitised lesson HTML.
	 * @return {string}
	 */
	function htmlPlainText( html ) {
		var doc = new DOMParser().parseFromString( '<!doctype html><body>' + ( html || '' ), 'text/html' );
		Array.prototype.forEach.call( doc.body.querySelectorAll( SEARCH_BLOCKS + ', br' ), function ( n ) {
			if ( 'BR' === n.nodeName ) {
				n.parentNode.replaceChild( doc.createTextNode( ' ' ), n );
			} else {
				n.appendChild( doc.createTextNode( ' ' ) );
			}
		} );
		return ( doc.body.textContent || '' ).replace( /\u00a0/g, ' ' ).replace( /\s+/g, ' ' ).trim();
	}

	/**
	 * Header + text of a lesson for This class, with its folded twin. The open
	 * lesson reads the live editor; the rest are cached on their exact body and
	 * header, so typing a query does not re-parse every lesson per keystroke.
	 *
	 * @param {Object} lesson Lesson from state.lessons.
	 * @return {{text: string, folded: string}}
	 */
	function lessonSearchText( lesson ) {
		var header = String( lesson.header || '' );
		if ( activeEditor && activeEditor.quill && activeEditor.lesson === lesson ) {
			var live = header + '  ' + activeEditor.quill.getText().replace( /\u00a0/g, ' ' ).replace( /\s+/g, ' ' ).trim();
			return { text: live, folded: foldAligned( live ), bodyStart: header.length + 2 };
		}
		var key = String( lesson.id );
		var body = String( lesson.body || '' );
		var cached = classTextCache[ key ];
		if ( cached && cached.body === body && cached.header === header ) {
			return cached;
		}
		var text = header + '  ' + htmlPlainText( body );
		cached = { body: body, header: header, text: text, folded: foldAligned( text ), bodyStart: header.length + 2 };
		classTextCache[ key ] = cached;
		return cached;
	}

	/**
	 * Count and snippet for a folded needle, or null. Same snippet rule as the
	 * server: about 48 characters before and 72 after, cut at a word. The header
	 * counts as a hit, but the snippet comes from the note text whenever that
	 * holds one, so a result does not repeat its own title.
	 */
	function findInText( entry, needle ) {
		if ( entry.folded.indexOf( needle ) < 0 ) {
			return null;
		}
		var count = 0;
		var at = 0;
		while ( ( at = entry.folded.indexOf( needle, at ) ) !== -1 ) {
			count++;
			at += needle.length;
		}
		var text = entry.text;
		var len = needle.length;
		var floor = entry.bodyStart || 0;
		var pos = entry.folded.indexOf( needle, floor );
		if ( pos < 0 ) {
			pos = entry.folded.indexOf( needle );
			floor = 0;
		}
		var start = pos - 48;
		var prefix = '';
		if ( start > floor ) {
			var sp = text.slice( start, pos ).indexOf( ' ' );
			if ( sp !== -1 ) {
				start += sp + 1;
			}
			prefix = '…';
		} else {
			start = floor;
		}
		var end = pos + len + 72;
		var suffix = '';
		if ( end < text.length ) {
			var sp2 = text.slice( pos + len, end ).lastIndexOf( ' ' );
			if ( sp2 !== -1 ) {
				end = pos + len + sp2;
			}
			suffix = '…';
		} else {
			end = text.length;
		}
		return {
			count: count,
			before: prefix + text.slice( start, pos ),
			match: text.slice( pos, pos + len ),
			after: text.slice( pos + len, end ) + suffix,
		};
	}

	/* ---- Editor handle */

	function setActiveEditor( lesson, editorEl, summaryPanel, syncFilter ) {
		var quill = window.Quill && window.Quill.find ? window.Quill.find( editorEl ) : null;
		if ( ! quill || ! quill.root ) {
			return;
		}
		activeEditor = {
			lesson: lesson,
			quill: quill,
			editorEl: editorEl,
			summaryPanel: summaryPanel,
			syncFilter: syncFilter,
		};
		// Keep the marks in step with typing, without moving the page.
		quill.on( 'text-change', function () {
			if ( ! activeEditor || activeEditor.quill !== quill || ! state.search.open || 'note' !== state.search.scope ) {
				return;
			}
			clearTimeout( noteTimer );
			noteTimer = setTimeout( function () {
				noteTimer = null;
				runNoteSearch( { scroll: false } );
			}, 150 );
		} );
	}

	/**
	 * Marks need the editor on screen, so a highlight filter gives way to the
	 * full note — the same three things a filter chip itself changes.
	 */
	function ensureFullNote() {
		var ed = activeEditor;
		if ( ! ed || 'full' === ( state.highlightFilter || 'full' ) ) {
			return;
		}
		state.highlightFilter = 'full';
		if ( ed.syncFilter ) {
			ed.syncFilter();
		}
		applyTeacherFilter( ed.lesson, ed.editorEl, ed.summaryPanel );
	}

	/* ---- This note */

	/**
	 * Every hit in the open editor as a Range. Each block is folded into one
	 * string with a map back to (text node, offset), so a hit may cross the
	 * highlight <span>s inside a paragraph but never a paragraph break.
	 *
	 * @param {string} needle Folded query.
	 * @return {Range[]}
	 */
	function collectNoteHits( needle ) {
		var hits = [];
		if ( ! needle || ! activeEditor || ! activeEditor.quill ) {
			return hits;
		}
		var blocks = activeEditor.quill.root.querySelectorAll( SEARCH_BLOCKS );
		Array.prototype.forEach.call( blocks, function ( block ) {
			var folded = '';
			var nodes = [];
			var offsets = [];
			var walker = document.createTreeWalker( block, NodeFilter.SHOW_TEXT, null );
			var node;
			while ( ( node = walker.nextNode() ) ) {
				// Quill's list markers and other UI live in .ql-ui, not in the note.
				if ( node.parentNode && node.parentNode.closest && node.parentNode.closest( '.ql-ui' ) ) {
					continue;
				}
				var data = node.data;
				for ( var i = 0; i < data.length; i++ ) {
					var ch = data.charAt( i );
					var f = /\s/.test( ch ) ? ' ' : fold( ch );
					for ( var k = 0; k < f.length; k++ ) {
						folded += f.charAt( k );
						nodes.push( node );
						offsets.push( i );
					}
				}
			}
			var at = 0;
			var pos;
			while ( ( pos = folded.indexOf( needle, at ) ) !== -1 ) {
				var last = pos + needle.length - 1;
				var range = document.createRange();
				range.setStart( nodes[ pos ], offsets[ pos ] );
				range.setEnd( nodes[ last ], offsets[ last ] + 1 );
				hits.push( range );
				at = pos + needle.length;
			}
		} );
		return hits;
	}

	function paintNoteHits() {
		if ( ! hasHighlightApi ) {
			return;
		}
		var others = new window.Highlight();
		var current = new window.Highlight();
		noteHits.forEach( function ( range, i ) {
			( i === state.search.current ? current : others ).add( range );
		} );
		CSS.highlights.set( 'tbt-notes-search', others );
		CSS.highlights.set( 'tbt-notes-search-current', current );
	}

	function clearSearchMarks() {
		noteHits = [];
		if ( hasHighlightApi ) {
			CSS.highlights.delete( 'tbt-notes-search' );
			CSS.highlights.delete( 'tbt-notes-search-current' );
		}
	}

	/**
	 * Bottom edge of what will be pinned over the note once the page scrolls:
	 * whatever is fixed above the workspace, the strip (with the row) and the
	 * editor toolbar. Measured from the elements, pinned or not, so a jump from
	 * the top of the page still lands below the strip that pins on the way.
	 */
	function searchStickyBottom() {
		var top = parseFloat( window.getComputedStyle( document.documentElement ).getPropertyValue( '--tbtn-offset-top' ) ) || 0;
		var bar = searchUi && searchUi.topbar;
		var toolbar = activeEditor ? activeEditor.editorEl.parentNode.querySelector( '.ql-toolbar' ) : null;
		if ( ! toolbar ) {
			toolbar = document.querySelector( '.tbt-notes-sticky-host .ql-toolbar' );
		}
		return top + ( bar ? bar.offsetHeight : 0 ) + ( toolbar ? toolbar.offsetHeight : 0 );
	}

	function scrollToHit( range ) {
		var rect = range.getBoundingClientRect();
		var top = searchStickyBottom() + 16;
		var bottom = window.innerHeight;
		if ( rect.top >= top && rect.bottom <= bottom ) {
			return;
		}
		window.scrollBy( {
			top: rect.top - ( top + ( bottom - top ) / 3 ),
			behavior: prefersReducedMotion() ? 'auto' : 'smooth',
		} );
	}

	/**
	 * @param {Object} opts first: start from the first hit; scroll: bring the
	 *                      current hit into view.
	 */
	function runNoteSearch( opts ) {
		opts = opts || {};
		clearTimeout( noteTimer );
		noteTimer = null;
		var needle = fold( searchQuery() );
		if ( needle ) {
			ensureFullNote();
		}
		var hits = collectNoteHits( needle );
		clearSearchMarks();
		noteHits = hits;
		if ( opts.first || state.search.current < 0 ) {
			state.search.current = 0;
		}
		if ( state.search.current >= hits.length ) {
			state.search.current = hits.length ? hits.length - 1 : 0;
		}
		paintNoteHits();
		updateSearchCount();
		if ( opts.scroll && hits.length ) {
			scrollToHit( hits[ state.search.current ] );
		}
	}

	function stepNote( delta ) {
		if ( null !== noteTimer ) {
			// A query still settling: land on its first hit rather than step.
			runNoteSearch( { first: true, scroll: true } );
			return;
		}
		var n = noteHits.length;
		if ( ! n ) {
			return;
		}
		state.search.current = ( state.search.current + delta + n ) % n;
		paintNoteHits();
		updateSearchCount();
		scrollToHit( noteHits[ state.search.current ] );
	}

	/* ---- This class */

	function runClassSearch() {
		clearTimeout( classTimer );
		classTimer = null;
		var needle = fold( searchQuery() );
		if ( ! needle ) {
			setSearchView( null );
			return;
		}
		var cls = state.currentClass;
		var classId = cls ? ( parseInt( cls.id, 10 ) || 0 ) : 0;
		var items = [];
		var matches = 0;
		state.lessons.forEach( function ( lesson ) {
			var found = findInText( lessonSearchText( lesson ), needle );
			if ( ! found ) {
				return;
			}
			matches += found.count;
			items.push( {
				classId: classId,
				classTitle: cls ? cls.title : '',
				lessonId: parseInt( lesson.id, 10 ) || 0,
				title: lessonTitlePart( lesson ),
				count: found.count,
				snippet: found,
			} );
		} );
		setSearchView( { scope: 'class', items: items, matches: matches, truncated: false } );
	}

	/* ---- All classes */

	function runAllSearch() {
		clearTimeout( allTimer );
		allTimer = null;
		allSeq++;
		var q = searchQuery();
		if ( ! q ) {
			setSearchView( null );
			return;
		}
		if ( fold( q ).length < 2 ) {
			setSearchView( { message: t( 'searchTooShort', 'Type at least 2 letters.' ) } );
			return;
		}
		if ( allCache && allCache.q === q ) {
			setSearchView( allResultsView( allCache.data ) );
			return;
		}
		setSearchView( { message: t( 'searching', 'Searching…' ) } );
		var seq = allSeq;
		allTimer = setTimeout( function () {
			allTimer = null;
			var sep = String( cfg.restUrl || '' ).indexOf( '?' ) === -1 ? '?' : '&';
			api( 'GET', 'search' + sep + 'q=' + encodeURIComponent( q ) ).then( function ( data ) {
				if ( seq !== allSeq ) {
					return;
				}
				allCache = { q: q, data: data || {} };
				setSearchView( allResultsView( allCache.data ) );
			} ).catch( function () {
				if ( seq !== allSeq ) {
					return;
				}
				setSearchView( { message: t( 'searchError', 'Search is unavailable right now.' ) } );
			} );
		}, 300 );
	}

	/**
	 * Server hits grouped by class: the open class first, the rest in order of
	 * their most recent hit (the server already returns hits newest first).
	 */
	function allResultsView( data ) {
		var hits = Array.isArray( data.hits ) ? data.hits : [];
		var openId = state.currentClass ? ( parseInt( state.currentClass.id, 10 ) || 0 ) : 0;
		var groups = [];
		var byId = {};
		var matches = 0;
		hits.forEach( function ( hit ) {
			var classId = parseInt( hit.class_id, 10 ) || 0;
			if ( ! byId[ classId ] ) {
				byId[ classId ] = { classId: classId, title: String( hit.class_title || t( 'untitledClass', 'Untitled class' ) ), items: [] };
				if ( classId === openId ) {
					groups.unshift( byId[ classId ] );
				} else {
					groups.push( byId[ classId ] );
				}
			}
			var count = parseInt( hit.count, 10 ) || 1;
			matches += count;
			byId[ classId ].items.push( {
				classId: classId,
				lessonId: parseInt( hit.lesson_id, 10 ) || 0,
				title: lessonTitlePart( { header: hit.header, created_at: hit.created_at } ),
				count: count,
				snippet: hit.snippet || {},
			} );
		} );
		return { scope: 'all', groups: groups, notes: hits.length, matches: matches, truncated: !! data.truncated };
	}

	/* ---- Results dropdown */

	function plural( n, many, manyFallback, one, oneFallback ) {
		return 1 === n ? fmt( t( one, oneFallback ), [ n ] ) : fmt( t( many, manyFallback ), [ n ] );
	}

	function notesLabel( n, more ) {
		var label = plural( n, 'notesCount', '%1$d notes', 'notesCountOne', '%1$d note' );
		return more ? label.replace( String( n ), n + '+' ) : label;
	}

	function setSearchView( view ) {
		searchView = view;
		renderSearchDropdown();
		updateSearchCount();
	}

	function searchHitButton( item ) {
		var b = el( 'button', 'tbt-notes-search-hit' );
		b.type = 'button';
		var head = el( 'span', 'tbt-notes-search-hit__head' );
		head.appendChild( el( 'span', 'tbt-notes-search-hit__title', item.title ) );
		var openId = state.currentClass ? ( parseInt( state.currentClass.id, 10 ) || 0 ) : 0;
		if ( item.classId === openId && state.currentLesson && ( parseInt( state.currentLesson.id, 10 ) || 0 ) === item.lessonId ) {
			head.appendChild( el( 'span', 'tbt-notes-search-hit__now', '· ' + t( 'openNow', 'open now' ) ) );
		}
		head.appendChild( el( 'span', 'tbt-notes-search-hit__count', item.count + '×' ) );
		b.appendChild( head );
		var snip = el( 'span', 'tbt-notes-search-hit__snippet' );
		snip.appendChild( document.createTextNode( String( item.snippet.before || '' ) ) );
		snip.appendChild( el( 'b', null, String( item.snippet.match || '' ) ) );
		snip.appendChild( document.createTextNode( String( item.snippet.after || '' ) ) );
		b.appendChild( snip );
		b.addEventListener( 'click', function () {
			openSearchResult( item.classId, item.lessonId );
		} );
		b.addEventListener( 'keydown', onSearchHitKeydown );
		return b;
	}

	function searchHitList( items ) {
		var list = el( 'ul', 'tbt-notes-search-results__list' );
		items.forEach( function ( item ) {
			var li = el( 'li' );
			li.appendChild( searchHitButton( item ) );
			list.appendChild( li );
		} );
		return list;
	}

	function renderSearchDropdown() {
		if ( ! searchUi || ! searchUi.dropdown ) {
			return;
		}
		var box = searchUi.dropdown;
		clear( box );
		var view = searchView;
		var show = !! view && 'note' !== state.search.scope && !! searchQuery() && ! dropdownDismissed;
		box.hidden = ! show;
		if ( ! show ) {
			return;
		}
		if ( view.message ) {
			box.appendChild( el( 'p', 'tbt-notes-search-results__msg', view.message ) );
			return;
		}
		var q = searchQuery();
		var notes = 'class' === view.scope ? view.items.length : view.notes;
		if ( ! notes ) {
			box.appendChild( el( 'p', 'tbt-notes-search-results__msg', 'class' === view.scope
				? fmt( t( 'searchNoneClass', 'No notes in this class match “%1$s”.' ), [ q ] )
				: fmt( t( 'searchNoneAll', 'No notes match “%1$s”.' ), [ q ] ) ) );
			return;
		}
		var meta = fmt( t( 'matchesIn', '%1$s in %2$s' ), [
			plural( view.matches, 'matchesCount', '%1$d matches', 'matchesCountOne', '%1$d match' ),
			notesLabel( notes, view.truncated ),
		] );
		if ( 'all' === view.scope && view.groups.length > 1 ) {
			meta += ' ' + fmt( t( 'acrossClasses', 'across %1$d classes' ), [ view.groups.length ] );
		}
		box.appendChild( el( 'p', 'tbt-notes-search-results__meta', meta ) );

		if ( 'class' === view.scope ) {
			box.appendChild( searchHitList( view.items.slice( 0, SEARCH_MAX_RESULTS ) ) );
			if ( view.items.length > SEARCH_MAX_RESULTS ) {
				box.appendChild( el( 'p', 'tbt-notes-search-results__more',
					fmt( t( 'showingOf', 'Showing %1$d of %2$d notes' ), [ SEARCH_MAX_RESULTS, view.items.length ] ) ) );
			}
			return;
		}
		view.groups.forEach( function ( group ) {
			var section = el( 'div', 'tbt-notes-search-group' );
			var head = el( 'div', 'tbt-notes-search-group__head' );
			head.appendChild( el( 'span', 'tbt-notes-search-group__title', group.title ) );
			head.appendChild( el( 'span', 'tbt-notes-search-group__count', notesLabel( group.items.length, false ) ) );
			section.appendChild( head );
			section.appendChild( searchHitList( group.items ) );
			box.appendChild( section );
		} );
	}

	function searchHitButtons() {
		return searchUi && searchUi.dropdown && ! searchUi.dropdown.hidden
			? Array.prototype.slice.call( searchUi.dropdown.querySelectorAll( '.tbt-notes-search-hit' ) )
			: [];
	}

	function onSearchHitKeydown( e ) {
		if ( 'ArrowDown' !== e.key && 'ArrowUp' !== e.key ) {
			return;
		}
		e.preventDefault();
		var all = searchHitButtons();
		var i = all.indexOf( e.currentTarget );
		if ( 'ArrowUp' === e.key ) {
			if ( i <= 0 ) {
				searchUi.input.focus();
			} else {
				all[ i - 1 ].focus();
			}
		} else if ( i < all.length - 1 ) {
			all[ i + 1 ].focus();
		}
	}

	/**
	 * Open a hit: the note scope takes over and the next render that shows the
	 * lesson's editor lands on its first hit (see searchAfterRender).
	 */
	function openSearchResult( classId, lessonId ) {
		state.search.scope = 'note';
		state.search.current = 0;
		dropdownDismissed = false;
		var cls = state.currentClass;
		if ( cls && ( parseInt( cls.id, 10 ) || 0 ) === classId ) {
			var lesson = null;
			state.lessons.forEach( function ( l ) {
				if ( ( parseInt( l.id, 10 ) || 0 ) === lessonId ) {
					lesson = l;
				}
			} );
			if ( ! lesson ) {
				return;
			}
			if ( state.currentLesson && state.currentLesson.id === lesson.id ) {
				// Already open: selectLesson() would do nothing, so land in place.
				syncSearchRow();
				runNoteSearch( { first: true, scroll: true } );
				if ( searchUi && searchUi.input ) {
					searchUi.input.focus();
				}
				return;
			}
			state.search.jump = true;
			selectLesson( lesson );
			return;
		}
		var target = null;
		( state.classes || [] ).forEach( function ( c ) {
			if ( ( parseInt( c.id, 10 ) || 0 ) === classId ) {
				target = c;
			}
		} );
		if ( ! target ) {
			return;
		}
		state.search.jump = true;
		// openClass() does not flush on its own: its other callers leave the
		// class view first, which already has.
		flushActiveSaver();
		openClass( target, lessonId );
	}

	/* ---- Row */

	function updateSearchCount() {
		if ( ! searchUi || ! searchUi.count ) {
			return;
		}
		var text = '';
		if ( 'note' === state.search.scope ) {
			if ( searchQuery() ) {
				text = noteHits.length
					? fmt( t( 'matchOf', '%1$d of %2$d' ), [ state.search.current + 1, noteHits.length ] )
					: t( 'noMatches', 'No matches' );
			}
		} else if ( searchView && ! searchView.message && searchQuery() ) {
			text = notesLabel( 'class' === searchView.scope ? searchView.items.length : searchView.notes, searchView.truncated );
		}
		searchUi.count.textContent = text;
		var few = noteHits.length < 2;
		searchUi.prev.disabled = few;
		searchUi.next.disabled = few;
	}

	function syncSearchRow() {
		if ( ! searchUi || ! searchUi.row ) {
			return;
		}
		searchUi.radios.forEach( function ( r ) {
			var on = r.getAttribute( 'data-scope' ) === state.search.scope;
			r.setAttribute( 'aria-checked', on ? 'true' : 'false' );
			r.tabIndex = on ? 0 : -1;
		} );
		var noteScope = 'note' === state.search.scope;
		searchUi.prev.hidden = ! noteScope;
		searchUi.next.hidden = ! noteScope;
		searchUi.clearBtn.hidden = ! state.search.q;
		if ( noteScope ) {
			searchView = null;
		}
		renderSearchDropdown();
		updateSearchCount();
	}

	function runSearchForScope( opts ) {
		if ( 'note' === state.search.scope ) {
			runNoteSearch( opts );
		} else if ( 'class' === state.search.scope ) {
			runClassSearch();
		} else {
			runAllSearch();
		}
	}

	function setSearchScope( scope ) {
		if ( scope === state.search.scope ) {
			return;
		}
		state.search.scope = scope;
		dropdownDismissed = false;
		if ( 'note' !== scope ) {
			clearTimeout( noteTimer );
			noteTimer = null;
			clearSearchMarks();
		}
		syncSearchRow();
		runSearchForScope( { scroll: true } );
	}

	function onSearchInput() {
		state.search.q = searchUi.input.value;
		searchUi.clearBtn.hidden = ! state.search.q;
		dropdownDismissed = false;
		if ( 'note' === state.search.scope ) {
			clearTimeout( noteTimer );
			noteTimer = setTimeout( function () {
				noteTimer = null;
				runNoteSearch( { first: true, scroll: true } );
			}, 150 );
		} else if ( 'class' === state.search.scope ) {
			clearTimeout( classTimer );
			classTimer = setTimeout( runClassSearch, 150 );
		} else {
			runAllSearch();
		}
	}

	function onSearchInputKeydown( e ) {
		if ( 'Enter' === e.key ) {
			e.preventDefault();
			if ( 'note' === state.search.scope ) {
				stepNote( e.shiftKey ? -1 : 1 );
				return;
			}
			if ( null !== classTimer ) {
				runClassSearch();
			}
			var first = searchHitButtons()[ 0 ];
			if ( first ) {
				first.click();
			}
		} else if ( 'ArrowDown' === e.key ) {
			var hits = searchHitButtons();
			if ( hits.length ) {
				e.preventDefault();
				hits[ 0 ].focus();
			}
		}
	}

	function buildSearchRow() {
		var row = el( 'div', 'tbt-notes-search-row' );
		row.id = SEARCH_ROW_ID;
		row.setAttribute( 'role', 'search' );

		var field = el( 'div', 'tbt-notes-search-field' );
		var glass = icon( 'search' );
		if ( glass ) {
			glass.setAttribute( 'class', 'tbt-notes-search-field__icon' );
			field.appendChild( glass );
		}
		var input = el( 'input', 'tbt-notes-search-input' );
		input.type = 'search';
		input.id = SEARCH_INPUT_ID;
		input.placeholder = t( 'searchPh', 'Search…' );
		input.setAttribute( 'aria-label', t( 'searchNotes', 'Search notes' ) );
		input.setAttribute( 'aria-controls', SEARCH_RESULTS_ID );
		input.autocomplete = 'off';
		input.spellcheck = false;
		input.maxLength = 100;
		input.value = state.search.q;
		input.addEventListener( 'input', onSearchInput );
		input.addEventListener( 'keydown', onSearchInputKeydown );
		input.addEventListener( 'focus', function () {
			if ( dropdownDismissed ) {
				dropdownDismissed = false;
				renderSearchDropdown();
			}
		} );
		field.appendChild( input );
		var clearBtn = iconButton( '✕', t( 'searchClear', 'Clear search' ), function () {
			input.value = '';
			onSearchInput();
			input.focus();
		}, 'close' );
		clearBtn.classList.add( 'tbt-notes-search-clear' );
		field.appendChild( clearBtn );
		row.appendChild( field );

		var group = el( 'div', 'tbt-notes-search-scope' );
		group.setAttribute( 'role', 'radiogroup' );
		group.setAttribute( 'aria-label', t( 'scopeLabel', 'Where to search' ) );
		var radios = [];
		[
			[ 'note', t( 'scopeNote', 'This note' ) ],
			[ 'class', t( 'scopeClass', 'This class' ) ],
			[ 'all', t( 'scopeAll', 'All classes' ) ],
		].forEach( function ( def ) {
			var r = el( 'button', 'tbt-notes-search-scope__chip', def[ 1 ] );
			r.type = 'button';
			r.setAttribute( 'role', 'radio' );
			r.setAttribute( 'data-scope', def[ 0 ] );
			r.addEventListener( 'click', function () {
				setSearchScope( def[ 0 ] );
			} );
			r.addEventListener( 'keydown', function ( e ) {
				var step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[ e.key ];
				if ( ! step ) {
					return;
				}
				e.preventDefault();
				var next = radios[ ( radios.indexOf( r ) + step + radios.length ) % radios.length ];
				setSearchScope( next.getAttribute( 'data-scope' ) );
				next.focus();
			} );
			radios.push( r );
			group.appendChild( r );
		} );
		row.appendChild( group );

		var controls = el( 'div', 'tbt-notes-search-controls' );
		var count = el( 'span', 'tbt-notes-search-count' );
		count.setAttribute( 'aria-live', 'polite' );
		controls.appendChild( count );
		var prev = iconButton( '↑', t( 'searchPrev', 'Previous match' ), function () {
			stepNote( -1 );
		}, 'chevronUp' );
		var next = iconButton( '↓', t( 'searchNext', 'Next match' ), function () {
			stepNote( 1 );
		}, 'chevronDown' );
		controls.appendChild( prev );
		controls.appendChild( next );
		controls.appendChild( iconButton( '✕', t( 'searchClose', 'Close search' ), function () {
			closeSearch( true );
		}, 'close' ) );
		row.appendChild( controls );

		var dropdown = el( 'div', 'tbt-notes-search-results' );
		dropdown.id = SEARCH_RESULTS_ID;
		dropdown.hidden = true;
		row.appendChild( dropdown );

		// Esc anywhere in the row — field, scope, results — closes search.
		// preventDefault also stops a type="search" field clearing itself.
		row.addEventListener( 'keydown', function ( e ) {
			if ( 'Escape' === e.key ) {
				e.preventDefault();
				e.stopPropagation();
				closeSearch( true );
			}
		} );

		searchUi = searchUi || {};
		searchUi.row = row;
		searchUi.input = input;
		searchUi.clearBtn = clearBtn;
		searchUi.radios = radios;
		searchUi.count = count;
		searchUi.prev = prev;
		searchUi.next = next;
		searchUi.dropdown = dropdown;
		bindSearchOutsideClick();
		syncSearchRow();
		return row;
	}

	/* ---- Open / close */

	/**
	 * Text the teacher has selected in the editor, if it makes a sensible query:
	 * 1–80 characters on one line.
	 */
	function editorSelectionText() {
		var sel = window.getSelection ? window.getSelection() : null;
		if ( ! sel || sel.isCollapsed || ! sel.anchorNode ) {
			return '';
		}
		var anchor = 1 === sel.anchorNode.nodeType ? sel.anchorNode : sel.anchorNode.parentNode;
		if ( ! anchor || ! anchor.closest || ! anchor.closest( '.ql-editor' ) ) {
			return '';
		}
		var text = String( sel.toString() );
		if ( /[\r\n]/.test( text.trim() ) ) {
			return '';
		}
		text = text.trim();
		return text.length >= 1 && text.length <= 80 ? text : '';
	}

	function setupSearchButton( b ) {
		searchUi.button = b;
		b.classList.add( 'tbt-notes-search-toggle' );
		b.setAttribute( 'aria-pressed', state.search.open ? 'true' : 'false' );
		b.setAttribute( 'aria-controls', SEARCH_ROW_ID );
		// Read the selection before the click moves focus off the editor.
		b.addEventListener( 'pointerdown', function () {
			searchPrefill = editorSelectionText();
		} );
	}

	function toggleSearch() {
		var prefill = null !== searchPrefill ? searchPrefill : editorSelectionText();
		searchPrefill = null;
		if ( state.search.open ) {
			closeSearch( true );
		} else {
			openSearch( prefill );
		}
	}

	function openSearch( prefill ) {
		if ( ! searchUi || ! searchUi.topbar ) {
			return;
		}
		if ( prefill ) {
			state.search.q = prefill;
			state.search.current = 0;
		}
		state.search.open = true;
		dropdownDismissed = false;
		searchUi.topbar.appendChild( buildSearchRow() );
		searchUi.button.setAttribute( 'aria-pressed', 'true' );
		if ( pageSticky ) {
			pageSticky.update();
		}
		searchUi.input.focus();
		searchUi.input.select();
		runSearchForScope( { first: !! prefill, scroll: true } );
	}

	function stopSearchWork() {
		clearTimeout( noteTimer );
		clearTimeout( classTimer );
		clearTimeout( allTimer );
		noteTimer = null;
		classTimer = null;
		allTimer = null;
		allSeq++;
		clearSearchMarks();
		searchView = null;
	}

	function closeSearch( focusButton ) {
		state.search.open = false;
		state.search.jump = false;
		stopSearchWork();
		if ( ! searchUi ) {
			return;
		}
		if ( searchUi.row && searchUi.row.parentNode ) {
			searchUi.row.parentNode.removeChild( searchUi.row );
		}
		searchUi = { topbar: searchUi.topbar, button: searchUi.button };
		if ( searchUi.button ) {
			searchUi.button.setAttribute( 'aria-pressed', 'false' );
		}
		if ( pageSticky ) {
			pageSticky.update();
		}
		if ( focusButton && searchUi.button ) {
			searchUi.button.focus();
		}
	}

	function bindSearchOutsideClick() {
		if ( searchOutsideBound ) {
			return;
		}
		searchOutsideBound = true;
		// A click outside the row folds the results away; query and scope stay.
		document.addEventListener( 'pointerdown', function ( e ) {
			if ( ! searchUi || ! searchUi.dropdown || searchUi.dropdown.hidden ) {
				return;
			}
			if ( searchUi.row.contains( e.target ) || ( searchUi.button && searchUi.button.contains( e.target ) ) ) {
				return;
			}
			dropdownDismissed = true;
			searchUi.dropdown.hidden = true;
		} );
	}

	/* ---- render() hooks */

	function captureSearchFocus() {
		var a = document.activeElement;
		if ( a && SEARCH_INPUT_ID === a.id ) {
			return { start: a.selectionStart, end: a.selectionEnd };
		}
		return null;
	}

	// Before a render: the ranges, the editor and the row are about to go.
	function resetSearchView() {
		stopSearchWork();
		activeEditor = null;
		searchUi = null;
	}

	/**
	 * After a render: put the caret back if the field had it, then re-run the
	 * open scope against the new DOM. A pending jump lands on the first hit once
	 * the lesson's editor is on screen — for openClass() that is the render after
	 * the lessons arrive, so a render still loading keeps the jump waiting.
	 */
	function searchAfterRender( focus ) {
		if ( ! searchUi || ! searchUi.row || ! searchUi.row.isConnected ) {
			if ( 'class' !== state.view ) {
				state.search.jump = false;
			}
			return;
		}
		if ( focus ) {
			searchUi.input.focus();
			try {
				searchUi.input.setSelectionRange( focus.start, focus.end );
			} catch ( e ) {
				// Not every input type supports a selection; the caret simply stays.
			}
		}
		if ( 'note' !== state.search.scope ) {
			runSearchForScope();
			return;
		}
		if ( ! state.search.jump ) {
			runNoteSearch( { scroll: false } );
			return;
		}
		if ( state.loadingLessons ) {
			return;
		}
		// The jump stays pending until a frame lands it: if another render comes
		// first, this frame stands down and that render's frame takes over.
		var ui = searchUi;
		window.requestAnimationFrame( function () {
			if ( ui !== searchUi || ! state.search.jump ) {
				return;
			}
			state.search.jump = false;
			runNoteSearch( { first: true, scroll: true } );
			ui.input.focus();
		} );
	}

	/* --------------------------------------------------------------- Autosave */

	function createSaver( lesson, indicator ) {
		var dirty = {};
		var inFlight = false;
		var timer = null;
		var retry = 0;
		var blockedMessage = '';

		function setStatus( s ) {
			indicator.className = 'tbt-notes-saveind';
			if ( s === 'saving' ) {
				indicator.classList.add( 'is-saving' );
				indicator.textContent = t( 'saving', 'Saving…' );
			} else if ( s === 'saved' ) {
				indicator.classList.add( 'is-saved' );
				indicator.textContent = t( 'saved', 'All changes saved' );
			} else if ( s === 'error' ) {
				indicator.classList.add( 'is-error' );
				indicator.textContent = t( 'saveError', 'Save failed — retrying…' );
			} else if ( s === 'blocked' ) {
				indicator.classList.add( 'is-blocked' );
				indicator.textContent = blockedMessage || t( 'saveBlocked', 'Not saved' );
			}
		}

		function hasDirty() {
			for ( var k in dirty ) {
				if ( Object.prototype.hasOwnProperty.call( dirty, k ) ) {
					return true;
				}
			}
			return false;
		}

		function run() {
			if ( inFlight || ! hasDirty() ) {
				return;
			}
			var fields = dirty;
			dirty = {};
			inFlight = true;
			setStatus( 'saving' );
			api( 'PATCH', 'lessons/' + lesson.id, fields ).then( function () {
				inFlight = false;
				retry = 0;
				if ( hasDirty() ) {
					schedule( 250 );
				} else {
					setStatus( 'saved' );
				}
			} ).catch( function ( err ) {
				inFlight = false;

				var status = err && err.status;

				// 4xx is a permanent rejection: the same payload will never be accepted.
				// Do not requeue and do not retry — surface the reason instead, and leave
				// the editor content alone so the teacher can fix it.
				if ( status >= 400 && status < 500 ) {
					blockedMessage = ( err && err.message ) || '';
					clearTimeout( timer );
					setStatus( 'blocked' );
					return;
				}

				// 5xx / network: transient. Requeue and back off as before.
				for ( var k in fields ) {
					if ( Object.prototype.hasOwnProperty.call( fields, k ) && ! ( k in dirty ) ) {
						dirty[ k ] = fields[ k ];
					}
				}
				retry++;
				setStatus( 'error' );
				var backoff = Math.min( 1000 * Math.pow( 2, retry ), 15000 );
				clearTimeout( timer );
				timer = setTimeout( run, backoff );
			} );
		}

		function schedule( delay ) {
			blockedMessage = '';
			clearTimeout( timer );
			setStatus( 'saving' );
			timer = setTimeout( run, delay == null ? 700 : delay );
		}

		return {
			queue: function ( fields ) {
				for ( var k in fields ) {
					if ( Object.prototype.hasOwnProperty.call( fields, k ) ) {
						dirty[ k ] = fields[ k ];
					}
				}
				schedule();
			},
			flush: function () {
				clearTimeout( timer );
				run();
			},
			isPending: function () {
				return inFlight || hasDirty();
			},
		};
	}

	function flushActiveSaver() {
		if ( activeSaver && activeSaver.isPending() ) {
			activeSaver.flush();
		}
		activeSaver = null;
	}

	/* ----------------------------------------------------------------- Events */

	var classFilterShortcutBound = false;

	/**
	 * Page Mode: "/" jumps to the class-list search, as it does in the other TBT
	 * tools. It stands aside for anything already taking typed input — a field,
	 * Quill's contentEditable editor — and for an open modal, and does nothing
	 * unless the class list is actually on screen.
	 */
	function bindClassFilterShortcut() {
		if ( classFilterShortcutBound || ! isPageMode ) {
			return;
		}
		classFilterShortcutBound = true;

		document.addEventListener( 'keydown', function ( e ) {
			if ( '/' !== e.key || e.ctrlKey || e.metaKey || e.altKey ) {
				return;
			}
			if ( 'root' !== state.view ) {
				return;
			}
			var active = document.activeElement;
			if ( active && ( active.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test( active.tagName ) ) ) {
				return;
			}
			if ( document.querySelector( '[aria-modal="true"]' ) ) {
				return;
			}
			var input = document.getElementById( 'tbt-notes-classfilter' );
			// offsetParent is null for a field that is hidden or not laid out.
			if ( ! input || null === input.offsetParent ) {
				return;
			}
			e.preventDefault();
			input.focus();
		} );
	}

	if ( isPageMode ) {
		// The workspace is rendered inline and is always "open": mark it open and
		// bootstrap immediately. No launcher, overlay, scroll-lock, Escape handler
		// or focus trap — the browser window scrolls normally.
		root.classList.add( 'is-open' );
		panel.setAttribute( 'aria-hidden', 'false' );
		// Bound before the first render so render() can hand it the new DOM.
		pageSticky = initPageStickyHeader();
		bindClassFilterShortcut();
		bootstrap();
	} else {
		// The launcher is a plain link to the Page Mode workspace; let the browser
		// handle navigation. Other triggers below still open the in-page overlay.

		document.addEventListener( 'click', function ( e ) {
			if ( ! e.target || ! e.target.closest ) {
				return;
			}
			var trigger = e.target.closest( '[data-tbt-notes-open], .tbt-notes-trigger, a[href$="#tbt-notes"]' );
			if ( ! trigger || trigger.id === 'tbt-notes-launcher' ) {
				return;
			}
			e.preventDefault();
			if ( root.classList.contains( 'is-open' ) ) {
				closePanel();
			} else {
				openPanel( trigger );
			}
		} );

		if ( overlay ) {
			overlay.addEventListener( 'click', closePanel );
		}
	}

	window.addEventListener( 'beforeunload', function () {
		unloading = true;
		if ( activeSaver && activeSaver.isPending() ) {
			activeSaver.flush();
		}
	} );
}() );
