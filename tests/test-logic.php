<?php
/**
 * Standalone logic tests for TBT Notes.
 *
 * These cover the two things that must not regress: the body sanitiser's
 * normalisation (safe links + highlight-only classes + nbsp handling) and the
 * server-side visibility rule (a student sees only their own class).
 *
 * WordPress is not loaded here, so a few WP functions are stubbed. wp_kses is
 * stubbed as a pass-through: it is WordPress's own well-tested code, so these
 * tests focus on OUR logic. The allowlist itself is asserted separately to
 * prove dangerous tags are never permitted.
 *
 * Run: php tests/test-logic.php
 *
 * @package TBT_Notes
 */

error_reporting( E_ALL );

define( 'ABSPATH', __DIR__ . '/' );
define( 'TBT_NOTES_CAP', 'manage_tbt_notes' );

/* ----------------------------------------------------------- WP function stubs */

$GLOBALS['__cur_can']  = false;
$GLOBALS['__user_can'] = array();

function wp_unslash( $value ) {
	return is_string( $value ) ? stripslashes( $value ) : $value;
}

function sanitize_text_field( $str ) {
	$str = (string) $str;
	$str = wp_strip_all_tags_simple( $str );
	$str = preg_replace( '/[\r\n\t ]+/', ' ', $str );
	return trim( $str );
}

function wp_strip_all_tags_simple( $str ) {
	return trim( preg_replace( '/<[^>]*>/', '', $str ) );
}

/**
 * Stub the uploads location so the sanitiser can tell our own images from
 * external ones. Only the base URL matters for normalisation.
 */
function wp_upload_dir() {
	return array( 'baseurl' => 'https://example.com/wp-content/uploads' );
}

/**
 * Pass-through stub. Real WordPress wp_kses enforces the allowlist; we trust it
 * and instead assert the allowlist's contents directly (see test_allowlist).
 */
function wp_kses( $html, $allowed ) {
	$GLOBALS['__last_kses_allowed'] = $allowed;
	return $html;
}

/**
 * Cap-aware like user_can(): `true` grants every cap, an array grants the
 * listed cap slugs, anything else grants none.
 */
function current_user_can( $cap ) {
	$val = $GLOBALS['__cur_can'];
	if ( is_array( $val ) ) {
		return in_array( $cap, $val, true );
	}
	return ! empty( $val );
}

/**
 * Cap-aware stub: a user's value may be `true` (all caps) or an array of
 * specific cap slugs.
 */
function user_can( $user_id, $cap ) {
	$map = $GLOBALS['__user_can'];
	if ( ! isset( $map[ (int) $user_id ] ) ) {
		return false;
	}
	$val = $map[ (int) $user_id ];
	if ( true === $val ) {
		return true;
	}
	if ( is_array( $val ) ) {
		return in_array( $cap, $val, true );
	}
	return (bool) $val;
}

/**
 * Minimal i18n + error stubs used by the expression-card service. WordPress is
 * not loaded; these mimic just enough behaviour for our logic.
 */
function __( $text, $domain = 'default' ) {
	return $text;
}

function wp_strip_all_tags( $str ) {
	return trim( preg_replace( '/<[^>]*>/', '', (string) $str ) );
}

function absint( $value ) {
	return abs( (int) $value );
}

/**
 * Stand-in for esc_url_raw: the point under test is that a URL outside the
 * allowed protocols comes back empty, which is what real WordPress does.
 */
function esc_url_raw( $url ) {
	$url = trim( (string) $url );
	if ( '' === $url ) {
		return '';
	}
	return preg_match( '#^https?://#i', $url ) ? $url : '';
}

/**
 * Tiny WP_Error stand-in: stores a code + message so tests can assert on them.
 */
class WP_Error {
	public $code;
	public $message;
	public $data;
	public function __construct( $code = '', $message = '', $data = array() ) {
		$this->code    = $code;
		$this->message = $message;
		$this->data    = $data;
	}
	public function get_error_code() {
		return $this->code;
	}
	public function get_error_message() {
		return $this->message;
	}
}

function is_wp_error( $thing ) {
	return $thing instanceof WP_Error;
}

/**
 * Minimal hook/filter stubs so the "constant, then filter" config helpers can be
 * exercised. Filters are stored per hook and applied in registration order.
 */
$GLOBALS['__filters'] = array();

function add_filter( $hook, $cb, $priority = 10, $accepted_args = 1 ) {
	$GLOBALS['__filters'][ $hook ][] = $cb;
	return true;
}

function remove_all_filters( $hook ) {
	unset( $GLOBALS['__filters'][ $hook ] );
}

function apply_filters( $hook, $value ) {
	if ( ! empty( $GLOBALS['__filters'][ $hook ] ) ) {
		foreach ( $GLOBALS['__filters'][ $hook ] as $cb ) {
			$value = call_user_func( $cb, $value );
		}
	}
	return $value;
}

function __return_false() {
	return false;
}

function __return_true() {
	return true;
}

/**
 * In-memory stand-in for TBT_Notes_DB, covering only the lesson + expression-card
 * methods the service touches. Lets us exercise list/generate/delete logic
 * without a database.
 */
class TBT_Notes_DB {
	public static $lessons        = array();
	public static $cards          = array();
	public static $next_card_id   = 1;
	public static $pronunciations = array();
	public static $next_pron_id   = 1;

	public static function reset() {
		self::$lessons        = array();
		self::$cards          = array();
		self::$next_card_id   = 1;
		self::$pronunciations = array();
		self::$next_pron_id   = 1;
	}

	public static function set_lesson( $id, $header, $body ) {
		self::$lessons[ (int) $id ] = array(
			'id'     => (int) $id,
			'header' => (string) $header,
			'body'   => (string) $body,
		);
	}

	public static function get_lesson( $id ) {
		return isset( self::$lessons[ (int) $id ] ) ? self::$lessons[ (int) $id ] : null;
	}

	public static function get_expression_cards_for_lesson( $lesson_id ) {
		$out = array();
		foreach ( self::$cards as $c ) {
			if ( (int) $c['lesson_id'] === (int) $lesson_id ) {
				$out[] = $c;
			}
		}
		return $out;
	}

	public static function get_expression_card( $lesson_id, $hash ) {
		foreach ( self::$cards as $c ) {
			if ( (int) $c['lesson_id'] === (int) $lesson_id && $c['text_hash'] === $hash ) {
				return $c;
			}
		}
		return null;
	}

	public static function get_expression_card_by_id( $id ) {
		return isset( self::$cards[ (int) $id ] ) ? self::$cards[ (int) $id ] : null;
	}

	public static function insert_expression_card( array $data ) {
		$id   = self::$next_card_id++;
		$card = array(
			'id'                 => $id,
			'lesson_id'          => (int) $data['lesson_id'],
			'text_hash'          => (string) $data['text_hash'],
			'text'               => (string) $data['text'],
			'context'            => isset( $data['context'] ) ? (string) $data['context'] : '',
			'polish_translation' => (string) $data['polish_translation'],
			'example_sentence'   => (string) $data['example_sentence'],
			'level'              => isset( $data['level'] ) ? (string) $data['level'] : 'B1/B2',
			'status'             => isset( $data['status'] ) ? (string) $data['status'] : 'draft',
			'provider'           => isset( $data['provider'] ) ? (string) $data['provider'] : 'openai',
			'model'              => isset( $data['model'] ) ? (string) $data['model'] : '',
		);
		self::$cards[ $id ] = $card;
		return $id;
	}

	public static function update_expression_card( $id, array $fields ) {
		if ( ! isset( self::$cards[ (int) $id ] ) ) {
			return false;
		}
		foreach ( $fields as $k => $v ) {
			self::$cards[ (int) $id ][ $k ] = $v;
		}
		return true;
	}

	public static function delete_expression_cards_for_lesson( $lesson_id ) {
		foreach ( self::$cards as $id => $c ) {
			if ( (int) $c['lesson_id'] === (int) $lesson_id ) {
				unset( self::$cards[ $id ] );
			}
		}
	}

	public static function insert_pronunciation( array $data ) {
		$id  = self::$next_pron_id++;
		$rec = array(
			'id'        => $id,
			'lesson_id' => (int) $data['lesson_id'],
			'voice_id'  => (string) $data['voice_id'],
			'text_hash' => (string) $data['text_hash'],
			'text'      => (string) $data['text'],
			'audio_url' => (string) $data['audio_url'],
		);
		self::$pronunciations[ $id ] = $rec;
		return $id;
	}

	public static function get_pronunciations_for_lesson( $lesson_id ) {
		$out = array();
		foreach ( self::$pronunciations as $p ) {
			if ( (int) $p['lesson_id'] === (int) $lesson_id ) {
				$out[] = $p;
			}
		}
		return $out;
	}

	/* ---- Roster fixtures: classes and their membership ---- */

	public static $classes  = array();   // id => shaped class row
	public static $members  = array();   // class_id => int[] user IDs
	public static $joined   = array();   // class_id => [ user_id => created_at ]
	public static $clock    = 0;         // advances once per add_student_to_class()
	public static $activity = array();   // id => activity row
	public static $next_activity_id = 1;

	/**
	 * A class and its members. Members added here all joined at the same
	 * moment, so between two such classes the lower class_id is home.
	 */
	public static function set_class( $id, $teacher_id, array $student_ids = array() ) {
		self::$classes[ (int) $id ] = array(
			'id'         => (int) $id,
			'title'      => 'Class ' . (int) $id,
			'teacher_id' => (int) $teacher_id,
			'created_at' => '2026-01-01 00:00:00',
			'updated_at' => '2026-01-01 00:00:00',
		);
		self::$members[ (int) $id ] = array_map( 'intval', $student_ids );
		self::$joined[ (int) $id ]  = array();
		foreach ( self::$members[ (int) $id ] as $uid ) {
			self::$joined[ (int) $id ][ $uid ] = '2026-01-01 00:00:00';
		}
	}

	public static function reset_roster() {
		self::$classes          = array();
		self::$members          = array();
		self::$joined           = array();
		self::$clock            = 0;
		self::$activity         = array();
		self::$next_activity_id = 1;
	}

	/* ---- Membership: one row per student and class (DB 8) ---- */

	/** INSERT IGNORE: a second add changes nothing, join date included. */
	public static function add_student_to_class( $class_id, $user_id ) {
		$class_id = (int) $class_id;
		$user_id  = (int) $user_id;
		if ( $class_id <= 0 || $user_id <= 0 ) {
			return false;
		}
		if ( ! self::is_student_of_class( $class_id, $user_id ) ) {
			self::$clock++;
			self::$members[ $class_id ][]          = $user_id;
			self::$joined[ $class_id ][ $user_id ] = gmdate( 'Y-m-d H:i:s', strtotime( '2026-02-01 00:00:00' ) + self::$clock );
		}
		return self::is_student_of_class( $class_id, $user_id );
	}

	public static function remove_student_from_class( $class_id, $user_id ) {
		$class_id = (int) $class_id;
		$user_id  = (int) $user_id;
		if ( isset( self::$members[ $class_id ] ) ) {
			self::$members[ $class_id ] = array_values( array_diff( self::$members[ $class_id ], array( $user_id ) ) );
			unset( self::$joined[ $class_id ][ $user_id ] );
		}
		return true;
	}

	public static function delete_class( $class_id ) {
		unset( self::$classes[ (int) $class_id ], self::$members[ (int) $class_id ], self::$joined[ (int) $class_id ] );
		return true;
	}

	public static function is_student_of_class( $class_id, $user_id ) {
		return isset( self::$members[ (int) $class_id ] ) && in_array( (int) $user_id, self::$members[ (int) $class_id ], true );
	}

	/** ORDER BY created_at ASC, class_id ASC — home class first. */
	public static function get_class_ids_of_student( $user_id ) {
		$rows = array();
		foreach ( self::$members as $class_id => $ids ) {
			if ( in_array( (int) $user_id, $ids, true ) ) {
				$rows[] = array( self::$joined[ $class_id ][ (int) $user_id ] ?? '', (int) $class_id );
			}
		}
		usort(
			$rows,
			function ( $a, $b ) {
				return strcmp( $a[0], $b[0] ) ?: ( $a[1] - $b[1] );
			}
		);
		return array_map(
			function ( $row ) {
				return $row[1];
			},
			$rows
		);
	}

	public static function get_classes_for_student( $user_id ) {
		$out = array();
		foreach ( self::get_class_ids_of_student( $user_id ) as $class_id ) {
			if ( isset( self::$classes[ $class_id ] ) ) {
				$out[] = self::$classes[ $class_id ];
			}
		}
		return $out;
	}

	public static function get_class_id_of_student( $user_id ) {
		$ids = self::get_class_ids_of_student( $user_id );
		return $ids ? $ids[0] : 0;
	}

	/* ---- Activity: one row per completion, read by membership ---- */

	public static function insert_activity( array $row ) {
		$id                    = self::$next_activity_id++;
		self::$activity[ $id ] = array( 'id' => $id ) + $row;
		return $id;
	}

	/** Rows of the students now in this class, whatever class_id they carry. */
	public static function get_activity_for_class( $class_id, $since_id = 0, $since_time = '', $limit = 50 ) {
		$ids = self::get_student_ids_for_class( $class_id );
		$out = array();
		foreach ( array_reverse( self::$activity, true ) as $id => $row ) {
			if ( $id > (int) $since_id && in_array( (int) $row['user_id'], $ids, true ) ) {
				$out[] = $row;
			}
		}
		return array_slice( $out, 0, $limit );
	}

	public static function count_activity_today( $class_id ) {
		return count( self::get_activity_for_class( $class_id, 0, '', 200 ) );
	}

	public static function get_latest_activity_id( $class_id ) {
		$rows = self::get_activity_for_class( $class_id, 0, '', 1 );
		return $rows ? (int) $rows[0]['id'] : 0;
	}

	public static function get_class( $class_id ) {
		return isset( self::$classes[ (int) $class_id ] ) ? self::$classes[ (int) $class_id ] : null;
	}

	public static function get_all_classes() {
		return array_values( self::$classes );
	}

	/**
	 * Search prefilter stand-in. Emulates the lessons table's accent-insensitive
	 * collation (case and accents fold, ł does not) and LIKE's _ wildcard, and
	 * records each call so the class set sent to SQL can be asserted.
	 */
	public static $search_rows  = array();
	public static $search_calls = array();

	public static function search_lessons( array $class_ids, array $tokens, $limit = 200 ) {
		self::$search_calls[] = array( array_map( 'intval', $class_ids ), $tokens, $limit );
		$out = array();
		foreach ( self::$search_rows as $row ) {
			if ( ! in_array( (int) $row['class_id'], array_map( 'intval', $class_ids ), true ) ) {
				continue;
			}
			foreach ( $tokens as $token ) {
				$re  = '/' . str_replace( '_', '.', preg_quote( $token, '/' ) ) . '/u';
				$hit = false;
				foreach ( array( 'body', 'header' ) as $col ) {
					if ( preg_match( $re, mb_strtolower( remove_accents( $row[ $col ] ), 'UTF-8' ) ) ) {
						$hit = true;
					}
				}
				if ( ! $hit ) {
					continue 2;
				}
			}
			$out[] = $row;
			if ( count( $out ) >= $limit ) {
				break;
			}
		}
		return $out;
	}

	public static function get_classes_for_teacher( $teacher_id ) {
		$out = array();
		foreach ( self::$classes as $class ) {
			if ( (int) $class['teacher_id'] === (int) $teacher_id ) {
				$out[] = $class;
			}
		}
		return $out;
	}

	public static function get_student_ids_for_class( $class_id ) {
		return isset( self::$members[ (int) $class_id ] ) ? self::$members[ (int) $class_id ] : array();
	}

	public static function get_student_ids_for_classes( array $class_ids ) {
		$out = array();
		foreach ( $class_ids as $cid ) {
			foreach ( self::get_student_ids_for_class( $cid ) as $uid ) {
				$out[ $uid ] = $uid;
			}
		}
		return array_values( $out );
	}

	/** The home class: her earliest membership. */
	public static function get_class_for_student( $user_id ) {
		$id = self::get_class_id_of_student( $user_id );
		return $id ? self::get_class( $id ) : null;
	}
}

/**
 * Stand-in for the WordPress user store, so the roster can be shaped without a
 * database. Only the fields the resolver asks for.
 */
$GLOBALS['__users']       = array();  // user_id => display_name
$GLOBALS['__current_user'] = 0;

function get_current_user_id() {
	return (int) $GLOBALS['__current_user'];
}

function get_users( $args ) {
	$include = isset( $args['include'] ) ? array_map( 'intval', (array) $args['include'] ) : array();
	$out     = array();
	foreach ( $include as $id ) {
		// A membership row whose user no longer exists returns nothing, which
		// is what lets us assert that the roster drops it.
		if ( ! isset( $GLOBALS['__users'][ $id ] ) ) {
			continue;
		}
		$user               = new stdClass();
		$user->ID           = $id;
		$user->display_name = $GLOBALS['__users'][ $id ];
		$out[]              = $user;
	}
	usort(
		$out,
		function ( $a, $b ) {
			return strcmp( $a->display_name, $b->display_name );
		}
	);
	return $out;
}

/**
 * Stand-in for TBT Students' public read API. Its real contract is to answer
 * '' both for a student with no level and for a user it has never heard of.
 */
$GLOBALS['__levels'] = array();

