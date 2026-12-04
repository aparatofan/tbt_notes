<?php
/**
 * REST API for live activity.
 *
 * Three routes, with three different threat models:
 *
 * - POST /activity is the one untrusted write in this feature. A student posts
 *   their own completed work. Nothing about who they are, which class they are
 *   in, or whose teacher sees it is taken from the payload — all of it is
 *   resolved server-side from the session and the membership table. This
 *   follows TBT_Notes_REST::can_read_lesson(), where the permission callback
 *   proves visibility and the handler re-checks everything it depends on, and
 *   the learning-history write (inc/post-operations.php), whose rule is that
 *   the user is the session and never the request.
 *
 * - GET /activity is the teacher poll, gated on the roster resolver.
 *
 * - POST /activity/presence is a heartbeat that writes to a transient and
 *   never to the database. A twelve-person class beating every twenty seconds
 *   would otherwise produce thousands of worthless rows an hour.
 *
 * Cookie-authenticated requests are nonce protected by WordPress core: an
 * invalid or missing X-WP-Nonce makes rest_cookie_check_errors() reject the
 * request before any callback here runs, which is what makes
 * is_user_logged_in() meaningful in a REST context. That is the same
 * protection every other Notes route relies on, and re-checking a nonce from
 * the body here would both duplicate it and break non-cookie authentication.
 *
 * @package TBT_Notes
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Class TBT_Notes_Activity_REST
 */
class TBT_Notes_Activity_REST {

	/**
	 * Rows returned by one poll.
	 */
	const POLL_LIMIT = 50;

	/**
	 * How long a heartbeat counts as "still working", in seconds. Three times
	 * the twenty-second beat, so one dropped request does not blank a student.
	 */
	const PRESENCE_TTL = 60;

	/**
	 * Window in which a repeat of the same completion is refused, in seconds.
	 */
	const DUPLICATE_WINDOW = 10;

	/**
	 * Hook route registration.
	 */
	public function register() {
		add_action( 'rest_api_init', array( $this, 'register_routes' ) );
	}

	/**
	 * Register the activity routes under the plugin namespace.
	 */
	public function register_routes() {
		$ns = TBT_NOTES_REST_NAMESPACE;

		register_rest_route(
			$ns,
			'/activity',
			array(
				array(
					'methods'             => WP_REST_Server::READABLE,
					'callback'            => array( $this, 'get_activity' ),
					'permission_callback' => array( $this, 'can_read_class_activity' ),
				),
				array(
					'methods'             => WP_REST_Server::CREATABLE,
					'callback'            => array( $this, 'create_activity' ),
					'permission_callback' => array( $this, 'require_login' ),
				),
			)
		);

		register_rest_route(
			$ns,
			'/activity/presence',
			array(
				'methods'             => WP_REST_Server::CREATABLE,
				'callback'            => array( $this, 'post_presence' ),
				'permission_callback' => array( $this, 'require_login' ),
			)
		);
	}

	/* --------------------------------------------------------------------- *
	 * Permission
	 * --------------------------------------------------------------------- */

	/**
	 * Require a logged-in user. No nopriv twin exists for any route here.
	 *
	 * @return true|WP_Error
	 */
	public function require_login() {
		if ( ! is_user_logged_in() ) {
			return new WP_Error( 'tbt_notes_unauthenticated', __( 'You must be logged in.', 'tbt-notes' ), array( 'status' => 401 ) );
		}
		return true;
	}

	/**
	 * May the current user poll this class?
	 *
	 * Answered by the roster resolver rather than by comparing a teacher_id
	 * here. The no-cache headers are sent from this callback because it runs
	 * before the handler on every request, including the ones that never reach
	 * a handler: a cached 403 is as damaging as a cached feed.
	 *
	 * @param WP_REST_Request $request Request.
	 * @return true|WP_Error
	 */
	public function can_read_class_activity( WP_REST_Request $request ) {
		$this->no_cache_headers();

		if ( ! is_user_logged_in() ) {
			return new WP_Error( 'tbt_notes_unauthenticated', __( 'You must be logged in.', 'tbt-notes' ), array( 'status' => 401 ) );
		}

		$class_id = (int) $request->get_param( 'class_id' );
		if ( $class_id <= 0 ) {
			return new WP_Error( 'tbt_notes_bad_request', __( 'A class is required.', 'tbt-notes' ), array( 'status' => 400 ) );
		}

		if ( ! TBT_Notes_Roster::current_user_may_see_class( $class_id ) ) {
			return new WP_Error( 'tbt_notes_forbidden', __( 'You are not allowed to view this class.', 'tbt-notes' ), array( 'status' => 403 ) );
		}

		return true;
	}