class TBT_Students {
	public static function get_level( $user_id ) {
		return isset( $GLOBALS['__levels'][ (int) $user_id ] ) ? $GLOBALS['__levels'][ (int) $user_id ] : '';
	}
}

/**
 * remove_accents() stand-in: enough of WordPress's map for Polish and the
 * common Western accents the search tests use. ł is deliberately absent, as in
 * WordPress, so TBT_Notes_Search has to handle it itself.
 */
if ( ! function_exists( 'remove_accents' ) ) {
	function remove_accents( $text ) {
		return strtr(
			(string) $text,
			array(
				'ą' => 'a', 'ć' => 'c', 'ę' => 'e', 'ń' => 'n', 'ó' => 'o', 'ś' => 's', 'ź' => 'z', 'ż' => 'z',
				'Ą' => 'A', 'Ć' => 'C', 'Ę' => 'E', 'Ń' => 'N', 'Ó' => 'O', 'Ś' => 'S', 'Ź' => 'Z', 'Ż' => 'Z',
				'é' => 'e', 'è' => 'e', 'á' => 'a', 'à' => 'a', 'ü' => 'u', 'ö' => 'o', 'ä' => 'a',
			)
		);
	}
}

/**
 * Just enough of WP_REST_Request for handlers that read params.
 */
class WP_REST_Request implements ArrayAccess {
	private $params;

	public function __construct( array $params = array() ) {
		$this->params = $params;
	}

	public function get_param( $key ) {
		return isset( $this->params[ $key ] ) ? $this->params[ $key ] : null;
	}

	public function get_params() {
		return $this->params;
	}

	public function offsetExists( $key ): bool {
		return isset( $this->params[ $key ] );
	}

	#[\ReturnTypeWillChange]
	public function offsetGet( $key ) {
		return $this->get_param( $key );
	}

	public function offsetSet( $key, $value ): void {
		$this->params[ $key ] = $value;
	}

	public function offsetUnset( $key ): void {
		unset( $this->params[ $key ] );
	}
}

if ( ! function_exists( 'rest_ensure_response' ) ) {
	function rest_ensure_response( $data ) {
		return $data;
	}
}

/**
 * Users, posts, transients and actions for the activity write path. The user
 * store is the same $GLOBALS['__users'] map get_users() reads.
 */
function get_userdata( $user_id ) {
	if ( ! isset( $GLOBALS['__users'][ (int) $user_id ] ) ) {
		return false;
	}
	$user               = new stdClass();
	$user->ID           = (int) $user_id;
	$user->display_name = $GLOBALS['__users'][ (int) $user_id ];
	return $user;
}

function get_post( $post_id ) {
	return null;
}

$GLOBALS['__transients'] = array();

function get_transient( $key ) {
	return isset( $GLOBALS['__transients'][ $key ] ) ? $GLOBALS['__transients'][ $key ] : false;
}

function set_transient( $key, $value, $ttl = 0 ) {
	$GLOBALS['__transients'][ $key ] = $value;
	return true;
}

function delete_transient( $key ) {
	unset( $GLOBALS['__transients'][ $key ] );
	return true;
}

function do_action( $hook, ...$args ) {
}

function nocache_headers() {
}

/* ----------------------------------------------------------------- Load code */

require_once dirname( __DIR__ ) . '/includes/class-tbt-notes-capabilities.php';
require_once dirname( __DIR__ ) . '/includes/class-tbt-notes-sanitizer.php';
require_once dirname( __DIR__ ) . '/includes/class-tbt-notes-search.php';
require_once dirname( __DIR__ ) . '/includes/class-tbt-notes-highlights.php';
require_once dirname( __DIR__ ) . '/includes/class-tbt-notes-pronunciation.php';
require_once dirname( __DIR__ ) . '/includes/class-tbt-notes-examples.php';
require_once dirname( __DIR__ ) . '/includes/class-tbt-notes-expression-cards.php';
require_once dirname( __DIR__ ) . '/includes/class-tbt-notes-ai-quick-note.php';
require_once dirname( __DIR__ ) . '/includes/class-tbt-notes-rest.php';
require_once dirname( __DIR__ ) . '/includes/class-tbt-notes-roster.php';
require_once dirname( __DIR__ ) . '/includes/class-tbt-notes-activity-rest.php';
require_once dirname( __DIR__ ) . '/includes/class-tbt-notes-api.php';

/* ------------------------------------------------------------- Tiny test kit */

$GLOBALS['__pass'] = 0;
$GLOBALS['__fail'] = 0;

function ok( $cond, $label ) {
	if ( $cond ) {
		$GLOBALS['__pass']++;
		echo "  PASS: $label\n";
	} else {
		$GLOBALS['__fail']++;
		echo "  FAIL: $label\n";
	}
}

function contains( $haystack, $needle ) {
	return strpos( $haystack, $needle ) !== false;
}

function call_normalize( $html ) {
	$m = new ReflectionMethod( 'TBT_Notes_Sanitizer', 'normalize' );
	$m->setAccessible( true );
	return $m->invoke( null, $html );
}

/* ------------------------------------------------------------------- Tests */

echo "Allowlist:\n";
function test_allowlist() {
	$allowed = TBT_Notes_Sanitizer::allowed_html();
	ok( ! isset( $allowed['script'] ), 'script tag is not allowed' );
	ok( ! isset( $allowed['style'] ), 'style tag is not allowed' );
	ok( ! isset( $allowed['iframe'] ), 'iframe is not allowed' );
	ok( isset( $allowed['img'] ), 'img is allowed (lesson photo upload)' );
	ok( isset( $allowed['img']['src'], $allowed['img']['alt'], $allowed['img']['loading'] ), 'img allows src/alt/loading' );
	ok( ! isset( $allowed['img']['style'], $allowed['img']['onerror'] ), 'img does not allow style/onerror' );
	ok( isset( $allowed['a']['href'], $allowed['a']['target'], $allowed['a']['rel'] ), 'links allow href/target/rel' );
	ok( ! isset( $allowed['a']['style'] ), 'links do not allow inline style' );
	ok( isset( $allowed['span']['class'] ), 'span allows class (for highlights)' );
	ok( isset( $allowed['ol'], $allowed['ul'], $allowed['li'] ), 'lists are allowed' );
	ok( isset( $allowed['strong'], $allowed['em'], $allowed['h2'] ), 'bold/italic/heading allowed' );
	ok( isset( $allowed['u'], $allowed['s'] ), 'underline + strikethrough allowed' );
	ok( isset( $allowed['blockquote'] ), 'blockquote allowed' );

	$classes = TBT_Notes_Sanitizer::allowed_classes();
	ok( $classes === array( 'tbt-hl-blue', 'tbt-hl-red', 'tbt-hl-yellow', 'tbt-hl-pink', 'tbt-hl-green', 'tbt-answer-hidden', 'tbt-answer-gap' ), 'five highlight classes (blue/red/yellow/pink/green) + hidden answer + exercise gap' );

	$img_classes = TBT_Notes_Sanitizer::allowed_image_classes();
	ok( $img_classes === array( 'tbt-notes-image' ), 'one approved image class (tbt-notes-image)' );

	// A Quill class attributor puts the highlight on whichever inline element
	// already wraps the text, so every inline tag must be able to carry class or
	// the highlight is stripped from formatted words on save.
	foreach ( array( 'strong', 'b', 'em', 'i', 'u', 's', 'a' ) as $tag ) {
		ok( isset( $allowed[ $tag ]['class'] ), '<' . $tag . '> allows class (highlights on formatted text)' );
	}

	// Allowing class must not have loosened anything else.
	ok( ! isset( $allowed['strong']['style'] ), 'strong still does not allow inline style' );
	ok( ! isset( $allowed['a']['style'] ), 'a still does not allow inline style' );
}
test_allowlist();

echo "Normalize — links:\n";
function test_links() {
	$out = call_normalize( '<p><a href="https://example.com">x</a></p>' );
	ok( contains( $out, 'target="_blank"' ), 'adds target=_blank' );
	ok( contains( $out, 'rel="noopener noreferrer"' ), 'adds rel=noopener noreferrer' );

	// Pre-existing unsafe rel/target is replaced.
	$out2 = call_normalize( '<a href="https://e.com" target="_self" rel="opener">y</a>' );
	ok( contains( $out2, 'target="_blank"' ), 'overrides target=_self' );
	ok( ! contains( $out2, 'target="_self"' ), 'removes target=_self' );
	ok( ! contains( $out2, 'rel="opener"' ), 'removes rel=opener' );
}
test_links();

echo "Normalize — highlight classes:\n";
function test_classes() {
	$out = call_normalize( '<span class="tbt-hl-blue sneaky-class">h</span>' );
	ok( contains( $out, 'tbt-hl-blue' ), 'keeps approved highlight class' );
	ok( ! contains( $out, 'sneaky-class' ), 'drops non-approved class' );

	$out2 = call_normalize( '<span class="totally-random">h</span>' );
	ok( ! contains( $out2, 'class=' ), 'removes class attribute when nothing approved remains' );

	$out3 = call_normalize( '<span class="tbt-hl-yellow">h</span>' );
	ok( contains( $out3, 'tbt-hl-yellow' ), 'keeps yellow highlight' );

	// Pink is a real semantic category and must survive normalisation.
	$out_pink = call_normalize( '<span class="tbt-hl-pink">pronunciation</span>' );
	ok( contains( $out_pink, 'tbt-hl-pink' ), 'keeps pink highlight (pronunciation)' );

	// A fake colour outside the allowlist must be stripped.
	$out_purple = call_normalize( '<span class="tbt-hl-purple">bad</span>' );
	ok( ! contains( $out_purple, 'tbt-hl-purple' ), 'drops fake tbt-hl-purple class' );

	// An injected fake highlight value is not in the allowlist.
	$out4 = call_normalize( '<span class="tbt-hl-evil">h</span>' );
	ok( ! contains( $out4, 'tbt-hl-evil' ), 'drops fake highlight colour' );

	// Highlights on formatted text land on the formatting element, not a span.
	// normalize() applies the same class allowlist there.
	$out_strong = call_normalize( '<strong class="tbt-hl-blue">decision</strong>' );
	ok( contains( $out_strong, 'class="tbt-hl-blue"' ), 'keeps a highlight class on <strong>' );

	$out_em = call_normalize( '<em class="tbt-hl-pink sneaky">x</em>' );
	ok( contains( $out_em, 'tbt-hl-pink' ), 'keeps a highlight class on <em>' );
	ok( ! contains( $out_em, 'sneaky' ), 'drops a non-approved class on <em>' );

	$out_u = call_normalize( '<u class="totally-random">x</u>' );
	ok( ! contains( $out_u, 'class=' ), 'removes the class attribute on <u> when nothing approved remains' );

	$out_a = call_normalize( '<a href="https://e.com" class="tbt-hl-green">x</a>' );
	ok( contains( $out_a, 'class="tbt-hl-green"' ), 'keeps a highlight class on <a>' );
	ok( contains( $out_a, 'target="_blank"' ), 'a highlighted link still gets target=_blank' );
	ok( contains( $out_a, 'rel="noopener noreferrer"' ), 'a highlighted link still gets rel=noopener noreferrer' );
}
test_classes();

echo "Normalize — lesson images:\n";
function test_images() {
	$base = 'https://example.com/wp-content/uploads/2026/07/note.jpg';

	// Our own upload survives and is forced to lazy-load.
	$out = call_normalize( '<p><img src="' . $base . '" alt="Notes"></p>' );
	ok( contains( $out, 'src="' . $base . '"' ), 'keeps an image from our uploads dir' );
	ok( contains( $out, 'loading="lazy"' ), 'forces loading=lazy on kept images' );
	ok( contains( $out, 'alt="Notes"' ), 'keeps the alt text' );

	// A scheme mismatch (http vs https) must not reject our own image.
	$out_http = call_normalize( '<img src="http://example.com/wp-content/uploads/a.png">' );
	ok( contains( $out_http, 'wp-content/uploads/a.png' ), 'ignores http/https scheme mismatch for own uploads' );

	// External images are removed entirely.
	$out_ext = call_normalize( '<p><img src="https://evil.example/tracker.png"></p>' );
	ok( ! contains( $out_ext, 'evil.example' ), 'drops an external image (tracking pixel)' );

	// data: URLs are not our uploads and must go.
	$out_data = call_normalize( '<img src="data:image/png;base64,AAAA">' );
	ok( ! contains( $out_data, 'data:image' ), 'drops a data: URL image' );

	// Empty src is removed.
	$out_empty = call_normalize( '<img src="">' );
	ok( ! contains( $out_empty, '<img' ), 'drops an image with an empty src' );

	// Only the approved image class survives; sneaky classes are stripped.
	$out_cls = call_normalize( '<img src="' . $base . '" class="tbt-notes-image sneaky">' );
	ok( contains( $out_cls, 'tbt-notes-image' ), 'keeps the approved image class' );
	ok( ! contains( $out_cls, 'sneaky' ), 'drops non-approved image classes' );

	// A highlight class must not ride along on an image.
	$out_hl = call_normalize( '<img src="' . $base . '" class="tbt-hl-blue">' );
	ok( ! contains( $out_hl, 'tbt-hl-blue' ), 'highlight classes are not allowed on images' );

	// Non-numeric dimensions are dropped.
	$out_dim = call_normalize( '<img src="' . $base . '" width="100" height="abc">' );
	ok( contains( $out_dim, 'width="100"' ), 'keeps numeric width' );
	ok( ! contains( $out_dim, 'height="abc"' ), 'drops non-numeric height' );
}
test_images();

echo "Normalize — nested lists survive:\n";
function test_lists() {
	$out = call_normalize( '<ol><li>a<ol><li>b</li></ol></li></ol><ul><li>c</li></ul>' );
	ok( contains( $out, '<ol>' ) && contains( $out, '<ul>' ), 'ol and ul preserved' );
	ok( substr_count( $out, '<li>' ) === 3, 'all three list items preserved' );
}
test_lists();

echo "Body — full pipeline (nbsp + normalize):\n";
function test_body() {
	$out = TBT_Notes_Sanitizer::body( 'a&nbsp;b' );
	ok( contains( $out, 'a b' ) && ! contains( $out, '&nbsp;' ), 'replaces &nbsp; entity with space' );

	$out2 = TBT_Notes_Sanitizer::body( "a\xc2\xa0b" );
	ok( contains( $out2, 'a b' ), 'replaces U+00A0 with space' );

	$out3 = TBT_Notes_Sanitizer::body( '<a href="https://e.com">x</a>' );
	ok( contains( $out3, 'target="_blank"' ), 'body() applies link normalisation' );

	ok( TBT_Notes_Sanitizer::body( '' ) === '', 'empty body stays empty' );
	ok( TBT_Notes_Sanitizer::body( '   ' ) === '', 'whitespace-only body becomes empty' );

	// A highlight on bold text survives the whole pipeline, nbsp pass included.
	$out_hl = TBT_Notes_Sanitizer::body( '<p><strong class="tbt-hl-yellow">a&nbsp;b</strong></p>' );
	ok( contains( $out_hl, 'class="tbt-hl-yellow"' ), 'body() keeps a highlight class on <strong>' );
	ok( contains( $out_hl, 'a b' ), 'body() still normalises &nbsp; inside a highlighted <strong>' );
}
test_body();

echo "Body rejection (the note-loss guards):\n";
function test_body_rejection() {
	$r = 'TBT_Notes_Sanitizer';

	ok( $r::body_rejection_reason( '<p>A normal lesson note.</p>' ) === '', 'plain HTML body is accepted' );
	ok( $r::body_rejection_reason( '' ) === '', 'empty body is accepted' );

	// A clipboard paste arrives as an inline data: URI, never as an upload.
	$pasted = '<p>x</p><img src="data:image/png;base64,iVBORw0KGgo=">';
	ok( $r::body_rejection_reason( $pasted ) === 'embedded_image', 'a data: image body is rejected' );
	ok(
		$r::body_rejection_reason( '<img src="Data:Image/PNG;base64,AAAA">' ) === 'embedded_image',
		'the data:image check is case-insensitive'
	);

	// The ceiling is a byte limit and it is inclusive.
	$at_limit = str_repeat( 'a', TBT_Notes_Sanitizer::MAX_BODY_BYTES );
	ok( $r::body_rejection_reason( $at_limit ) === '', 'a body of exactly MAX_BODY_BYTES is accepted' );
	ok( $r::body_rejection_reason( $at_limit . 'a' ) === 'too_large', 'one byte over MAX_BODY_BYTES is rejected' );

	// Order precedence: a pasted screenshot is both, and the actionable message wins.
	$both = '<img src="data:image/png;base64,' . str_repeat( 'A', TBT_Notes_Sanitizer::MAX_BODY_BYTES ) . '">';
	ok( $r::body_rejection_reason( $both ) === 'embedded_image', 'embedded_image outranks too_large' );
}
test_body_rejection();

echo "Visibility rule (the security model):\n";
function test_visibility() {
	$teacher_id = 10;
	$student_id = 20;
	$other_id   = 30;

	// A plain teacher: has the manage cap but is NOT a site administrator.
	$GLOBALS['__user_can'] = array( $teacher_id => array( 'manage_tbt_notes' ) );

	// A class this teacher created (teacher_id === 10).
	$own = array( 'id' => 1, 'teacher_id' => $teacher_id, 'student_ids' => array( $student_id ) );

	ok( TBT_Notes_REST::user_can_view_class( $own, $teacher_id ) === true, 'teacher can view a class they created' );
	ok( TBT_Notes_REST::user_can_view_class( $own, $student_id ) === true, 'a member student can view their class' );
	ok( TBT_Notes_REST::user_can_view_class( $own, $other_id ) === false, 'a non-member cannot view it' );
	ok( TBT_Notes_REST::user_can_view_class( $own, 0 ) === false, 'logged-out (id 0) cannot view' );

	// The core bug fix: a class created by a DIFFERENT teacher is invisible.
	$others = array( 'id' => 7, 'teacher_id' => 999, 'student_ids' => array() );
	ok( TBT_Notes_REST::user_can_view_class( $others, $teacher_id ) === false, "teacher cannot view another teacher's class" );
	ok( TBT_Notes_REST::user_can_manage_class( $others, $teacher_id ) === false, "teacher cannot manage another teacher's class" );
	ok( TBT_Notes_REST::user_can_manage_class( $own, $teacher_id ) === true, 'teacher can manage a class they created' );

	// A class with a missing/zero owner (legacy row) is not owned by any teacher.
	$legacy = array( 'id' => 8, 'teacher_id' => 0, 'student_ids' => array() );
	ok( TBT_Notes_REST::user_can_view_class( $legacy, $teacher_id ) === false, 'teacher does not own an unowned (legacy) class' );

	// Many students per class: every member sees it; outsiders do not.
	$group = array( 'id' => 5, 'teacher_id' => $teacher_id, 'student_ids' => array( $student_id, $other_id, 99 ) );
	ok( TBT_Notes_REST::user_can_view_class( $group, $student_id ) === true, 'group member 1 can view' );
	ok( TBT_Notes_REST::user_can_view_class( $group, $other_id ) === true, 'group member 2 can view' );
	ok( TBT_Notes_REST::user_can_view_class( $group, 12345 ) === false, 'non-member cannot view the group' );

	$empty_class = array( 'id' => 2, 'teacher_id' => $teacher_id, 'student_ids' => array() );
	ok( TBT_Notes_REST::user_can_view_class( $empty_class, $teacher_id ) === true, 'teacher sees their own class with no students' );
	ok( TBT_Notes_REST::user_can_view_class( $empty_class, $student_id ) === false, 'student cannot see a class they are not in' );

	ok( TBT_Notes_REST::user_can_view_class( array(), $student_id ) === false, 'empty class array is not viewable' );

	// Administrators (manage_options) oversee every class, whoever created it.
	$admin_id = 40;
	$GLOBALS['__user_can'] = array( $admin_id => array( 'manage_options' ) );
	$someones_class = array( 'id' => 9, 'teacher_id' => 999, 'student_ids' => array( 99 ) );
	ok( TBT_Notes_REST::user_can_view_class( $someones_class, $admin_id ) === true, 'manage_options admin sees any class' );
	ok( TBT_Notes_REST::user_can_manage_class( $someones_class, $admin_id ) === true, 'manage_options admin manages any class' );

	// A plain user with no relevant caps sees only a class they belong to.
	$plain_id = 50;
	$GLOBALS['__user_can'] = array( $plain_id => array( 'read' ) );
	ok( TBT_Notes_REST::user_can_view_class( $someones_class, $plain_id ) === false, 'plain user cannot view others' );
	ok( TBT_Notes_REST::user_can_view_class( array( 'id' => 9, 'teacher_id' => 999, 'student_ids' => array( $plain_id ) ), $plain_id ) === true, 'plain user can view their own class' );
	ok( TBT_Notes_REST::user_can_manage_class( $someones_class, $plain_id ) === false, 'plain user cannot manage any class' );
}
test_visibility();

echo "Roster resolver (who may the current user see):\n";
function test_roster() {
	$teacher = 10;
	$admin   = 40;
	$student = 20;

	$GLOBALS['__user_can'] = array(
		$teacher => array( 'manage_tbt_notes' ),
		$admin   => array( 'manage_options' ),
		$student => array( 'read' ),
	);

	TBT_Notes_DB::reset_roster();
	TBT_Notes_DB::set_class( 1, $teacher, array( 20, 21 ) );  // this teacher's group
	TBT_Notes_DB::set_class( 2, 999, array( 22 ) );           // another teacher's
	TBT_Notes_DB::set_class( 3, $teacher, array() );          // empty
	TBT_Notes_DB::set_class( 4, $teacher, array( 23 ) );      // member with no WP user

	$GLOBALS['__users'] = array(
		20 => 'Beata',
		21 => 'Anna',
		22 => 'Celina',
	);
	// 20 has a level; 21 does not, which is the normal case for a class with
	// no TBT Students rows at all.
	$GLOBALS['__levels'] = array( 20 => 'B1.5' );

	/* ---- Which classes ---- */

	ok( count( TBT_Notes_Roster::classes_for_user( $teacher ) ) === 3, 'a teacher sees only the classes they own' );
	ok( count( TBT_Notes_Roster::classes_for_user( $admin ) ) === 4, 'an administrator sees every class' );
	ok( TBT_Notes_Roster::classes_for_user( $student ) === array(), 'a student gets no class list from the roster' );
	ok( TBT_Notes_Roster::classes_for_user( 0 ) === array(), 'logged out gets no class list' );

	/* ---- Which students, in one class ---- */

	$GLOBALS['__current_user'] = $teacher;

	$roster = TBT_Notes_Roster::students_in_class( 1 );
	ok( count( $roster ) === 2, 'the teacher sees both students in their class' );
	ok( $roster[0]['display_name'] === 'Anna' && $roster[1]['display_name'] === 'Beata', 'the roster is alphabetical by display name' );
	ok( $roster[0]['user_id'] === 21, 'each row carries the user_id' );
	ok( $roster[0]['level'] === null, 'a student with no level reads null, not an empty string' );
	ok( $roster[1]['level'] === 'B1.5', 'a student with a level reads that level' );

	ok( TBT_Notes_Roster::students_in_class( 3 ) === array(), 'an owned but empty class returns no students' );
	ok( TBT_Notes_Roster::students_in_class( 4 ) === array(), 'a membership row whose WP user is gone is dropped, not blank' );

	/* ---- Failing closed ---- */

	ok( TBT_Notes_Roster::students_in_class( 2 ) === array(), "another teacher's class returns nothing" );
	ok( TBT_Notes_Roster::students_in_class( 9999 ) === array(), 'an unknown class returns nothing' );
	ok( TBT_Notes_Roster::students_in_class( 0 ) === array(), 'class 0 returns nothing' );

	ok( TBT_Notes_Roster::current_user_may_see_class( 1 ) === true, 'the teacher may see their own class' );
	ok( TBT_Notes_Roster::current_user_may_see_class( 2 ) === false, "the teacher may not see another teacher's class" );
	ok( TBT_Notes_Roster::current_user_may_see_class( 9999 ) === false, 'an unknown class is not visible' );

	ok( TBT_Notes_Roster::current_user_may_see( 20 ) === true, 'the teacher may see their own student' );
	ok( TBT_Notes_Roster::current_user_may_see( 22 ) === false, "the teacher may not see another teacher's student" );
	ok( TBT_Notes_Roster::current_user_may_see( 777 ) === false, 'a student in no class is visible to nobody' );
	ok( TBT_Notes_Roster::current_user_may_see( 0 ) === false, 'student 0 is visible to nobody' );

	/* ---- Across every visible class ---- */

	ok( count( TBT_Notes_Roster::students_for_current_user() ) === 2, 'the teacher sees the students of every class they own' );

	$GLOBALS['__current_user'] = $admin;
	ok( count( TBT_Notes_Roster::students_for_current_user() ) === 3, 'an administrator sees every student' );
	ok( TBT_Notes_Roster::students_in_class( 2 ) !== array(), "an administrator may read another teacher's class" );

	$GLOBALS['__current_user'] = $student;
	ok( TBT_Notes_Roster::students_for_current_user() === array(), 'a student cannot enumerate classmates through the roster' );
	ok( TBT_Notes_Roster::students_in_class( 1 ) === array(), 'a student cannot read their own class roster' );

	$GLOBALS['__current_user'] = 0;
	ok( TBT_Notes_Roster::students_for_current_user() === array(), 'logged out sees nobody' );
}
test_roster();

echo "Activity write — payload sanitising (the one untrusted write):\n";
function test_activity_payload() {
	$clean = TBT_Notes_Activity_REST::sanitize_payload(
		array(
			'tool'             => '  SWIPE!! ',
			'object_ref'       => 'aB3xY9zQ7mK2',
			'object_title'     => '  Unit 4 <b>verbs</b>  ',
			'post_id'          => '61',
			'duration_seconds' => '184',
		)
	);
	ok( $clean['tool'] === 'swipe', 'tool is lowercased and stripped to a slug' );
	ok( $clean['object_ref'] === 'aB3xY9zQ7mK2', 'object_ref keeps its case' );
	ok( $clean['object_title'] === 'Unit 4 verbs', 'object_title is text-sanitised' );
	ok( $clean['post_id'] === 61, 'post_id becomes an int' );
	ok( $clean['duration_seconds'] === 184, 'duration is an int' );

	// Nothing about identity is ever read from the payload.
	$spoof = TBT_Notes_Activity_REST::sanitize_payload(
		array(
			'tool'         => 'swipe',
			'object_ref'   => 'abc123456789',
			'user_id'      => 999,
			'class_id'     => 999,
			'teacher_id'   => 999,
			'student_name' => 'Somebody Else',
			'event'        => 'hacked',
			'meta'         => '{"x":1}',
		)
	);
	ok( ! array_key_exists( 'user_id', $spoof ), 'user_id is not accepted from the payload' );
	ok( ! array_key_exists( 'class_id', $spoof ), 'class_id is not accepted from the payload' );
	ok( ! array_key_exists( 'teacher_id', $spoof ), 'teacher_id is not accepted from the payload' );
	ok( ! array_key_exists( 'student_name', $spoof ), 'student_name is not accepted from the payload' );
	ok( ! array_key_exists( 'event', $spoof ), 'event is not accepted from the payload' );
	ok( ! array_key_exists( 'meta', $spoof ), 'meta has no producer yet and is not accepted' );

	// Required fields report themselves as absent rather than throwing.
	$empty = TBT_Notes_Activity_REST::sanitize_payload( array() );
	ok( $empty['tool'] === '', 'a missing tool comes back empty' );
	ok( $empty['object_ref'] === '', 'a missing object_ref comes back empty' );
	ok( $empty['post_id'] === 0, 'a missing post_id defaults to 0' );

	// "no score" and "scored zero" are different claims.
	ok( $empty['score'] === null, 'a missing score is null' );
	ok( TBT_Notes_Activity_REST::sanitize_payload( array( 'score' => 0 ) )['score'] === 0, 'a score of zero survives as zero' );
	ok( TBT_Notes_Activity_REST::sanitize_payload( array( 'score' => '' ) )['score'] === null, 'an empty score is null, not zero' );
	ok( TBT_Notes_Activity_REST::sanitize_payload( array( 'score' => 'abc' ) )['score'] === null, 'a non-numeric score is null' );
	ok( TBT_Notes_Activity_REST::sanitize_payload( array( 'score' => -5 ) )['score'] === 0, 'a negative score clamps to zero' );
	ok( TBT_Notes_Activity_REST::sanitize_payload( array( 'score' => '99999999999' ) )['score'] === 4294967295, 'an absurd score clamps to the column maximum' );
	ok( TBT_Notes_Activity_REST::sanitize_payload( array( 'score' => array( 1 ) ) )['score'] === null, 'an array score is null' );

	// Column widths.
	$long = TBT_Notes_Activity_REST::sanitize_payload(
		array(
			'tool'         => str_repeat( 'a', 40 ),
			'object_ref'   => str_repeat( 'b', 200 ),
			'object_title' => str_repeat( 'c', 400 ),
		)
	);
	ok( strlen( $long['tool'] ) === 20, 'tool is clipped to the column width' );
	ok( strlen( $long['object_ref'] ) === 64, 'object_ref is clipped to the column width' );
	ok( strlen( $long['object_title'] ) === 190, 'object_title is clipped to the column width' );
}
test_activity_payload();

echo "Activity — a caller-supplied completion time:\n";
function test_valid_created_at() {
	$past = gmdate( 'Y-m-d H:i:s', time() - 86400 );
	ok( TBT_Notes_Activity_REST::valid_created_at( $past ) === $past, 'a valid past UTC time passes unchanged' );
	ok( TBT_Notes_Activity_REST::valid_created_at( '2025-03-01 08:15:00' ) === '2025-03-01 08:15:00', 'a fixed past date passes' );
	ok( TBT_Notes_Activity_REST::valid_created_at( 'yesterday' ) === null, 'a malformed string is null' );
	ok( TBT_Notes_Activity_REST::valid_created_at( '2026-1-5 10:00:00' ) === null, 'an unpadded date is null' );
	ok( TBT_Notes_Activity_REST::valid_created_at( '2025-03-01T08:15:00' ) === null, 'an ISO "T" separator is null' );
	ok( TBT_Notes_Activity_REST::valid_created_at( '2026-02-30 10:00:00' ) === null, '30 February is null' );
	ok( TBT_Notes_Activity_REST::valid_created_at( '2025-03-01 25:00:00' ) === null, 'hour 25 is null' );
	ok( TBT_Notes_Activity_REST::valid_created_at( array( '2025-03-01 08:15:00' ) ) === null, 'an array is null' );
	ok( TBT_Notes_Activity_REST::valid_created_at( null ) === null, 'null is null' );
	ok( TBT_Notes_Activity_REST::valid_created_at( gmdate( 'Y-m-d H:i:s', time() + 3600 ) ) === null, 'an hour ahead is null' );
	ok( TBT_Notes_Activity_REST::valid_created_at( gmdate( 'Y-m-d H:i:s', time() + 30 ) ) !== null, 'thirty seconds ahead (clock skew) passes' );
}
test_valid_created_at();

echo "Activity poll — the since cursor:\n";
function test_activity_since() {
	$none = TBT_Notes_Activity_REST::parse_since( '' );
	ok( $none['id'] === 0 && $none['time'] === '', 'an empty cursor asks for the recent window' );
	ok( TBT_Notes_Activity_REST::parse_since( null )['id'] === 0, 'a null cursor is no cursor' );
	ok( TBT_Notes_Activity_REST::parse_since( array( 1 ) )['id'] === 0, 'an array cursor is no cursor' );
	ok( TBT_Notes_Activity_REST::parse_since( 'nonsense' )['id'] === 0, 'an unparseable cursor is no cursor' );

	$byid = TBT_Notes_Activity_REST::parse_since( '42' );
	ok( $byid['id'] === 42 && $byid['time'] === '', 'an integer cursor is a row ID' );
	ok( TBT_Notes_Activity_REST::parse_since( '  42  ' )['id'] === 42, 'a padded integer cursor still reads as an ID' );

	$bytime = TBT_Notes_Activity_REST::parse_since( '2026-09-08 12:00:00' );
	ok( $bytime['time'] === '2026-09-08 12:00:00', 'a datetime cursor is kept in UTC' );
	ok( $bytime['id'] === 0, 'a datetime cursor sets no ID' );
}
test_activity_since();

echo "Activity — transient keys:\n";
function test_activity_keys() {
	ok( TBT_Notes_Activity_REST::presence_key( 45, 7 ) === 'tbtn_pres_45_7', 'presence is keyed per class and per student' );
	ok(
		TBT_Notes_Activity_REST::presence_key( 45, 7 ) !== TBT_Notes_Activity_REST::presence_key( 45, 8 ),
		'two students in one class cannot share a presence key'
	);

	$a = TBT_Notes_Activity_REST::duplicate_key( 7, 'swipe', 'aB3xY9zQ7mK2' );
	ok( $a === TBT_Notes_Activity_REST::duplicate_key( 7, 'swipe', 'aB3xY9zQ7mK2' ), 'the duplicate guard is stable for one completion' );
	ok( $a !== TBT_Notes_Activity_REST::duplicate_key( 8, 'swipe', 'aB3xY9zQ7mK2' ), 'a different student is a different completion' );
	ok( $a !== TBT_Notes_Activity_REST::duplicate_key( 7, 'swipe', 'zzzzzzzzzzzz' ), 'a different deck is a different completion' );
	ok( strpos( $a, 'tbtn_act_' ) === 0, 'the guard key is namespaced' );
}
test_activity_keys();