	/* --------------------------------------------------------------------- *
	 * Handlers
	 * --------------------------------------------------------------------- */

	/**
	 * Record the current user's completed work.
	 *
	 * The user is the session; the class and its teacher come from the
	 * membership table, never from the payload. A student who is in no class
	 * is recorded without one (class 0, teacher 0), so their work still
	 * reaches TBT Results. A teacher or administrator who is in no class is
	 * not recorded at all. Both rules live in record().
	 *
	 * @param WP_REST_Request $request Request.
	 * @return WP_REST_Response|WP_Error
	 */
	public function create_activity( WP_REST_Request $request ) {
		$user_id = get_current_user_id();

		$clean = self::sanitize_payload( (array) $request->get_params() );

		$guard = self::duplicate_key( $user_id, $clean['tool'], $clean['object_ref'] );
		if ( get_transient( $guard ) ) {
			return new WP_Error(
				'tbt_notes_duplicate',
				__( 'That work was just recorded.', 'tbt-notes' ),
				array( 'status' => 429 )
			);
		}

		$id = self::record( $user_id, $clean );
		if ( is_wp_error( $id ) ) {
			return $id;
		}

		set_transient( $guard, 1, self::DUPLICATE_WINDOW );

		// The heartbeat stops at completion, so clear the student's presence
		// rather than leaving them reading as "working" for another minute.
		// Presence is per class, and she has it in every class she is in; a
		// student in no class never had any.
		foreach ( TBT_Notes_DB::get_class_ids_of_student( $user_id ) as $class_id ) {
			delete_transient( self::presence_key( $class_id, $user_id ) );
		}

		return rest_ensure_response(
			array(
				'id'       => $id,
				'recorded' => true,
			)
		);
	}