echo "Pronunciation — pink extraction:\n";
function test_pink_extraction() {
	$html = '<p>Say <span class="tbt-hl-pink">moment of levity</span> and '
		. '<span class="tbt-hl-blue">find your bearings</span>.</p>'
		. '<p><span class="tbt-hl-pink">moment of levity</span> again, plus '
		. '<span class="tbt-hl-pink">  read   the room </span> and '
		. '<span class="tbt-hl-red">I am agree</span>.</p>'
		. '<p><span class="tbt-hl-pink">   </span></p>';

	$items = TBT_Notes_Pronunciation::extract_pink_highlights( $html );

	ok( in_array( 'moment of levity', $items, true ), 'extracts pink text' );
	ok( in_array( 'read the room', $items, true ), 'normalises whitespace inside pink text' );
	ok( ! in_array( 'find your bearings', $items, true ), 'ignores blue highlights' );
	ok( ! in_array( 'I am agree', $items, true ), 'ignores red highlights' );

	// Deduplicated: "moment of levity" appears twice but should be listed once.
	$count = 0;
	foreach ( $items as $i ) {
		if ( 'moment of levity' === $i ) {
			$count++;
		}
	}
	ok( 1 === $count, 'deduplicates repeated pink text' );

	// Empty/whitespace-only pink spans are dropped.
	foreach ( $items as $i ) {
		ok( '' !== trim( $i ), 'no empty items: "' . $i . '"' );
	}

	ok( array() === TBT_Notes_Pronunciation::extract_pink_highlights( '' ), 'empty html yields no items' );

	// A highlight over italic text is carried by the <em>, not a <span>.
	$italic = TBT_Notes_Pronunciation::extract_pink_highlights( '<p><em class="tbt-hl-pink">thorough</em></p>' );
	ok( in_array( 'thorough', $italic, true ), 'extracts pink text highlighted on <em>' );
}
test_pink_extraction();

echo "Pronunciation — text hash consistency:\n";
function test_text_hash() {
	$a = TBT_Notes_Pronunciation::text_hash( 'moment of levity' );
	$b = TBT_Notes_Pronunciation::text_hash( '  moment   of  levity  ' );
	ok( $a === $b, 'same normalised text gives same hash' );
	ok( 64 === strlen( $a ), 'hash is a 64-char sha-256 hex string' );

	$c = TBT_Notes_Pronunciation::text_hash( 'read the room' );
	ok( $a !== $c, 'different text gives a different hash' );
}
test_text_hash();

echo "Pronunciation — length validation:\n";
function test_length_validation() {
	$short = 'a perfectly normal phrase';
	ok( ! TBT_Notes_Pronunciation::exceeds_length_limit( $short ), 'short text is accepted' );

	$long = str_repeat( 'a', 201 );
	ok( TBT_Notes_Pronunciation::exceeds_length_limit( $long ), 'overlong text is rejected' );

	$boundary = str_repeat( 'a', 200 );
	ok( ! TBT_Notes_Pronunciation::exceeds_length_limit( $boundary ), 'text at the 200-char limit is accepted' );
}
test_length_validation();

echo "Expression cards — blue extraction:\n";
function test_blue_extraction() {
	$html = '<p>Use <span class="tbt-hl-blue">in the zone</span> and '
		. '<span class="tbt-hl-pink">moment of levity</span>.</p>'
		. '<p><span class="tbt-hl-blue">in the zone</span> again, plus '
		. '<span class="tbt-hl-blue">  find   your bearings </span> and '
		. '<span class="tbt-hl-red">I am agree</span>.</p>'
		. '<p><span class="tbt-hl-blue">   </span></p>';

	$items = TBT_Notes_Expression_Cards::extract_blue_highlights( $html );

	ok( in_array( 'in the zone', $items, true ), 'extracts blue text' );
	ok( in_array( 'find your bearings', $items, true ), 'normalises whitespace inside blue text' );
	ok( ! in_array( 'moment of levity', $items, true ), 'ignores pink highlights' );
	ok( ! in_array( 'I am agree', $items, true ), 'ignores red highlights' );

	$count = 0;
	foreach ( $items as $i ) {
		if ( 'in the zone' === $i ) {
			$count++;
		}
	}
	ok( 1 === $count, 'deduplicates repeated blue text' );

	foreach ( $items as $i ) {
		ok( '' !== trim( $i ), 'no empty items: "' . $i . '"' );
	}

	ok( array() === TBT_Notes_Expression_Cards::extract_blue_highlights( '' ), 'empty html yields no items' );

	// A highlight over bold text is carried by the <strong>, not a <span>.
	$bold = TBT_Notes_Expression_Cards::extract_blue_highlights( '<p><strong class="tbt-hl-blue">make a decision</strong></p>' );
	ok( in_array( 'make a decision', $bold, true ), 'extracts blue text highlighted on <strong>' );
}
test_blue_extraction();

echo "Highlights — split highlights are joined:\n";
function test_highlight_runs() {
	// Quill stores one highlight over mixed formatting as several elements.
	$html = '<p>I am <strong class="tbt-hl-green">interested</strong><span class="tbt-hl-green"> in</span> learning.</p>'
		. '<p>Some <strong class="tbt-hl-green">water</strong> <span class="tbt-hl-green">(UC)</span>, please.</p>'
		. '<p>Very <strong class="tbt-hl-green">interesting</strong><span class="tbt-hl-green">.</span></p>'
		. '<p><em><span class="tbt-hl-green">żółw</span></em><span class="tbt-hl-green"> (C)</span></p>'
		. '<p><span class="tbt-hl-green">one</span> and <span class="tbt-hl-green">two</span></p>'
		. '<p><span class="tbt-hl-green">end of line</span></p><p><span class="tbt-hl-green">next line</span></p>'
		. '<p><span class="tbt-hl-green">before</span><br><span class="tbt-hl-green">after</span></p>'
		. '<p><span class="tbt-hl-blue">blue</span><span class="tbt-hl-green">green</span></p>';

	$runs = array_map( array( 'TBT_Notes_Pronunciation', 'normalize_text' ), TBT_Notes_Highlights::runs( $html, 'tbt-hl-green' ) );

	ok( in_array( 'interested in', $runs, true ), 'bold + plain pieces join: "interested in"' );
	ok( in_array( 'water (UC)', $runs, true ), 'bracketed part stays with its word: "water (UC)"' );
	ok( in_array( 'interesting.', $runs, true ), 'trailing punctuation stays attached' );
	ok( in_array( 'żółw (C)', $runs, true ), 'nested formatting + UTF-8 join' );
	ok( in_array( 'one', $runs, true ) && in_array( 'two', $runs, true ), 'unhighlighted words keep highlights apart' );
	ok( in_array( 'end of line', $runs, true ) && in_array( 'next line', $runs, true ), 'paragraphs keep highlights apart' );
	ok( in_array( 'before', $runs, true ) && in_array( 'after', $runs, true ), 'a line break keeps highlights apart' );
	ok( in_array( 'green', $runs, true ) && ! in_array( 'bluegreen', $runs, true ), 'other colours are not joined in' );
	ok( ! in_array( 'interested', $runs, true ) && ! in_array( 'in', $runs, true ), 'no stray fragments' );

	$blue = TBT_Notes_Expression_Cards::extract_blue_highlights( '<p><strong class="tbt-hl-blue">make</strong><span class="tbt-hl-blue"> a decision</span></p>' );
	ok( array( 'make a decision' ) === $blue, 'blue extractor returns the joined phrase' );
	$pink = TBT_Notes_Pronunciation::extract_pink_highlights( '<p><em class="tbt-hl-pink">thor</em><span class="tbt-hl-pink">ough</span></p>' );
	ok( array( 'thorough' ) === $pink, 'pink extractor returns the joined word' );
}
test_highlight_runs();

echo "Expression cards — normalisation + hashing:\n";
function test_expr_normalize() {
	ok( 'in the zone' === TBT_Notes_Expression_Cards::normalize_text( "  in   the\tzone  " ), 'collapses whitespace runs' );

	$a = TBT_Notes_Expression_Cards::text_hash( 'in the zone' );
	$b = TBT_Notes_Expression_Cards::text_hash( '  in   the  zone ' );
	ok( $a === $b, 'same normalised text gives same hash' );
	ok( 64 === strlen( $a ), 'hash is a 64-char sha-256 hex string' );

	ok( ! TBT_Notes_Expression_Cards::exceeds_length_limit( str_repeat( 'a', 200 ) ), 'text at the 200-char limit is accepted' );
	ok( TBT_Notes_Expression_Cards::exceeds_length_limit( str_repeat( 'a', 201 ) ), 'overlong text is rejected' );
}
test_expr_normalize();

echo "Expression cards — teacher list (all blue, with/without cards):\n";
function test_expr_teacher_list() {
	TBT_Notes_DB::reset();
	$body = '<p><span class="tbt-hl-blue">in the zone</span> and '
		. '<span class="tbt-hl-blue">find your bearings</span>.</p>';
	TBT_Notes_DB::set_lesson( 1, 'Lesson 1', $body );

	// Only one of the two blue items has a card so far.
	TBT_Notes_DB::insert_expression_card( array(
		'lesson_id'          => 1,
		'text_hash'          => TBT_Notes_Expression_Cards::text_hash( 'in the zone' ),
		'text'               => 'in the zone',
		'context'            => 'ctx',
		'polish_translation' => 'w rytmie pracy',
		'example_sentence'   => 'I was in the zone.',
		'status'             => 'draft',
	) );

	$items = TBT_Notes_Expression_Cards::list_for_lesson( 1, true );
	ok( count( $items ) === 2, 'teacher sees every current blue highlight (2)' );

	$by_text = array();
	foreach ( $items as $it ) {
		$by_text[ $it['text'] ] = $it;
	}
	ok( isset( $by_text['in the zone'] ) && $by_text['in the zone']['has_card'] === true, 'item with a card is flagged has_card=true' );
	ok( isset( $by_text['find your bearings'] ) && $by_text['find your bearings']['has_card'] === false, 'item without a card is flagged has_card=false' );
	ok( $by_text['find your bearings']['can_generate'] === true, 'cardless item can be generated' );
	ok( $by_text['in the zone']['status'] === 'draft', 'card status is surfaced to the teacher' );
}
test_expr_teacher_list();

echo "Expression cards — student list (approved only, drafts hidden):\n";
function test_expr_student_list() {
	TBT_Notes_DB::reset();
	$body = '<p><span class="tbt-hl-blue">in the zone</span>, '
		. '<span class="tbt-hl-blue">find your bearings</span>, '
		. '<span class="tbt-hl-blue">read the room</span>.</p>';
	TBT_Notes_DB::set_lesson( 2, 'Lesson 2', $body );

	TBT_Notes_DB::insert_expression_card( array(
		'lesson_id'          => 2,
		'text_hash'          => TBT_Notes_Expression_Cards::text_hash( 'in the zone' ),
		'text'               => 'in the zone',
		'context'            => 'ctx',
		'polish_translation' => 'w rytmie pracy',
		'example_sentence'   => 'I was in the zone.',
		'status'             => 'approved',
	) );
	TBT_Notes_DB::insert_expression_card( array(
		'lesson_id'          => 2,
		'text_hash'          => TBT_Notes_Expression_Cards::text_hash( 'find your bearings' ),
		'text'               => 'find your bearings',
		'context'            => 'ctx',
		'polish_translation' => 'odnaleźć się',
		'example_sentence'   => 'It took a week to find my bearings.',
		'status'             => 'draft',
	) );
	// "read the room" has no card at all.

	$items = TBT_Notes_Expression_Cards::list_for_lesson( 2, false );
	ok( count( $items ) === 1, 'student sees only the one approved card' );
	ok( $items[0]['text'] === 'in the zone', 'student sees the approved expression' );
	ok( $items[0]['status'] === 'approved', 'student card is approved' );

	$texts = array();
	foreach ( $items as $it ) {
		$texts[] = $it['text'];
	}
	ok( ! in_array( 'find your bearings', $texts, true ), 'draft cards are hidden from students' );
	ok( ! in_array( 'read the room', $texts, true ), 'cardless blue items are hidden from students' );
}
test_expr_student_list();

echo "Expression cards — generation requires a current blue highlight:\n";
function test_expr_generate_guard() {
	TBT_Notes_DB::reset();
	$body = '<p><span class="tbt-hl-blue">in the zone</span>.</p>';
	TBT_Notes_DB::set_lesson( 3, 'Lesson 3', $body );

	// Not a blue highlight in this lesson — must be refused before any API call.
	$err = TBT_Notes_Expression_Cards::generate( 3, 'totally unrelated phrase' );
	ok( is_wp_error( $err ), 'generation refused for non-blue text' );
	ok( $err->get_error_code() === 'tbt_notes_expr_not_blue', 'correct error code for non-blue text' );

	// Overlong text is rejected before the blue check too.
	$long = str_repeat( 'a', 201 );
	$err2 = TBT_Notes_Expression_Cards::generate( 3, $long );
	ok( is_wp_error( $err2 ) && $err2->get_error_code() === 'tbt_notes_expr_too_long', 'overlong expression rejected' );
}
test_expr_generate_guard();

echo "Expression cards — cards deleted with their lesson:\n";
function test_expr_delete_with_lesson() {
	TBT_Notes_DB::reset();
	TBT_Notes_DB::set_lesson( 4, 'Lesson 4', '<p><span class="tbt-hl-blue">in the zone</span></p>' );
	TBT_Notes_DB::insert_expression_card( array(
		'lesson_id'          => 4,
		'text_hash'          => TBT_Notes_Expression_Cards::text_hash( 'in the zone' ),
		'text'               => 'in the zone',
		'context'            => 'ctx',
		'polish_translation' => 'w rytmie pracy',
		'example_sentence'   => 'I was in the zone.',
		'status'             => 'approved',
	) );

	ok( count( TBT_Notes_DB::get_expression_cards_for_lesson( 4 ) ) === 1, 'card exists before deletion' );
	TBT_Notes_DB::delete_expression_cards_for_lesson( 4 );
	ok( count( TBT_Notes_DB::get_expression_cards_for_lesson( 4 ) ) === 0, 'cards removed when the lesson is deleted' );
}
test_expr_delete_with_lesson();

/* --------------------------------------------- Student self-generation (v1) */

echo "Student generation switch (students_can_generate):\n";
function test_students_can_generate() {
	// Default: constant undefined, no filter → enabled (the whole point is to open it).
	remove_all_filters( 'tbt_notes_students_can_generate' );
	ok( TBT_Notes_Capabilities::students_can_generate() === true, 'defaults to enabled (on)' );

	// The filter can switch it off…
	add_filter( 'tbt_notes_students_can_generate', '__return_false' );
	ok( TBT_Notes_Capabilities::students_can_generate() === false, 'filter can switch it off' );

	// …and back on.
	remove_all_filters( 'tbt_notes_students_can_generate' );
	add_filter( 'tbt_notes_students_can_generate', '__return_true' );
	ok( TBT_Notes_Capabilities::students_can_generate() === true, 'filter can switch it on' );
	remove_all_filters( 'tbt_notes_students_can_generate' );

	// The constant is honoured when defined. Defined last because a PHP constant
	// cannot be un-defined within a single process, and nothing after this reads it.
	define( 'TBT_NOTES_STUDENT_GENERATION', false );
	ok( TBT_Notes_Capabilities::students_can_generate() === false, 'constant false switches it off' );

	// The filter still takes precedence over the constant.
	add_filter( 'tbt_notes_students_can_generate', '__return_true' );
	ok( TBT_Notes_Capabilities::students_can_generate() === true, 'filter overrides the constant' );
	remove_all_filters( 'tbt_notes_students_can_generate' );
}
test_students_can_generate();

echo "Capabilities — admin exemption from AI hourly limits:\n";
function test_rate_limit_exempt() {
	$saved_can = $GLOBALS['__cur_can'];
	remove_all_filters( 'tbt_notes_rate_limit_exempt' );

	$GLOBALS['__cur_can'] = array( 'manage_options', TBT_NOTES_CAP );
	ok( TBT_Notes_Capabilities::is_rate_limit_exempt() === true, 'an admin (manage_options) is exempt' );

	$GLOBALS['__cur_can'] = array( TBT_NOTES_CAP );
	ok( TBT_Notes_Capabilities::is_rate_limit_exempt() === false, 'a teacher with only manage_tbt_notes is not exempt' );

	$GLOBALS['__cur_can'] = array();
	ok( TBT_Notes_Capabilities::is_rate_limit_exempt() === false, 'a student with neither cap is not exempt' );

	$GLOBALS['__cur_can'] = array( 'manage_options', TBT_NOTES_CAP );
	add_filter( 'tbt_notes_rate_limit_exempt', '__return_false' );
	ok( TBT_Notes_Capabilities::is_rate_limit_exempt() === false, 'the filter can limit an admin again' );

	remove_all_filters( 'tbt_notes_rate_limit_exempt' );
	$GLOBALS['__cur_can'] = $saved_can;
}
test_rate_limit_exempt();

echo "Expression cards — can-generate student list (any status, read-only):\n";
function test_expr_student_can_generate_list() {
	TBT_Notes_DB::reset();
	$body = '<p><span class="tbt-hl-blue">in the zone</span>, '
		. '<span class="tbt-hl-blue">find your bearings</span>, '
		. '<span class="tbt-hl-blue">read the room</span>.</p>';
	TBT_Notes_DB::set_lesson( 20, 'Lesson 20', $body );

	// One approved, one draft, one with no card at all.
	TBT_Notes_DB::insert_expression_card( array(
		'lesson_id'          => 20,
		'text_hash'          => TBT_Notes_Expression_Cards::text_hash( 'in the zone' ),
		'text'               => 'in the zone',
		'polish_translation' => 'w rytmie pracy',
		'example_sentence'   => 'I was in the zone.',
		'status'             => 'approved',
	) );
	TBT_Notes_DB::insert_expression_card( array(
		'lesson_id'          => 20,
		'text_hash'          => TBT_Notes_Expression_Cards::text_hash( 'find your bearings' ),
		'text'               => 'find your bearings',
		'polish_translation' => 'odnaleźć się',
		'example_sentence'   => 'It took a week to find my bearings.',
		'status'             => 'draft',
	) );

	$items = TBT_Notes_Expression_Cards::list_for_lesson( 20, false, true );
	ok( count( $items ) === 3, 'can-generate student sees every current blue highlight (3)' );

	$by_text = array();
	foreach ( $items as $it ) {
		$by_text[ $it['text'] ] = $it;
	}

	// Approved card: shown read-only, with no editable affordances.
	ok( $by_text['in the zone']['has_card'] === true, 'approved card is shown' );
	ok( ! isset( $by_text['in the zone']['card_id'] ), 'approved card exposes no card_id to students' );
	ok( ! isset( $by_text['in the zone']['status'] ), 'approved card exposes no status to students' );
	ok( $by_text['in the zone']['polish_translation'] === 'w rytmie pracy', 'approved card Polish is present' );

	// Draft card: shown too (any status), still read-only.
	ok( $by_text['find your bearings']['has_card'] === true, 'draft card is shown to a can-generate student' );
	ok( ! isset( $by_text['find your bearings']['card_id'] ), 'draft card exposes no card_id' );
	ok( ! isset( $by_text['find your bearings']['status'] ), 'draft card exposes no status' );

	// Cardless blue item: generatable.
	ok( $by_text['read the room']['has_card'] === false, 'cardless item flagged has_card=false' );
	ok( $by_text['read the room']['can_generate'] === true, 'cardless item flagged can_generate=true' );
}
test_expr_student_can_generate_list();

echo "Expression cards — off-switch student list (approved only, reverts):\n";
function test_expr_student_off_list() {
	TBT_Notes_DB::reset();
	$body = '<p><span class="tbt-hl-blue">in the zone</span>, '
		. '<span class="tbt-hl-blue">find your bearings</span>.</p>';
	TBT_Notes_DB::set_lesson( 21, 'Lesson 21', $body );
	TBT_Notes_DB::insert_expression_card( array(
		'lesson_id'          => 21,
		'text_hash'          => TBT_Notes_Expression_Cards::text_hash( 'in the zone' ),
		'text'               => 'in the zone',
		'polish_translation' => 'w rytmie pracy',
		'example_sentence'   => 'I was in the zone.',
		'status'             => 'approved',
	) );
	TBT_Notes_DB::insert_expression_card( array(
		'lesson_id'          => 21,
		'text_hash'          => TBT_Notes_Expression_Cards::text_hash( 'find your bearings' ),
		'text'               => 'find your bearings',
		'polish_translation' => 'odnaleźć się',
		'example_sentence'   => 'x',
		'status'             => 'draft',
	) );

	// Switch off (can_generate=false): approved only — identical to the legacy
	// two-arg student behaviour.
	$off    = TBT_Notes_Expression_Cards::list_for_lesson( 21, false, false );
	$legacy = TBT_Notes_Expression_Cards::list_for_lesson( 21, false );
	ok( $off === $legacy, 'explicit can_generate=false matches the legacy student path byte-for-byte' );
	ok( count( $off ) === 1 && $off[0]['text'] === 'in the zone', 'off-switch student sees only the approved card' );
	ok( $off[0]['status'] === 'approved', 'off-switch student card keeps its approved status' );
}
test_expr_student_off_list();

echo "Expression cards — teacher list unchanged by the new arg:\n";
function test_expr_teacher_list_unchanged() {
	TBT_Notes_DB::reset();
	$body = '<p><span class="tbt-hl-blue">in the zone</span> and '
		. '<span class="tbt-hl-blue">find your bearings</span>.</p>';
	TBT_Notes_DB::set_lesson( 22, 'Lesson 22', $body );
	TBT_Notes_DB::insert_expression_card( array(
		'lesson_id'          => 22,
		'text_hash'          => TBT_Notes_Expression_Cards::text_hash( 'in the zone' ),
		'text'               => 'in the zone',
		'polish_translation' => 'w rytmie pracy',
		'example_sentence'   => 'I was in the zone.',
		'status'             => 'draft',
	) );

	$two   = TBT_Notes_Expression_Cards::list_for_lesson( 22, true );
	$three = TBT_Notes_Expression_Cards::list_for_lesson( 22, true, true );
	ok( $two === $three, 'teacher output identical whether can_generate is defaulted or passed' );

	$by_text = array();
	foreach ( $two as $it ) {
		$by_text[ $it['text'] ] = $it;
	}
	ok( isset( $by_text['in the zone']['card_id'], $by_text['in the zone']['status'] ), 'teacher card keeps card_id + status' );
	ok( $by_text['in the zone']['status'] === 'draft', 'teacher card keeps its draft status' );
	ok( $by_text['in the zone']['can_generate'] === true, 'teacher card keeps can_generate' );
	ok( $by_text['find your bearings']['has_card'] === false, 'teacher still sees the cardless blue item' );
}
test_expr_teacher_list_unchanged();

echo "Pronunciation — can-generate student list (audio-less items generatable):\n";
function test_pron_student_can_generate_list() {
	TBT_Notes_DB::reset();
	$body = '<p><span class="tbt-hl-pink">moment of levity</span> and '
		. '<span class="tbt-hl-pink">read the room</span>.</p>';
	TBT_Notes_DB::set_lesson( 30, 'Lesson 30', $body );

	// Only one of the two pink items has audio so far.
	TBT_Notes_DB::insert_pronunciation( array(
		'lesson_id' => 30,
		'voice_id'  => TBT_Notes_Pronunciation::VOICE_ID,
		'text_hash' => TBT_Notes_Pronunciation::text_hash( 'moment of levity' ),
		'text'      => 'moment of levity',
		'audio_url' => 'https://example.com/audio/mol.mp3',
	) );

	$items = TBT_Notes_Pronunciation::list_for_lesson( 30, false, true );
	ok( count( $items ) === 2, 'can-generate student sees every current pink highlight (2)' );

	$by_text = array();
	foreach ( $items as $it ) {
		$by_text[ $it['text'] ] = $it;
	}
	ok( $by_text['moment of levity']['has_audio'] === true, 'item with audio flagged has_audio=true' );
	ok( $by_text['moment of levity']['audio_url'] === 'https://example.com/audio/mol.mp3', 'audio url is present' );
	ok( $by_text['moment of levity']['can_generate'] === true, 'item with audio still flagged can_generate' );
	ok( $by_text['read the room']['has_audio'] === false, 'audio-less item flagged has_audio=false' );
	ok( $by_text['read the room']['audio_url'] === null, 'audio-less item has a null audio_url' );
	ok( $by_text['read the room']['can_generate'] === true, 'audio-less item flagged can_generate=true' );
}
test_pron_student_can_generate_list();

echo "Pronunciation — off-switch student list (audio only, reverts):\n";
function test_pron_student_off_list() {
	TBT_Notes_DB::reset();
	$body = '<p><span class="tbt-hl-pink">moment of levity</span> and '
		. '<span class="tbt-hl-pink">read the room</span>.</p>';
	TBT_Notes_DB::set_lesson( 31, 'Lesson 31', $body );
	TBT_Notes_DB::insert_pronunciation( array(
		'lesson_id' => 31,
		'voice_id'  => TBT_Notes_Pronunciation::VOICE_ID,
		'text_hash' => TBT_Notes_Pronunciation::text_hash( 'moment of levity' ),
		'text'      => 'moment of levity',
		'audio_url' => 'https://example.com/audio/mol.mp3',
	) );

	$off    = TBT_Notes_Pronunciation::list_for_lesson( 31, false, false );
	$legacy = TBT_Notes_Pronunciation::list_for_lesson( 31, false );
	ok( $off === $legacy, 'explicit can_generate=false matches the legacy student path byte-for-byte' );
	ok( count( $off ) === 1 && $off[0]['text'] === 'moment of levity', 'off-switch student sees only the audio-bearing item' );
	ok( ! isset( $off[0]['can_generate'] ), 'off-switch student item carries no can_generate flag' );
}
test_pron_student_off_list();

echo "Pronunciation — teacher list unchanged by the new arg:\n";
function test_pron_teacher_list_unchanged() {
	TBT_Notes_DB::reset();
	$body = '<p><span class="tbt-hl-pink">moment of levity</span> and '
		. '<span class="tbt-hl-pink">read the room</span>.</p>';
	TBT_Notes_DB::set_lesson( 32, 'Lesson 32', $body );
	TBT_Notes_DB::insert_pronunciation( array(
		'lesson_id' => 32,
		'voice_id'  => TBT_Notes_Pronunciation::VOICE_ID,
		'text_hash' => TBT_Notes_Pronunciation::text_hash( 'moment of levity' ),
		'text'      => 'moment of levity',
		'audio_url' => 'https://example.com/audio/mol.mp3',
	) );

	$two   = TBT_Notes_Pronunciation::list_for_lesson( 32, true );
	$three = TBT_Notes_Pronunciation::list_for_lesson( 32, true, true );
	ok( $two === $three, 'teacher output identical whether can_generate is defaulted or passed' );
	ok( count( $two ) === 2, 'teacher still sees every pink highlight' );

	$by_text = array();
	foreach ( $two as $it ) {
		$by_text[ $it['text'] ] = $it;
	}
	ok( array_key_exists( 'audio_id', $by_text['moment of levity'] ), 'teacher item keeps the audio_id key' );
	ok( $by_text['read the room']['can_generate'] === true, 'teacher can generate the audio-less pink item' );
}
test_pron_teacher_list_unchanged();

/* ----------------------------------------------- AI Quick Note (logic only) */

/**
 * Invoke a protected static method on the AI Quick Note service.
 *
 * @param string $method Method name.
 * @param array  $args   Positional arguments.
 * @return mixed
 */
function call_ai_static( $method, array $args = array() ) {
	$m = new ReflectionMethod( 'TBT_Notes_AI_Quick_Note', $method );
	$m->setAccessible( true );
	return $m->invokeArgs( null, $args );
}

echo "AI Quick Note — presets:\n";
function test_ai_presets() {
	$choices = TBT_Notes_AI_Quick_Note::preset_choices();
	$keys    = array();
	foreach ( $choices as $c ) {
		$keys[] = $c['key'];
	}
	$expected = array( 'define', 'translate', 'example', 'grammar', 'compare', 'thesaurus', 'collocations', 'exercise' );
	ok( $keys === $expected, 'all eight preset choices are exposed in order' );

	ok( call_ai_static( 'normalize_preset', array( 'Define' ) ) === 'define', 'preset keys are case-insensitive' );
	ok( call_ai_static( 'normalize_preset', array( '  thesaurus ' ) ) === 'thesaurus', 'preset keys are trimmed' );
	ok( call_ai_static( 'normalize_preset', array( 'Collocations' ) ) === 'collocations', 'the collocations preset is recognised' );
	ok( call_ai_static( 'normalize_preset', array( 'Grammar' ) ) === 'grammar', 'the grammar preset is recognised' );
	ok( call_ai_static( 'normalize_preset', array( 'flashcard' ) ) === '', 'the retired flashcard preset is rejected' );
	ok( call_ai_static( 'normalize_preset', array( 'questions' ) ) === '', 'the retired questions preset is rejected' );
	ok( call_ai_static( 'normalize_preset', array( 'nonsense' ) ) === '', 'unknown presets are dropped' );
	ok( call_ai_static( 'normalize_preset', array( '' ) ) === '', 'empty preset is dropped' );
}
test_ai_presets();

echo "AI Quick Note — prompt + answer cleaning:\n";
function test_ai_cleaning() {
	ok( 'a b c' === call_ai_static( 'clean_prompt', array( "a   b\tc" ) ), 'clean_prompt collapses spaces/tabs' );
	ok( 'hello' === call_ai_static( 'clean_prompt', array( '<b>hello</b>' ) ), 'clean_prompt strips tags' );
	ok( "one\n\ntwo" === call_ai_static( 'clean_prompt', array( "one\n\n\n\ntwo" ) ), 'clean_prompt caps blank lines' );

	$ans = call_ai_static( 'clean_answer', array( "  line1  \n\n\n\nline2  \n  " ) );
	ok( "line1\n\nline2" === $ans, 'clean_answer trims, caps blank lines, drops trailing spaces' );
	ok( 'plain' === call_ai_static( 'clean_answer', array( '<p>plain</p>' ) ), 'clean_answer strips markup' );
}
test_ai_cleaning();

echo "AI Quick Note — prompt assembly:\n";
function test_ai_build_prompt() {
	$base = call_ai_static( 'build_user_prompt', array( array( 'prompt' => 'prolific' ) ) );
	ok( contains( $base, 'prolific' ), 'plain prompt is included' );
	ok( ! contains( $base, 'Define this word' ), 'no preset instruction when none chosen' );

	$with = call_ai_static( 'build_user_prompt', array( array( 'prompt' => 'prolific', 'preset' => 'define' ) ) );
	ok( contains( $with, 'Define this word or phrase' ), 'define preset prepends its instruction' );
	ok( contains( $with, 'prolific' ), 'preset prompt still includes the teacher text' );

	$compare = call_ai_static( 'build_user_prompt', array( array(
		'prompt' => 'rule vs principle',
		'preset' => 'compare',
	) ) );
	ok( contains( $compare, 'Compare the two words or expressions' ), 'compare preset prepends its instruction' );
	ok( contains( $compare, 'rule vs principle' ), 'compare prompt still includes the teacher text' );

	$colloc = call_ai_static( 'build_user_prompt', array( array(
		'prompt' => 'task',
		'preset' => 'collocations',
	) ) );
	ok( contains( $colloc, 'Give practical collocations' ), 'collocations preset prepends its instruction' );
	ok( contains( $colloc, 'task' ), 'collocations prompt still includes the teacher text' );

	$ctx = call_ai_static( 'build_user_prompt', array( array(
		'prompt'        => 'explain',
		'note_title'    => 'Lesson 12',
		'note_context'  => 'some surrounding text',
		'selected_text' => 'ambition',
	) ) );
	ok( contains( $ctx, 'Lesson 12' ), 'note title is included as context' );
	ok( contains( $ctx, 'some surrounding text' ), 'note context is included' );
	ok( contains( $ctx, 'ambition' ), 'selected text is included' );

	$sys = call_ai_static( 'system_instruction', array( 'B1/B2' ) );
	ok( contains( $sys, 'The Blue Tree' ), 'system instruction is The Blue Tree flavoured' );
	ok( contains( $sys, 'B1/B2' ), 'system instruction honours the requested level' );
	$sys_c1 = call_ai_static( 'system_instruction', array( 'C1' ) );
	ok( contains( $sys_c1, 'C1' ), 'system instruction reflects a custom level' );
}
test_ai_build_prompt();

echo "AI Quick Note — request validation (before any API call):\n";
function test_ai_validation() {
	$empty = TBT_Notes_AI_Quick_Note::answer( array( 'prompt' => '   ' ) );
	ok( is_wp_error( $empty ) && $empty->get_error_code() === 'tbt_ai_empty_prompt', 'empty prompt is rejected' );

	$blank = TBT_Notes_AI_Quick_Note::answer( array() );
	ok( is_wp_error( $blank ) && $blank->get_error_code() === 'tbt_ai_empty_prompt', 'missing prompt is rejected' );

	$long = TBT_Notes_AI_Quick_Note::answer( array( 'prompt' => str_repeat( 'a', 2001 ) ) );
	ok( is_wp_error( $long ) && $long->get_error_code() === 'tbt_ai_prompt_too_long', 'overlong prompt is rejected' );
}
test_ai_validation();

echo "Lesson auto-numbering:\n";
function test_lesson_numbering() {
	// Empty class → 1.
	ok( 1 === TBT_Notes_REST::next_lesson_number_from_headers( array() ), 'empty class numbers the first lesson 1' );

	// None start with a digit → 1.
	ok(
		1 === TBT_Notes_REST::next_lesson_number_from_headers( array( 'Lesson Notes — 8 July 2026', 'Warmup' ) ),
		'non-numeric headers are ignored (still 1)'
	);

	// Normal case → max + 1 (order-independent).
	ok(
		8 === TBT_Notes_REST::next_lesson_number_from_headers( array( '1 - a', '7 - b', '3 - c' ) ),
		'next number is the highest leading integer plus one'
	);

	// After a deletion: 3 removed from 1..5 → still max + 1 (= 6), not re-used.
	ok(
		6 === TBT_Notes_REST::next_lesson_number_from_headers( array( '1 - a', '2 - b', '4 - d', '5 - e' ) ),
		'a gap from a deleted lesson is not re-used'
	);

	// Leading whitespace and mixed numeric/non-numeric headers.
	ok(
		13 === TBT_Notes_REST::next_lesson_number_from_headers( array( '  12 - x', 'no number here', '5 - y' ) ),
		'leading whitespace is tolerated and non-numeric headers skipped'
	);

	// The date format matches formatLongDate() in tbt-notes.js (English months).
	$ts = gmmktime( 12, 0, 0, 7, 8, 2026 );
	ok( '8 July 2026' === TBT_Notes_REST::format_long_date( $ts ), 'long date renders as "8 July 2026"' );
	$ts2 = gmmktime( 12, 0, 0, 1, 1, 2026 );
	ok( '1 January 2026' === TBT_Notes_REST::format_long_date( $ts2 ), 'long date renders January correctly' );
}
test_lesson_numbering();