	/**
	 * The one recording path: the browser route and the PHP API both end here.
	 *
	 * The caller has already proved who $user_id is: the route takes it from
	 * the session, and a PHP caller is trusted code that must never take it
	 * from a browser. Everything else about the row — class, teacher, name —
	 * is resolved here.
	 *
	 * One row per completion, never one per class: a student in several
	 * classes is recorded once, under one class, so nothing that pays per row
	 * pays twice. The Class Progress panel reads by membership, so the row
	 * still shows in every class she is in.
	 *
	 * @param int         $user_id    The student.
	 * @param array       $clean      Output of sanitize_payload().
	 * @param string|null $created_at UTC 'Y-m-d H:i:s', or null for now.
	 * @param int         $class_hint A class a trusted PHP caller says the work
	 *                                belongs to (since 1.27.0). Used only when
	 *                                she is a member of it; otherwise, and by
	 *                                default, her home class. The browser route
	 *                                never passes one.
	 * @return int|WP_Error Inserted row ID.
	 */
	public static function record( int $user_id, array $clean, ?string $created_at = null, int $class_hint = 0 ) {
		$user = $user_id > 0 ? get_userdata( $user_id ) : false;
		if ( ! $user ) {
			return new WP_Error( 'tbt_notes_bad_user', __( 'That user does not exist.', 'tbt-notes' ), array( 'status' => 400 ) );
		}

		if ( '' === ( $clean['tool'] ?? '' ) || '' === ( $clean['object_ref'] ?? '' ) ) {
			return new WP_Error( 'tbt_notes_bad_request', __( 'A tool and an object reference are required.', 'tbt-notes' ), array( 'status' => 400 ) );
		}

		// A post reference that does not resolve is dropped rather than
		// refused: the completion really happened, only the link is junk.
		$post_id = (int) ( $clean['post_id'] ?? 0 );
		if ( $post_id > 0 && ! get_post( $post_id ) ) {
			$post_id = 0;
		}

		// The class and its teacher come from the membership table: the
		// hinted class when she is in it, else her home class. A student in no
		// class is recorded without one; nobody's class panel reads class 0. A
		// teacher or administrator in no class is someone trying a tool, not a
		// learner, and stays unrecorded.
		$class = null;
		if ( $class_hint > 0 && TBT_Notes_DB::is_student_of_class( $class_hint, $user_id ) ) {
			$class = TBT_Notes_DB::get_class( $class_hint );
		}
		if ( ! $class ) {
			$class = TBT_Notes_DB::get_class_for_student( $user_id );
		}
		if ( $class ) {
			$class_id   = (int) $class['id'];
			$teacher_id = (int) $class['teacher_id'];
		} elseif ( TBT_Notes_Capabilities::user_can_manage( $user_id ) ) {
			return new WP_Error( 'tbt_notes_no_class', __( 'You are not in a class.', 'tbt-notes' ), array( 'status' => 403 ) );
		} else {
			$class_id   = 0;
			$teacher_id = 0;
		}

		$name = trim( (string) $user->display_name );

		// Resolved here rather than left to the insert, so the row handed to
		// listeners carries the time that was actually stored.
		$created_at = self::valid_created_at( $created_at );
		if ( null === $created_at ) {
			$created_at = gmdate( 'Y-m-d H:i:s' );
		}

		$row = array(
			'user_id'          => $user_id,
			'class_id'         => $class_id,
			'teacher_id'       => $teacher_id,
			'student_name'     => self::clip( $name, 190 ),
			'tool'             => $clean['tool'],
			'object_ref'       => $clean['object_ref'],
			'object_title'     => (string) ( $clean['object_title'] ?? '' ),
			'post_id'          => $post_id,
			'event'            => 'completed',
			'score'            => $clean['score'] ?? null,
			'score_max'        => $clean['score_max'] ?? null,
			'duration_seconds' => $clean['duration_seconds'] ?? null,
			'created_at'       => $created_at,
		);

		$id = TBT_Notes_DB::insert_activity( $row );
		if ( ! $id ) {
			return new WP_Error( 'tbt_notes_write_failed', __( 'Could not record that work.', 'tbt-notes' ), array( 'status' => 500 ) );
		}

		$row['id'] = (int) $id;

		/**
		 * Fires after a row is added to the activity log, from either the
		 * browser route or tbt_notes_record_activity().
		 *
		 * @since 1.22.0
		 *
		 * @param int   $id  Inserted row ID.
		 * @param array $row The inserted row, with `id` added.
		 */
		do_action( 'tbt_notes_activity_recorded', (int) $id, $row );

		return (int) $id;
	}

	/**
	 * The class's recent activity, plus who is working right now.
	 *
	 * @param WP_REST_Request $request Request.
	 * @return WP_REST_Response
	 */
	public function get_activity( WP_REST_Request $request ) {
		$this->no_cache_headers();

		$class_id = (int) $request->get_param( 'class_id' );
		$since    = self::parse_since( $request->get_param( 'since' ) );

		$rows = TBT_Notes_DB::get_activity_for_class( $class_id, $since['id'], $since['time'], self::POLL_LIMIT );

		// Newest first, so the first row carries the highest ID. On a poll that
		// returns nothing the cursor has to come from the table, or a client
		// starting on a quiet class would re-ask from zero forever.
		$last_id = $rows ? (int) $rows[0]['id'] : TBT_Notes_DB::get_latest_activity_id( $class_id );

		$out = array(
			'class_id'        => $class_id,
			'activity'        => $rows,
			'presence'        => self::presence_for_class( $class_id ),
			'last_id'         => $last_id,
			'server_time'     => gmdate( 'Y-m-d H:i:s' ),
			// Counted server-side rather than tallied from `activity`: the poll is
			// capped at POLL_LIMIT rows, so a client adding up what it has seen
			// would undercount a busy class and a panel opened mid-lesson would
			// start from whatever one response happened to carry. It travels on
			// every GET, not only the seeded one — a later poll returns no rows at
			// all on a quiet minute and the count still has to be right.
			'completed_today' => TBT_Notes_DB::count_activity_today( $class_id ),
		);

		// The roster is asked for explicitly rather than sent every time. A
		// panel needs it to show who has not started, but names do not change
		// between two polls five seconds apart, and shipping them on every one
		// would be a get_users() per poll for the life of the lesson.
		if ( $request->get_param( 'roster' ) ) {
			$out['students'] = TBT_Notes_Roster::students_in_class( $class_id );
		}

		return rest_ensure_response( $out );
	}