echo "Class extras — sanitising untrusted contributor output:\n";
function test_extras_sanitize() {
	$in = array(
		array(
			'key'   => 'Some_Key!9',
			'label' => "  Grupa <b>x</b>\n",
			'items' => array(
				array(
					'id'       => '12abc',
					'title'    => 'Unit 4 <script>alert(1)</script>',
					'subtitle' => 'Lekcja 23 · 18 elementów',
					'url'      => 'https://thebluetree.pl/example/?item=ab12cd34ef56',
				),
			),
		),
	);
	$out = TBT_Notes_REST::sanitize_extras( $in );

	ok( count( $out ) === 1, 'a well-formed group survives' );
	ok( $out[0]['key'] === 'some_key', 'key is lowercased and stripped to [a-z_]' );
	ok( $out[0]['label'] === 'Grupa x', 'label is text-sanitised' );
	ok( $out[0]['items'][0]['id'] === 12, 'id becomes an int' );
	ok( ! contains( $out[0]['items'][0]['title'], '<script' ), 'title is stripped of markup' );
	ok( $out[0]['items'][0]['subtitle'] === 'Lekcja 23 · 18 elementów', 'subtitle passes through intact' );

	// A group with no usable items must not reach the panel as an empty heading.
	ok( TBT_Notes_REST::sanitize_extras( array( array( 'key' => 'k', 'label' => 'L', 'items' => array() ) ) ) === array(), 'a group with no items is dropped' );

	// A rogue contributor cannot smuggle a script URL through.
	$evil = array(
		array(
			'key'   => 'evil',
			'label' => 'Evil',
			'items' => array(
				array( 'id' => 1, 'title' => 'x', 'url' => 'javascript:alert(1)' ),
				array( 'id' => 2, 'title' => 'y', 'url' => '' ),
			),
		),
	);
	ok( TBT_Notes_REST::sanitize_extras( $evil ) === array(), 'javascript: and empty URLs are dropped, emptying the group' );

	// Nonsense in, empty array out — never a fatal.
	ok( TBT_Notes_REST::sanitize_extras( 'nope' ) === array(), 'a non-array filter return is ignored' );
	ok( TBT_Notes_REST::sanitize_extras( array( 'nope', 5, null ) ) === array(), 'non-array groups are ignored' );
	ok( TBT_Notes_REST::sanitize_extras( array( array( 'key' => '99', 'items' => array( array( 'url' => 'https://x.pl' ) ) ) ) ) === array(), 'a group whose key has no [a-z_] characters is dropped' );

	// Missing optional fields default rather than warn.
	$bare = TBT_Notes_REST::sanitize_extras(
		array( array( 'key' => 'k', 'items' => array( array( 'url' => 'https://x.pl/d' ) ) ) )
	);
	ok( $bare[0]['label'] === '' && $bare[0]['items'][0]['subtitle'] === '' && $bare[0]['items'][0]['id'] === 0, 'absent label/subtitle/id default to empty' );

	// lesson_id anchors an item to a lesson; 0 means "the class as a whole".
	$anchored = TBT_Notes_REST::sanitize_extras(
		array(
			array(
				'key'   => 'k',
				'items' => array(
					array( 'url' => 'https://x.pl/a', 'lesson_id' => '42abc' ),
					array( 'url' => 'https://x.pl/b' ),
					array( 'url' => 'https://x.pl/c', 'lesson_id' => -9 ),
				),
			),
		)
	);
	ok( $anchored[0]['items'][0]['lesson_id'] === 42, 'lesson_id is absint-ed' );
	ok( $anchored[0]['items'][1]['lesson_id'] === 0, 'an absent lesson_id defaults to 0 (not anchored)' );
	ok( $anchored[0]['items'][2]['lesson_id'] === 9, 'a negative lesson_id cannot survive as negative' );

	// action is the optional lesson-row tooltip; absent means "use the generic one".
	$actions = TBT_Notes_REST::sanitize_extras(
		array(
			array( 'key' => 'a', 'action' => 'Pokaż ćwiczenie', 'items' => array( array( 'url' => 'https://x.pl/a' ) ) ),
			array( 'key' => 'b', 'action' => 'Otwórz <b>to</b><script>x</script>', 'items' => array( array( 'url' => 'https://x.pl/b' ) ) ),
			array( 'key' => 'c', 'items' => array( array( 'url' => 'https://x.pl/c' ) ) ),
		)
	);
	ok( $actions[0]['action'] === 'Pokaż ćwiczenie', 'action survives sanitising' );
	ok( ! contains( $actions[1]['action'], '<' ) && contains( $actions[1]['action'], 'Otwórz' ), 'an action with tags is stripped to text' );
	ok( $actions[2]['action'] === '', 'a group without action returns empty' );
}
test_extras_sanitize();

echo "Class extras — contributed SVG icons:\n";
function test_extras_icon() {
	// Our own guards, which run either side of wp_kses (stubbed pass-through).
	ok( TBT_Notes_REST::sanitize_extras_icon( '' ) === '', 'empty icon yields empty' );
	ok( TBT_Notes_REST::sanitize_extras_icon( null ) === '', 'a null icon yields empty' );
	ok( TBT_Notes_REST::sanitize_extras_icon( '<img src=x>' ) === '', 'a non-SVG icon is refused outright' );
	ok( TBT_Notes_REST::sanitize_extras_icon( 'hello <svg></svg>' ) === '', 'markup not starting with <svg> is refused' );
	ok( TBT_Notes_REST::sanitize_extras_icon( '  <svg viewBox="0 0 4 4"><path d="M0 0"/></svg> ' ) !== '', 'a plain SVG survives' );

	// The allowlist itself is the security boundary, so assert its contents —
	// wp_kses is WordPress's own code and is stubbed out here.
	TBT_Notes_REST::sanitize_extras_icon( '<svg></svg>' );
	$allowed = $GLOBALS['__last_kses_allowed'];
	ok( isset( $allowed['svg'], $allowed['path'], $allowed['circle'], $allowed['rect'], $allowed['polygon'], $allowed['g'], $allowed['defs'], $allowed['title'] ), 'shape and geometry elements are allowed' );
	ok( ! isset( $allowed['script'] ), 'script is not allowed' );
	ok( ! isset( $allowed['foreignobject'], $allowed['foreignObject'] ), 'foreignObject is not allowed' );
	ok( ! isset( $allowed['use'] ), 'use is not allowed' );
	ok( ! isset( $allowed['image'], $allowed['a'], $allowed['style'], $allowed['animate'] ), 'image/a/style/animate are not allowed' );
	ok( isset( $allowed['path']['d'], $allowed['circle']['cx'], $allowed['rect']['rx'], $allowed['polygon']['points'] ), 'geometry attributes are allowed' );
	ok( isset( $allowed['svg']['viewbox'] ), 'viewBox is allowed (wp_kses lowercases attribute names)' );

	// No element may carry an event handler or a reference to anything external.
	$bad = array( 'onload', 'onclick', 'onerror', 'onmouseover', 'href', 'xlink:href', 'src', 'style' );
	$leaks = array();
	foreach ( $allowed as $tag => $attrs ) {
		foreach ( $bad as $attr ) {
			if ( isset( $attrs[ $attr ] ) ) {
				$leaks[] = $tag . '/' . $attr;
			}
		}
	}
	ok( empty( $leaks ), 'no on*/href/src/style attribute is allowed anywhere (' . implode( ',', $leaks ) . ')' );

	// The icon rides along on the group.
	$grouped = TBT_Notes_REST::sanitize_extras(
		array( array( 'key' => 'k', 'icon' => '<svg><path d="M0 0"/></svg>', 'items' => array( array( 'url' => 'https://x.pl/d' ) ) ) )
	);
	ok( strpos( $grouped[0]['icon'], '<svg' ) === 0, 'a group icon reaches the panel' );
	$noicon = TBT_Notes_REST::sanitize_extras(
		array( array( 'key' => 'k', 'icon' => '<script>alert(1)</script>', 'items' => array( array( 'url' => 'https://x.pl/d' ) ) ) )
	);
	ok( $noicon[0]['icon'] === '', 'a non-SVG icon is dropped, leaving the built-in glyph' );
}
test_extras_icon();

/* ------------------------------------------------------------------ Search */

echo "\nSearch helpers:\n";
function test_search() {
	ok( TBT_Notes_Search::fold( 'Przełożony ŻÓŁW' ) === 'przelozony zolw', 'fold: ł and Polish accents fold to plain lowercase' );

	ok(
		TBT_Notes_Search::plain_text( '<p>a <span class="tbt-hl-blue">dead</span>line</p><p>next</p>' ) === 'a deadline next',
		'plain_text: a highlight span does not split a word; blocks are spaced'
	);
	ok( TBT_Notes_Search::plain_text( '<p>R&amp;D&nbsp;team</p>' ) === 'R&D team', 'plain_text: decodes &amp; and &nbsp;' );
	ok( TBT_Notes_Search::plain_text( "<p>x\xc2\xa0y</p>" ) === 'x y', 'plain_text: a literal non-breaking space becomes a space' );
	ok( TBT_Notes_Search::plain_text( '<p>one<br>two</p><ul><li>three</li><li>four</li></ul><h2>five</h2>' ) === 'one two three four five', 'plain_text: <br>, list items and headings are word boundaries' );
	ok( ! contains( TBT_Notes_Search::plain_text( '<p><strong>Plan</strong> <em class="x">ahead</em></p>' ), '<' ), 'plain_text: never returns < from markup' );
	ok( TBT_Notes_Search::plain_text( '<p>a &lt;b&gt; c</p>' ) === 'a <b> c', 'plain_text: an escaped < in the text is text' );

	$m = TBT_Notes_Search::match( 'mój bezpośredni przełożony', 'przelozony' );
	ok( is_array( $m ) && 1 === $m['count'], 'match: przelozony finds przełożony' );
	ok( is_array( $m ) && 'przełożony' === $m['match'], 'match: the snippet match is the original text' );
	ok( is_array( $m ) && 'mój bezpośredni ' === $m['before'] && '' === $m['after'], 'match: short text is not cut' );

	$m3 = TBT_Notes_Search::match( 'Deadline one, deadline two and the DEADLINE three', 'deadline' );
	ok( is_array( $m3 ) && 3 === $m3['count'], 'match: counts 3 hits' );
	ok( is_array( $m3 ) && 'Deadline' === $m3['match'], 'match: the first hit keeps its case' );

	ok( null === TBT_Notes_Search::match( TBT_Notes_Search::plain_text( '<p><strong>Plan</strong> ahead</p>' ), 'strong' ), 'match: markup is never matched' );
	ok( null === TBT_Notes_Search::match( 'anything', '   ' ), 'match: an empty query matches nothing' );
	ok( is_array( TBT_Notes_Search::match( 'the deadline for the report', 'The   DEADLINE for' ) ), 'match: query whitespace and case are normalised' );

	$long = str_repeat( 'alpha beta gamma ', 10 ) . 'target' . str_repeat( ' delta epsilon zeta', 10 );
	$ml   = TBT_Notes_Search::match( $long, 'target' );
	ok( is_array( $ml ) && 0 === strpos( $ml['before'], '…' ) && ' ' !== mb_substr( $ml['before'], 1, 1 ), 'match: long text is cut at a word boundary with … before' );
	ok( is_array( $ml ) && '…' === mb_substr( $ml['after'], -1 ) && mb_strlen( $ml['before'] ) <= 50 && mb_strlen( $ml['after'] ) <= 74, 'match: … after, and the context stays near 48/72 characters' );
	ok( is_array( $ml ) && preg_match( '/ (delta|epsilon|zeta)…$/u', $ml['after'] ), 'match: the after context ends on a whole word' );
	ok( is_array( $ml ) && preg_match( '/^…(alpha|beta|gamma) /u', $ml['before'] ), 'match: the before context starts on a whole word' );

	ok( array( 'the', 'dead_ine' ) === TBT_Notes_Search::prefilter_tokens( "I'm the deadline" ), 'prefilter_tokens: short tokens dropped, l becomes _' );
	ok( array( 'prze_ozony' ) === TBT_Notes_Search::prefilter_tokens( 'Przełożony' ), 'prefilter_tokens: ł folds, then becomes _' );
	ok( array() === TBT_Notes_Search::prefilter_tokens( 'a?' ), 'prefilter_tokens: nothing usable gives no tokens' );
	ok( array( 'the' ) === TBT_Notes_Search::prefilter_tokens( 'the THE The' ), 'prefilter_tokens: de-duplicated after folding' );
	ok( 6 === count( TBT_Notes_Search::prefilter_tokens( 'aa bb cc dd ee ff gg hh' ) ), 'prefilter_tokens: capped at 6' );
	foreach ( TBT_Notes_Search::prefilter_tokens( "50% R&D o'clock _x_ \\ 100" ) as $tok ) {
		ok( (bool) preg_match( '/^[\p{L}\p{N}_]+$/u', $tok ), 'prefilter_tokens: token "' . $tok . '" holds only letters, digits and _' );
	}
}
test_search();

echo "\nSearch route:\n";
function test_search_route() {
	TBT_Notes_DB::reset_roster();
	TBT_Notes_DB::set_class( 1, 7 );
	TBT_Notes_DB::set_class( 2, 8 );
	TBT_Notes_DB::$search_calls = array();
	TBT_Notes_DB::$search_rows  = array(
		array( 'id' => 30, 'class_id' => 1, 'header' => '30 - Oct', 'body' => '<p>Pete says the <span class="tbt-hl-blue">deadline</span> for the report.</p>', 'created_at' => '2026-10-03 10:00:00' ),
		array( 'id' => 20, 'class_id' => 2, 'header' => 'Deadline day', 'body' => '<p>Mój bezpośredni przełożony: the deadline for May.</p>', 'created_at' => '2026-10-02 10:00:00' ),
		array( 'id' => 10, 'class_id' => 1, 'header' => '10 - Sep', 'body' => '<p class="the deadline for">nothing here</p><p><strong>Plan</strong> ahead.</p>', 'created_at' => '2026-10-01 10:00:00' ),
	);
	$rest = new TBT_Notes_REST();

	// An ordinary teacher: only their own class, in SQL and in the result.
	$GLOBALS['__current_user'] = 7;
	$GLOBALS['__cur_can']      = array( TBT_NOTES_CAP );
	$out = $rest->search( new WP_REST_Request( array( 'q' => 'the deadline for' ) ) );
	$call = end( TBT_Notes_DB::$search_calls );
	ok( array( 1 ) === $call[0], 'route: a teacher who is not an admin searches only their own classes' );
	ok( array( 'the', 'dead_ine', 'for' ) === $call[1] && 200 === $call[2], 'route: per-token prefilter with a 200-row candidate cap' );
	ok( 1 === $out['total'] && 30 === $out['hits'][0]['lesson_id'], 'route: a phrase across a highlight span is found; a class attribute is not' );
	ok( 'Class 1' === $out['hits'][0]['class_title'] && false === $out['truncated'], 'route: hit carries the class title; not truncated' );
	ok( 'Pete says ' === $out['hits'][0]['snippet']['before'] && 'the deadline for' === $out['hits'][0]['snippet']['match'], 'route: snippet is plain text around the hit' );

	// An administrator: every class.
	$GLOBALS['__cur_can'] = true;
	$out = $rest->search( new WP_REST_Request( array( 'q' => 'przelozony' ) ) );
	$call = end( TBT_Notes_DB::$search_calls );
	ok( array( 1, 2 ) === $call[0], 'route: an administrator searches every class' );
	ok( 1 === $out['total'] && 'przełożony' === $out['hits'][0]['snippet']['match'], 'route: przelozony finds przełożony through the ł wildcard' );

	$out = $rest->search( new WP_REST_Request( array( 'q' => 'deadline' ) ) );
	ok( 2 === $out['total'] && 30 === $out['hits'][0]['lesson_id'], 'route: hits keep the newest-first order' );
	ok( 2 === $out['hits'][1]['count'] && 'deadline' === $out['hits'][1]['snippet']['match'] && 0 === strpos( $out['hits'][1]['snippet']['before'], 'Mój' ), 'route: the header counts, the snippet comes from the note text' );

	$out = $rest->search( new WP_REST_Request( array( 'q' => 'strong' ) ) );
	ok( 0 === $out['total'], 'route: markup words never match' );

	$out = $rest->search( new WP_REST_Request( array( 'q' => 'a?' ) ) );
	ok( 0 === $out['total'] && isset( $out['reason'] ) && 'too_short' === $out['reason'], 'route: a query with no usable token returns too_short' );
	$bad = $rest->search( new WP_REST_Request( array( 'q' => ' x ' ) ) );
	ok( is_wp_error( $bad ), 'route: under 2 characters is rejected' );
	$bad = $rest->search( new WP_REST_Request( array( 'q' => str_repeat( 'a', 101 ) ) ) );
	ok( is_wp_error( $bad ), 'route: over 100 characters is rejected' );

	// The 50-hit cap.
	$rows = array();
	for ( $i = 1; $i <= 60; $i++ ) {
		$rows[] = array( 'id' => $i, 'class_id' => 1, 'header' => 'L' . $i, 'body' => '<p>deadline</p>', 'created_at' => '2026-10-01 10:00:00' );
	}
	TBT_Notes_DB::$search_rows = $rows;
	$out = $rest->search( new WP_REST_Request( array( 'q' => 'deadline' ) ) );
	ok( 50 === $out['total'] && true === $out['truncated'], 'route: stops at 50 hits and says so' );

	// A teacher with no classes gets an empty result, not every class.
	$GLOBALS['__current_user'] = 99;
	$GLOBALS['__cur_can']      = array( TBT_NOTES_CAP );
	$out = $rest->search( new WP_REST_Request( array( 'q' => 'deadline' ) ) );
	ok( 0 === $out['total'] && array() === $out['hits'], 'route: no classes, no hits' );

	TBT_Notes_DB::$search_rows = array();
	TBT_Notes_DB::reset_roster();
	$GLOBALS['__current_user'] = 0;
	$GLOBALS['__cur_can']      = false;
}
test_search_route();

/* --------------------------------------------------------- Example sentences */

/**
 * Call a protected static method on a class by name.
 *
 * @param string $class  Class name.
 * @param string $method Method name.
 * @param array  $args   Positional arguments.
 * @return mixed
 */
function call_protected_static( $class, $method, array $args = array() ) {
	$m = new ReflectionMethod( $class, $method );
	$m->setAccessible( true );
	return $m->invokeArgs( null, $args );
}

echo "Example sentences — strand counts:\n";
function test_examples_strand_counts() {
	$cases = array(
		array( 1, false, 1, 0, 0 ),
		array( 3, false, 2, 1, 0 ),
		array( 5, false, 3, 2, 0 ),
		array( 2, false, 1, 1, 0 ),
		array( 4, true, 1, 1, 2 ),
	);
	foreach ( $cases as $c ) {
		$got = TBT_Notes_Examples::strand_counts( $c[0], $c[1] );
		ok(
			array( 'world' => $c[2], 'everyday' => $c[3], 'profile' => $c[4] ) === $got,
			sprintf( 'strand_counts(%d, %s) = %d/%d/%d', $c[0], $c[1] ? 'true' : 'false', $c[2], $c[3], $c[4] )
		);
	}
}
test_examples_strand_counts();

echo "Example sentences — card groups:\n";
function test_examples_card_group() {
	$cases = array(
		array( 0, false, 'WORLD', 'EVERYDAY' ),
		array( 1, false, 'EVERYDAY', 'WORLD' ),
		array( 0, true, 'PROFILE', 'WORLD' ),
		array( 1, true, 'WORLD', 'EVERYDAY' ),
		array( 2, true, 'PROFILE', 'EVERYDAY' ),
		array( 3, true, 'EVERYDAY', 'WORLD' ),
		array( 4, false, 'WORLD', 'EVERYDAY' ),
		array( 5, true, 'WORLD', 'EVERYDAY' ),
	);
	foreach ( $cases as $c ) {
		$got = TBT_Notes_Examples::card_group( $c[0], $c[1] );
		ok(
			array( 'group' => $c[2], 'fallback' => $c[3] ) === $got,
			sprintf( 'card_group(%d, %s) = %s / %s', $c[0], $c[1] ? 'true' : 'false', $c[2], $c[3] )
		);
	}
}
test_examples_card_group();

echo "Example sentences — rules block:\n";
function test_examples_block() {
	$profile_line = '- PROFILE:';

	$variants = array(
		'counts 3, no profile'       => TBT_Notes_Examples::block( array( 'counts' => TBT_Notes_Examples::strand_counts( 3, false ) ), false ),
		'counts 1, no profile'       => TBT_Notes_Examples::block( array( 'counts' => TBT_Notes_Examples::strand_counts( 1, false ) ), false ),
		'counts 4, profile'          => TBT_Notes_Examples::block( array( 'counts' => TBT_Notes_Examples::strand_counts( 4, true ) ), true ),
		'single PROFILE, profile'    => TBT_Notes_Examples::block( array( 'single' => TBT_Notes_Examples::card_group( 0, true ) ), true ),
		'single WORLD, no profile'   => TBT_Notes_Examples::block( array( 'single' => TBT_Notes_Examples::card_group( 0, false ) ), false ),
		'single EVERYDAY, profile'   => TBT_Notes_Examples::block( array( 'single' => TBT_Notes_Examples::card_group( 3, true ) ), true ),
		'single choose'              => TBT_Notes_Examples::block( array( 'single' => 'choose' ), false ),
	);

	foreach ( $variants as $label => $text ) {
		ok( contains( $text, 'Meaning first' ), "block ({$label}) contains Meaning first" );
		ok( contains( $text, 'no quotations' ), "block ({$label}) contains no quotations" );
	}

	ok( contains( $variants['counts 4, profile'], $profile_line ), 'counts with a profile lists the PROFILE group' );
	ok( contains( $variants['counts 4, profile'], 'WORLD 1, EVERYDAY 1, PROFILE 2' ), 'counts with a profile gives all three numbers' );
	ok( contains( $variants['single PROFILE, profile'], $profile_line ), 'a PROFILE card lists the PROFILE group' );
	ok( ! contains( $variants['counts 3, no profile'], $profile_line ), 'counts without a profile omits the PROFILE group' );
	ok( ! contains( $variants['counts 3, no profile'], 'PROFILE 0' ), 'counts without a profile omits the PROFILE number' );
	ok( ! contains( $variants['single WORLD, no profile'], $profile_line ), 'a WORLD card without a profile omits the PROFILE group' );
	ok( ! contains( $variants['single choose'], $profile_line ), 'choose omits the PROFILE group' );
	ok(
		! contains( TBT_Notes_Examples::block( array( 'counts' => array( 'world' => 1, 'everyday' => 0, 'profile' => 2 ) ), false ), $profile_line ),
		'PROFILE is never listed without a profile, whatever the counts say'
	);

	ok( contains( $variants['counts 1, no profile'], '- WORLD:' ), 'counts 1 lists the WORLD group' );
	ok( ! contains( $variants['counts 1, no profile'], '- EVERYDAY:' ), 'counts omits a group whose count is 0' );

	ok( contains( $variants['single WORLD, no profile'], 'This sentence belongs to the WORLD group' ), 'single names its group' );
	ok( contains( $variants['single WORLD, no profile'], 'use the EVERYDAY group instead' ), 'single names its fallback' );
	ok( contains( $variants['single choose'], 'whichever shows the meaning best' ), 'choose lets the model pick' );
	ok( contains( $variants['counts 3, no profile'], 'Your 3 example sentences' ), 'counts states the total' );
	ok( contains( $variants['counts 3, no profile'], TBT_Notes_Examples::connectors() ), 'the connector list is included' );
	ok( contains( $variants['counts 3, no profile'], '6. Keep it simple.' ), 'rule 6 asks for simple sentences' );
	ok( ! contains( $variants['counts 3, no profile'], 'Most sentences should contain a connector' ), 'no rule demands a connector' );
	ok( ! contains( TBT_Notes_Examples::connectors(), 'while' ), 'the ambiguous "while" is not offered' );

	$forbidden = array( 'Einstein', 'Aurelius', 'Disraeli', 'Chopin', 'Copernicus', 'Mozart', 'Shakespeare', 'Kraków', 'Warsaw', 'Gdańsk', 'Paris', 'London', 'Yellowstone' );
	$clean     = true;
	foreach ( $variants as $label => $text ) {
		foreach ( $forbidden as $name ) {
			if ( contains( $text, $name ) ) {
				$clean = false;
				echo "    found {$name} in block ({$label})\n";
			}
		}
	}
	ok( $clean, 'no block variant names a real person or place (apart from the Skłodowska-Curie rule)' );

	$block = $variants['counts 3, no profile'];
	ok( contains( $block, 'write her full name, Maria Skłodowska-Curie, never "Marie Curie"' ), 'rule 3 asks for her full name' );
	ok( contains( $block, 'choose a different scientist' ), 'rule 3 steers away from Skłodowska-Curie' );
	ok( contains( $block, 'Scientists: draw on the whole range' ), 'rule 3 asks for a range of scientists' );
}
test_examples_block();

echo "Example sentences — learner profile:\n";
function test_examples_profile() {
	TBT_Notes_DB::reset();
	TBT_Notes_DB::reset_roster();

	ok( '' === TBT_Notes_Examples::profile_for_lesson( 1 ), "returns '' when get_profile is unavailable" );

	$reader = function ( $user_id ) {
		return isset( $GLOBALS['__profiles'][ $user_id ] ) ? $GLOBALS['__profiles'][ $user_id ] : '';
	};
	$GLOBALS['__profiles'] = array(
		7 => "Loves  films\nand \"jazz\".",
		8 => 'Group student',
		9 => str_repeat( 'é', 400 ),
	);

	// Lesson with no class_id: '' and no warning.
	TBT_Notes_DB::$lessons[1] = array( 'id' => 1, 'header' => 'L', 'body' => '' );
	$warned = false;
	set_error_handler(
		function () use ( &$warned ) {
			$warned = true;
			return true;
		}
	);
	$out = call_protected_static( 'TBT_Notes_Examples', 'profile_from_lesson', array( 1, $reader ) );
	restore_error_handler();
	ok( '' === $out && ! $warned, "a lesson with no class_id returns '' without a warning" );

	ok( '' === call_protected_static( 'TBT_Notes_Examples', 'profile_from_lesson', array( 404, $reader ) ), "a missing lesson returns ''" );

	TBT_Notes_DB::$lessons[2] = array( 'id' => 2, 'class_id' => 20, 'header' => 'L', 'body' => '' );
	TBT_Notes_DB::set_class( 20, 1, array( 7 ) );
	ok(
		"Loves films and 'jazz'." === call_protected_static( 'TBT_Notes_Examples', 'profile_from_lesson', array( 2, $reader ) ),
		'a one-to-one class gives the profile, whitespace collapsed and double quotes replaced'
	);

	TBT_Notes_DB::set_class( 20, 1, array( 7, 8 ) );
	ok( '' === call_protected_static( 'TBT_Notes_Examples', 'profile_from_lesson', array( 2, $reader ) ), "a group class returns ''" );

	TBT_Notes_DB::set_class( 20, 1, array() );
	ok( '' === call_protected_static( 'TBT_Notes_Examples', 'profile_from_lesson', array( 2, $reader ) ), "an empty class returns ''" );

	TBT_Notes_DB::set_class( 20, 1, array( 9 ) );
	ok( 300 === mb_strlen( call_protected_static( 'TBT_Notes_Examples', 'profile_from_lesson', array( 2, $reader ) ) ), 'the profile is capped at 300 characters' );

	TBT_Notes_DB::set_class( 20, 1, array( 7 ) );
	$not_string = function () {
		return array( 'films' );
	};
	ok( '' === call_protected_static( 'TBT_Notes_Examples', 'profile_from_lesson', array( 2, $not_string ) ), "a non-string profile returns ''" );

	$throws = function () {
		throw new RuntimeException( 'boom' );
	};
	ok( '' === call_protected_static( 'TBT_Notes_Examples', 'profile_from_lesson', array( 2, $throws ) ), "a failing reader returns '' (fail open)" );

	// Class profiles (Notes 1.28.0): the class profile, else one student's, else ''.
	$class_reader = function ( $class_id ) {
		return isset( $GLOBALS['__class_profiles'][ $class_id ] ) ? $GLOBALS['__class_profiles'][ $class_id ] : '';
	};
	$GLOBALS['__class_profiles'] = array( 20 => "Five  engineers,\nlove \"F1\"." );
	$from = function ( $class_reader_arg, $student_reader = null ) use ( $reader ) {
		return call_protected_static( 'TBT_Notes_Examples', 'profile_from_lesson', array( 2, $student_reader ? $student_reader : $reader, $class_reader_arg ) );
	};

	TBT_Notes_DB::set_class( 20, 1, array( 7, 8 ) );
	ok( "Five engineers, love 'F1'." === $from( $class_reader ), 'a group with a class profile gets it, normalised' );

	TBT_Notes_DB::set_class( 20, 1, array( 7 ) );
	ok( "Five engineers, love 'F1'." === $from( $class_reader ), 'a one-to-one class with both profiles gets the class profile' );

	$GLOBALS['__class_profiles'] = array( 20 => "  \n " );
	ok( "Loves films and 'jazz'." === $from( $class_reader ), "a one-to-one class with only the student's profile gets the student's" );

	TBT_Notes_DB::set_class( 20, 1, array( 7, 8 ) );
	ok( '' === $from( $class_reader ), "a group without a class profile returns ''" );

	TBT_Notes_DB::set_class( 20, 1, array( 7 ) );
	ok( "Loves films and 'jazz'." === $from( null ), 'no class reader keeps the one-student rule' );
	TBT_Notes_DB::set_class( 20, 1, array( 7, 8 ) );
	ok( '' === $from( null ), "no class reader: a group still returns ''" );

	TBT_Notes_DB::set_class( 20, 1, array( 7 ) );
	ok( "Loves films and 'jazz'." === $from( $throws ), 'a class reader that throws falls through to the student rule' );
	ok( "Loves films and 'jazz'." === $from( $not_string ), 'a class reader returning a non-string falls through to the student rule' );
	TBT_Notes_DB::set_class( 20, 1, array( 7, 8 ) );
	ok( '' === $from( $throws ), "a class reader that throws, in a group, returns ''" );

	$GLOBALS['__class_profiles'] = array( 20 => str_repeat( 'ż', 400 ) );
	ok( 300 === mb_strlen( $from( $class_reader ) ), 'the class profile is capped at 300 characters' );

	$GLOBALS['__class_profiles'] = array( 20 => 'Class text' );
	ok( 'Class text' === $from( $class_reader, $throws ), 'a class profile is used without asking the student reader' );

	unset( $GLOBALS['__profiles'], $GLOBALS['__class_profiles'] );
	TBT_Notes_DB::reset();
	TBT_Notes_DB::reset_roster();
}
test_examples_profile();

echo "Example sentences — expression-card prompt:\n";
function test_examples_card_prompt() {
	$base = array(
		'term'         => 'reluctant',
		'context'      => 'She was reluctant to leave.',
		'lesson_title' => 'Lesson 3',
		'level'        => 'B1/B2',
	);

	$plain = call_protected_static( 'TBT_Notes_Expression_Cards', 'build_prompt', array( $base + array( 'group' => TBT_Notes_Examples::card_group( 1, false ) ) ) );
	ok( contains( $plain, "Term:\nreluctant" ) && contains( $plain, "Student level:\nB1/B2" ), 'card prompt keeps the term and level sections' );
	ok( contains( $plain, 'Rules for the translation:' ) && contains( $plain, 'Rules for the example sentence:' ), 'card prompt has both rule lists' );
	ok( contains( $plain, 'Meaning first' ), 'card prompt includes the example rules' );
	ok( contains( $plain, 'This sentence belongs to the EVERYDAY group' ), 'card prompt names the card group' );
	ok( ! contains( $plain, 'Learner context' ), 'no profile section without a profile' );
	ok( ! contains( $plain, 'already on other cards' ), 'no used section without other cards' );
	ok( contains( $plain, 'Fill in "group" and "connector"' ), 'card prompt ends with the planning line' );

	$full = call_protected_static(
		'TBT_Notes_Expression_Cards',
		'build_prompt',
		array(
			$base + array(
				'profile' => 'Loves films.',
				'group'   => TBT_Notes_Examples::card_group( 0, true ),
				'used'    => array( 'Although it rained, Pete went out.', 'Sven left early.' ),
			),
		)
	);
	ok( contains( $full, "\"Loves films.\"" ) && contains( $full, 'Never use "you"' ), 'profile section is added with a profile' );
	ok( contains( $full, '- PROFILE:' ), 'a profiled card lists the PROFILE group' );
	ok( contains( $full, "- Although it rained, Pete went out.\n- Sven left early.\n" ), 'used sentences are listed' );
	ok( contains( $full, 'Do not reuse any real person, place or work' ), 'used section asks for no reuse' );
}
test_examples_card_prompt();

echo "AI Quick Note — Example layout + Grammar answers:\n";
function test_ai_example_layout() {
	$numbered = "## SERENDIPITY\n1. Alexander Fleming discovered penicillin by **serendipity**.\n2. In Venice, tourists experience serendipity in hidden alleys.\n3. Kat found her keys by Serendipity.";
	$out = TBT_Notes_AI_Quick_Note::format_examples( $numbered, 'serendipity' );
	ok( "## SERENDIPITY\n> Alexander Fleming discovered penicillin by **serendipity**.\n> In Venice, tourists experience **serendipity** in hidden alleys.\n> Kat found her keys by **Serendipity**." === $out, 'numbered list becomes heading + quotes, term bolded' );

	$bare = TBT_Notes_AI_Quick_Note::format_examples( "Examples:\n- She was **reluctant** to leave.\n> He felt reluctant.", 'reluctant' );
	ok( "## RELUCTANT\n> She was **reluctant** to leave.\n> He felt **reluctant**." === $bare, 'no heading: term used, labels and markers stripped' );

	$word = TBT_Notes_AI_Quick_Note::format_examples( "## CAT\n> The category is wide.", 'cat' );
	ok( "## CAT\n> The category is wide." === $word, 'term is only bolded as a whole word' );

	$empty = TBT_Notes_AI_Quick_Note::format_examples( "## ONLY A HEADING", 'x' );
	ok( "## ONLY A HEADING" === $empty, 'no sentences: answer left as it was (fail open)' );

	$ex = call_ai_static( 'build_user_prompt', array( array( 'prompt' => 'reluctant', 'preset' => 'example' ) ) );
	ok( contains( $ex, 'prefixed with "> "' ) && contains( $ex, 'in bold' ), 'example prompt asks for bold quotes' );

	$gr = call_ai_static( 'build_user_prompt', array( array( 'prompt' => 'used to', 'preset' => 'grammar' ) ) );
	ok( contains( $gr, 'exactly 5 short' ), 'grammar asks for 5 practice items' );
	ok( contains( $gr, 'all five answers' ), 'grammar answers line covers all five' );

	$kept = call_normalize( '<p><strong>Answers:</strong> <span class="tbt-answer-hidden is-shown">1. a, 2. b</span></p>' );
	ok( contains( $kept, 'class="tbt-answer-hidden"' ), 'hidden-answer class survives save' );
	ok( ! contains( $kept, 'is-shown' ), 'runtime is-shown never saves' );
}
test_ai_example_layout();