	/**
	 * Note that the current user is still working.
	 *
	 * Takes no payload: the user is the session, and the classes are every
	 * one they belong to, so a student in two classes reads as working in
	 * both panels. Writes transients and never a row.
	 *
	 * @return WP_REST_Response|WP_Error
	 */
	public function post_presence() {
		$user_id = get_current_user_id();

		$class_ids = TBT_Notes_DB::get_class_ids_of_student( $user_id );
		if ( ! $class_ids ) {
			return new WP_Error( 'tbt_notes_no_class', __( 'You are not in a class.', 'tbt-notes' ), array( 'status' => 403 ) );
		}

		foreach ( $class_ids as $class_id ) {
			set_transient( self::presence_key( $class_id, $user_id ), time(), self::PRESENCE_TTL );
		}

		return rest_ensure_response( array( 'ok' => true ) );
	}

	/* --------------------------------------------------------------------- *
	 * Presence storage
	 * --------------------------------------------------------------------- */

	/**
	 * Transient name for one student's heartbeat in one class.
	 *
	 * One key per student rather than one map per class on purpose. A single
	 * per-class transient would have every student in a twelve-person lesson
	 * doing a read-modify-write of the same value every twenty seconds, and
	 * lost updates there read on the panel as a student who stopped working.
	 * Per-student keys cannot collide; the cost is one read per student per
	 * poll, bounded by class size.
	 *
	 * @param int $class_id Class ID.
	 * @param int $user_id  Student user ID.
	 * @return string
	 */
	public static function presence_key( $class_id, $user_id ) {
		return 'tbtn_pres_' . (int) $class_id . '_' . (int) $user_id;
	}

	/**
	 * Guard key for a repeated completion.
	 *
	 * @param int    $user_id    Student user ID.
	 * @param string $tool       Tool slug.
	 * @param string $object_ref Tool's own identifier.
	 * @return string
	 */
	public static function duplicate_key( $user_id, $tool, $object_ref ) {
		return 'tbtn_act_' . md5( (int) $user_id . '|' . $tool . '|' . $object_ref );
	}

	/**
	 * The students in a class with a live heartbeat.
	 *
	 * The transient's own expiry is the test: if it is still there, the beat
	 * was within PRESENCE_TTL seconds.
	 *
	 * @param int $class_id Class ID.
	 * @return int[] User IDs.
	 */
	protected static function presence_for_class( $class_id ) {
		$out = array();
		foreach ( TBT_Notes_DB::get_student_ids_for_class( $class_id ) as $user_id ) {
			if ( get_transient( self::presence_key( $class_id, $user_id ) ) ) {
				$out[] = (int) $user_id;
			}
		}
		return $out;
	}

	/* --------------------------------------------------------------------- *
	 * Input
	 * --------------------------------------------------------------------- */

	/**
	 * Normalise an activity payload.
	 *
	 * Everything the caller may send, and nothing else: user, class, teacher,
	 * name and event are all decided server-side, and `meta` has no producer
	 * yet so it is not accepted from the browser either. Required fields come
	 * back as '' when absent; the caller decides what to do about that.
	 *
	 * @param array $raw Raw request params.
	 * @return array
	 */
	public static function sanitize_payload( array $raw ) {
		return array(
			'tool'             => self::clip( self::slug( $raw['tool'] ?? '' ), 20 ),
			'object_ref'       => self::clip( sanitize_text_field( (string) ( $raw['object_ref'] ?? '' ) ), 64 ),
			'object_title'     => self::clip( sanitize_text_field( (string) ( $raw['object_title'] ?? '' ) ), 190 ),
			'post_id'          => absint( $raw['post_id'] ?? 0 ),
			'score'            => self::nullable_uint( $raw['score'] ?? null ),
			'score_max'        => self::nullable_uint( $raw['score_max'] ?? null ),
			'duration_seconds' => self::nullable_uint( $raw['duration_seconds'] ?? null ),
		);
	}

	/**
	 * Reduce a value to a lowercase slug.
	 *
	 * Not an allowlist: Drag & Drop and Matching Games will post their own
	 * tool names in later phases, and a list here would have to be edited for
	 * each. The column is twenty characters and the shape is fixed, which is
	 * what stops junk without deciding the vocabulary early.
	 *
	 * @param mixed $value Raw value.
	 * @return string
	 */
	protected static function slug( $value ) {
		return preg_replace( '/[^a-z0-9_-]/', '', strtolower( (string) $value ) );
	}