echo "Example sentences — AI shortcut prompts:\n";
function test_examples_ai_prompts() {
	$example = call_ai_static( 'build_user_prompt', array( array( 'prompt' => 'reluctant', 'preset' => 'example' ) ) );
	ok( contains( $example, 'Meaning first' ), 'example shortcut gets the example rules' );
	ok( contains( $example, 'WORLD 2, EVERYDAY 1' ), 'example shortcut asks for 2 WORLD and 1 EVERYDAY' );
	ok( contains( $example, 'Keep exactly the output format above.' ), 'example shortcut keeps its format' );
	ok( strpos( $example, 'Give exactly 3 natural example sentences' ) < strpos( $example, 'Meaning first' ), 'the preset instruction stays first' );

	$define = call_ai_static( 'build_user_prompt', array( array( 'prompt' => 'reluctant', 'preset' => 'define' ) ) );
	ok( contains( $define, 'whichever shows the meaning best' ), 'define shortcut lets the model choose the group' );

	$compare = call_ai_static( 'build_user_prompt', array( array( 'prompt' => 'a vs b', 'preset' => 'compare' ) ) );
	ok( contains( $compare, 'WORLD 1, EVERYDAY 1' ), 'compare shortcut asks for 1 WORLD and 1 EVERYDAY' );
	$thesaurus = call_ai_static( 'build_user_prompt', array( array( 'prompt' => 'big', 'preset' => 'thesaurus' ) ) );
	ok( contains( $thesaurus, 'WORLD 2, EVERYDAY 1' ), 'thesaurus shortcut asks for 2 WORLD and 1 EVERYDAY' );
	$colloc = call_ai_static( 'build_user_prompt', array( array( 'prompt' => 'task', 'preset' => 'collocations' ) ) );
	ok( contains( $colloc, 'WORLD 3, EVERYDAY 2' ), 'collocations shortcut asks for 3 WORLD and 2 EVERYDAY' );

	foreach ( array( 'grammar', 'translate', '' ) as $preset ) {
		$text = call_ai_static( 'build_user_prompt', array( array( 'prompt' => 'reluctant', 'preset' => $preset ) ) );
		ok( ! contains( $text, 'Meaning first' ), sprintf( '%s gets no example rules', '' === $preset ? 'no shortcut' : $preset ) );
	}
}
test_examples_ai_prompts();

echo "AI Exercise:\n";
function test_ai_exercise() {
	$q = 'TBT_Notes_AI_Quick_Note';

	ok( 'B2' === $q::exercise_level( 'b2' ), 'exercise_level: b2 → B2' );
	foreach ( array( 'C2', '', 'B1/B2' ) as $v ) {
		ok( 'B1' === $q::exercise_level( $v ), sprintf( 'exercise_level: "%s" → B1', $v ) );
	}

	ok( 'story' === $q::exercise_type( 'Story' ), 'exercise_type: Story → story' );
	ok( 'items' === $q::exercise_type( 'transform' ), 'exercise_type: transform → items' );

	ok( 3 === $q::exercise_count( 2 ), 'exercise_count: 2 → 3' );
	ok( 9 === $q::exercise_count( 12 ), 'exercise_count: 12 → 9' );
	ok( 6 === $q::exercise_count( 'x' ), 'exercise_count: x → 6' );
	ok( 7 === $q::exercise_count( '7' ), "exercise_count: '7' → 7" );

	$raw = "## PAST SIMPLE OR PAST CONTINUOUS\n"
		. "*Put the verbs in brackets into the past simple or the past continuous.*\n"
		. "▶ Example: I {{was reading}} (read) when you called.\n"
		. "1. I {{was cooking}} (cook) dinner when the phone rang.\n"
		. "2. Sven {{broke}} (break) his arm while he was skiing.\n\n\n\n"
		. "**Answers:** 1. went, 2. broke\n"
		. "Key: 1. was cooking";
	$out = $q::format_exercise( $raw );
	ok( ! contains( $out, 'Answers:' ), 'format_exercise removes the **Answers:** line' );
	ok( ! contains( $out, 'Key:' ), 'format_exercise removes the Key: line' );
	ok( ! contains( $out, '▶' ) && ! contains( $out, 'was reading' ), 'format_exercise removes the ▶ example line' );
	ok( contains( $out, '{{was cooking}}' ) && contains( $out, '{{broke}}' ), 'format_exercise keeps every gap token' );
	ok( 0 === strpos( $out, '## PAST SIMPLE OR PAST CONTINUOUS' ), 'format_exercise keeps the heading' );
	ok( ! contains( $out, "\n\n\n" ), 'format_exercise collapses blank-line runs' );
	$plain = "## NO GAPS\nAnswers: 1. x";
	ok( $plain === $q::format_exercise( $plain ), 'format_exercise: no tokens → unchanged' );

	$choices = $q::preset_choices();
	$last    = end( $choices );
	ok( 'exercise' === $last['key'], 'preset_choices() ends with exercise' );
	ok( in_array( 'tbt-answer-gap', TBT_Notes_Sanitizer::allowed_classes(), true ), 'allowed_classes() contains tbt-answer-gap' );
	$gap = call_normalize( '<ol><li>I <span class="tbt-answer-gap is-shown">was cooking</span> (cook) dinner.</li></ol>' );
	ok( contains( $gap, 'class="tbt-answer-gap"' ), 'exercise gap class survives save' );
	ok( ! contains( $gap, 'is-shown' ), 'a shown gap saves hidden' );

	$dlg = call_ai_static( 'build_user_prompt', array( array(
		'prompt'         => 'past simple vs past continuous',
		'preset'         => 'exercise',
		'exercise_type'  => 'dialogue',
		'exercise_count' => '5',
	) ) );
	ok( contains( $dlg, 'exactly 5 gaps' ), 'exercise dialogue prompt asks for exactly 5 gaps' );
	ok( contains( $dlg, 'Alita, Pete, Sven, Kat' ), 'exercise dialogue prompt names the characters' );
	ok( contains( $dlg, 'double curly braces' ), 'exercise prompt carries the base text' );
	ok( ! contains( $dlg, 'Meaning first' ), 'exercise gets no shared example rules' );

	$items = call_ai_static( 'build_user_prompt', array( array(
		'prompt'         => 'articles',
		'preset'         => 'exercise',
		'exercise_type'  => 'items',
		'exercise_count' => '4',
	) ) );
	ok( contains( $items, 'exactly 4 numbered sentences' ), 'exercise items prompt asks for exactly 4 numbered sentences' );

	$story = call_ai_static( 'build_user_prompt', array( array( 'prompt' => 'x', 'preset' => 'exercise', 'exercise_type' => 'story' ) ) );
	ok( contains( $story, 'single paragraph' ) && contains( $story, 'exactly 6 gaps' ), 'exercise story prompt defaults to 6 gaps' );
}
test_ai_exercise();

echo "Multi-class membership (1.27.0):\n";
function test_multi_class() {
	$teacher   = 10;
	$other     = 12;
	$kamila    = 30;
	$tie       = 31;
	$late_home = 32;
	$loner     = 33;

	$GLOBALS['__user_can'] = array(
		$teacher => array( 'manage_tbt_notes' ),
		$other   => array( 'manage_tbt_notes' ),
	);
	$GLOBALS['__users']      = array( $kamila => 'Kamila', $tie => 'Tomasz', $late_home => 'Lena', $loner => 'Olek' );
	$GLOBALS['__transients'] = array();

	TBT_Notes_DB::reset_roster();
	TBT_Notes_DB::set_class( 1, $teacher, array( $kamila ) ); // her 1-2-1, joined first
	TBT_Notes_DB::set_class( 2, $other, array() );            // E4P2, another teacher's
	TBT_Notes_DB::set_class( 3, $teacher, array() );          // a class she is not in
	TBT_Notes_DB::set_class( 4, $teacher, array( $tie ) );    // same join moment as 5
	TBT_Notes_DB::set_class( 5, $teacher, array( $tie, $late_home ) );

	/* ---- Joining ---- */

	ok( TBT_Notes_DB::add_student_to_class( 2, $kamila ) === true, 'a student in a class can join a second class' );
	ok( TBT_Notes_DB::is_student_of_class( 1, $kamila ) && TBT_Notes_DB::is_student_of_class( 2, $kamila ), 'both memberships exist' );

	$joined  = TBT_Notes_DB::$joined[2][ $kamila ];
	$members = count( TBT_Notes_DB::get_student_ids_for_class( 2 ) );
	ok( TBT_Notes_DB::add_student_to_class( 2, $kamila ) === true, 'joining the same class again still answers true' );
	ok( count( TBT_Notes_DB::get_student_ids_for_class( 2 ) ) === $members, 'joining the same class again adds no row' );
	ok( TBT_Notes_DB::$joined[2][ $kamila ] === $joined, 'joining the same class again keeps the original join date' );

	/* ---- Home class and order ---- */

	ok( TBT_Notes_DB::get_class_id_of_student( $kamila ) === 1, 'home class = earliest join' );
	ok( (int) TBT_Notes_DB::get_class_for_student( $kamila )['id'] === 1, 'get_class_for_student() answers with the home class' );
	ok( TBT_Notes_DB::get_class_ids_of_student( $kamila ) === array( 1, 2 ), 'class ids: home first, then by join date' );
	ok( array_column( TBT_Notes_DB::get_classes_for_student( $kamila ), 'id' ) === array( 1, 2 ), 'classes: the same order as the ids' );
	ok( TBT_Notes_DB::get_class_ids_of_student( $tie ) === array( 4, 5 ), 'same join moment: lower class_id first' );

	TBT_Notes_DB::add_student_to_class( 4, $late_home );
	ok( TBT_Notes_DB::get_class_ids_of_student( $late_home ) === array( 5, 4 ), 'join date beats class_id: an earlier join is home' );
	ok( TBT_Notes_DB::get_class_id_of_student( $late_home ) === 5, 'joining a lower-numbered class later does not move the home class' );
	ok( TBT_Notes_DB::get_class_ids_of_student( $loner ) === array(), 'a student in no class has no class ids' );

	/* ---- record(): one row, under the home class or a class she is in ---- */

	$clean = TBT_Notes_Activity_REST::sanitize_payload( array( 'tool' => 'drill', 'object_ref' => 'd1' ) );

	$before = count( TBT_Notes_DB::$activity );
	$id     = TBT_Notes_Activity_REST::record( $kamila, $clean );
	$row    = TBT_Notes_DB::$activity[ $id ];
	ok( count( TBT_Notes_DB::$activity ) === $before + 1, 'a completion by a student in two classes is one row, not one per class' );
	ok( 1 === $row['class_id'] && $teacher === $row['teacher_id'], 'no hint: the row takes her home class and its teacher' );

	$row = TBT_Notes_DB::$activity[ TBT_Notes_Activity_REST::record( $kamila, $clean, null, 2 ) ];
	ok( 2 === $row['class_id'] && $other === $row['teacher_id'], 'a hint she belongs to: that class and its teacher' );

	$row = TBT_Notes_DB::$activity[ TBT_Notes_Activity_REST::record( $kamila, $clean, null, 3 ) ];
	ok( 1 === $row['class_id'], 'a hint she does not belong to: the home class' );

	$row = TBT_Notes_DB::$activity[ TBT_Notes_Activity_REST::record( $kamila, $clean, null, 9999 ) ];
	ok( 1 === $row['class_id'], 'a hint naming no class: the home class' );

	$row = TBT_Notes_DB::$activity[ TBT_Notes_Activity_REST::record( $loner, $clean, null, 2 ) ];
	ok( 0 === $row['class_id'] && 0 === $row['teacher_id'], 'a student in no class stays class 0, hint or no hint' );

	$id = TBT_Notes_API::record_activity( array( 'user_id' => $kamila, 'tool' => 'homework', 'object_ref' => '7', 'class_id' => 2 ) );
	ok( 2 === TBT_Notes_DB::$activity[ $id ]['class_id'], 'record_activity() passes class_id through as the hint' );
	$id = TBT_Notes_API::record_activity( array( 'user_id' => $kamila, 'tool' => 'homework', 'object_ref' => '8', 'class_id' => 3 ) );
	ok( 1 === TBT_Notes_DB::$activity[ $id ]['class_id'], 'record_activity() with a class she is not in: the home class' );
	$id = TBT_Notes_API::record_activity( array( 'user_id' => $kamila, 'tool' => 'homework', 'object_ref' => '9' ) );
	ok( 1 === TBT_Notes_DB::$activity[ $id ]['class_id'], 'record_activity() without class_id: the home class' );

	$spoof = TBT_Notes_Activity_REST::sanitize_payload( array( 'tool' => 'drill', 'object_ref' => 'd2', 'class_id' => 2 ) );
	ok( ! array_key_exists( 'class_id', $spoof ), 'the browser payload still carries no class' );

	/* ---- Presence: written to every class, cleared from every class ---- */

	$api = new TBT_Notes_Activity_REST();
	$GLOBALS['__current_user'] = $kamila;
	$api->post_presence();
	ok(
		get_transient( TBT_Notes_Activity_REST::presence_key( 1, $kamila ) ) && get_transient( TBT_Notes_Activity_REST::presence_key( 2, $kamila ) ),
		'the heartbeat writes her presence to both classes'
	);
	ok( ! get_transient( TBT_Notes_Activity_REST::presence_key( 3, $kamila ) ), 'and to no class she is not in' );

	$api->create_activity( new WP_REST_Request( array( 'tool' => 'drill', 'object_ref' => 'd3' ) ) );
	ok(
		! get_transient( TBT_Notes_Activity_REST::presence_key( 1, $kamila ) ) && ! get_transient( TBT_Notes_Activity_REST::presence_key( 2, $kamila ) ),
		'completion clears her presence in both classes'
	);

	$GLOBALS['__current_user'] = $loner;
	$refused = $api->post_presence();
	ok( is_wp_error( $refused ) && 'tbt_notes_no_class' === $refused->get_error_code(), 'a student in no class: the same 403 as before' );

	/* ---- The panel reads by membership ---- */

	$a_row = TBT_Notes_DB::$activity[ TBT_Notes_Activity_REST::record( $kamila, $clean ) ];
	ok( 1 === $a_row['class_id'], 'fixture: a row whose class_id is A (her home class)' );
	ok( in_array( $a_row['id'], array_column( TBT_Notes_DB::get_activity_for_class( 2 ), 'id' ), true ), "class B's activity includes her row whose class_id is A" );

	$GLOBALS['__current_user'] = $kamila;
	$api->post_presence();
	$GLOBALS['__current_user'] = $other;
	$panel = $api->get_activity( new WP_REST_Request( array( 'class_id' => 2 ) ) );
	ok( in_array( $a_row['id'], array_column( $panel['activity'], 'id' ), true ), "class B's panel shows her row from class A" );
	ok( in_array( $kamila, $panel['presence'], true ), "class B's panel shows her working" );
	ok( $panel['last_id'] >= $a_row['id'], "class B's poll cursor covers her row" );

	/* ---- Roster visibility: any of her classes ---- */

	$GLOBALS['__current_user'] = $other;
	ok( TBT_Notes_Roster::current_user_may_see( $kamila ) === true, 'the teacher of her second class may see her' );
	$GLOBALS['__current_user'] = $teacher;
	ok( TBT_Notes_Roster::current_user_may_see( $kamila ) === true, 'the teacher of her home class may see her' );

	/* ---- Removing ---- */

	TBT_Notes_DB::remove_student_from_class( 1, $kamila );
	ok( TBT_Notes_DB::get_class_ids_of_student( $kamila ) === array( 2 ), 'removing her from A keeps B' );
	ok( TBT_Notes_DB::get_class_id_of_student( $kamila ) === 2, 'B becomes her home class' );
	ok( ! in_array( $kamila, TBT_Notes_DB::get_student_ids_for_class( 1 ), true ), "she is gone from A's roster" );
	ok( TBT_Notes_Roster::current_user_may_see( $kamila ) === false, 'A\'s teacher, teaching none of her classes now, no longer sees her' );

	TBT_Notes_DB::add_student_to_class( 1, $kamila );
	TBT_Notes_DB::delete_class( 1 );
	ok( TBT_Notes_DB::get_class_ids_of_student( $kamila ) === array( 2 ), 'deleting class A keeps B' );

	$GLOBALS['__current_user'] = 0;
	$GLOBALS['__transients']   = array();
}
test_multi_class();

/* ----------------------------------------------------------------- Summary */

echo "\n----------------------------------------\n";
echo 'Passed: ' . $GLOBALS['__pass'] . '  Failed: ' . $GLOBALS['__fail'] . "\n";
exit( $GLOBALS['__fail'] > 0 ? 1 : 0 );