	/**
	 * A non-negative integer, or null when there is no value to store.
	 *
	 * '' and a missing key both mean "this tool has no such number", which is
	 * not the same claim as zero — a deck completed with a score of 0 is a
	 * real result. Clamped to the column's range so an absurd value cannot
	 * fail the insert.
	 *
	 * @param mixed $value Raw value.
	 * @return int|null
	 */
	protected static function nullable_uint( $value ) {
		if ( null === $value || '' === $value || is_array( $value ) || ! is_numeric( $value ) ) {
			return null;
		}
		return max( 0, min( 4294967295, (int) $value ) );
	}

	/**
	 * A caller-supplied completion time, or null when it cannot be trusted.
	 *
	 * Accepts only a UTC 'Y-m-d H:i:s' string that names a real moment (no
	 * 30 February) and is not more than a minute ahead of the server's clock.
	 * Only the PHP API passes a time, so Test Maker can copy past attempts
	 * across with their real dates; the browser route never does.
	 *
	 * @param mixed $value Raw value.
	 * @return string|null
	 */
	public static function valid_created_at( $value ): ?string {
		if ( ! is_string( $value ) || ! preg_match( '/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/', $value ) ) {
			return null;
		}

		$utc  = new DateTimeZone( 'UTC' );
		$date = DateTime::createFromFormat( '!Y-m-d H:i:s', $value, $utc );

		// createFromFormat() rolls 30 February over into March; a round trip
		// that does not come back unchanged was never a real date.
		if ( ! $date || $date->format( 'Y-m-d H:i:s' ) !== $value ) {
			return null;
		}

		if ( $date->getTimestamp() > time() + 60 ) {
			return null;
		}

		return $value;
	}

	/**
	 * Cut a string to a column width without splitting a multibyte character.
	 *
	 * @param string $value Value.
	 * @param int    $limit Maximum length.
	 * @return string
	 */
	protected static function clip( $value, $limit ) {
		$value = (string) $value;
		return function_exists( 'mb_substr' ) ? mb_substr( $value, 0, $limit ) : substr( $value, 0, $limit );
	}

	/**
	 * Read the `since` cursor.
	 *
	 * An integer is a row ID and is exact. Anything else is treated as a UTC
	 * datetime, which is second-resolution and can therefore miss a completion
	 * written in the same second as the cursor — the twelve-students-finish-
	 * together case. Both are supported; a client that has a previous response
	 * should always send back the ID.
	 *
	 * @param mixed $raw Raw parameter.
	 * @return array{id:int,time:string}
	 */
	public static function parse_since( $raw ) {
		$none = array(
			'id'   => 0,
			'time' => '',
		);

		if ( is_array( $raw ) || null === $raw ) {
			return $none;
		}

		$raw = trim( (string) $raw );
		if ( '' === $raw ) {
			return $none;
		}

		if ( ctype_digit( $raw ) ) {
			return array(
				'id'   => (int) $raw,
				'time' => '',
			);
		}

		$ts = strtotime( $raw . ' UTC' );
		if ( false === $ts ) {
			return $none;
		}

		return array(
			'id'   => 0,
			'time' => gmdate( 'Y-m-d H:i:s', $ts ),
		);
	}

	/* --------------------------------------------------------------------- *
	 * Caching
	 * --------------------------------------------------------------------- */

	/**
	 * Defeat LiteSpeed and other page/edge caches for this route.
	 *
	 * Byte-for-byte the approach TBT Swipe uses on its deck endpoint
	 * (class-tbts-rest.php). The LiteSpeed header is the load-bearing one:
	 * its page cache decides for itself and ignores Cache-Control on a
	 * response it has already claimed, and a cached poll would show a teacher
	 * a frozen roster with no way to tell.
	 */
	protected function no_cache_headers() {
		if ( headers_sent() ) {
			return;
		}
		nocache_headers();
		header( 'Cache-Control: no-store, no-cache, must-revalidate, max-age=0' );
		header( 'X-LiteSpeed-Cache-Control: no-cache' );
	}
}
