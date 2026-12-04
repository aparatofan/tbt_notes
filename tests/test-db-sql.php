<?php
/**
 * SQL checks for the real TBT_Notes_DB (no WordPress, no database).
 *
 * The logic suite (test-logic.php) swaps TBT_Notes_DB for an in-memory fake,
 * so it proves behaviour but never sees a query. This file loads the real
 * class against a recording $wpdb and checks the SQL each membership and
 * activity function sends, and that the DB 8 migration ALTERs the membership
 * table once and is a no-op the second time.
 *
 * The fake answers SHOW TABLES / SHOW INDEX from a tiny state (does the table
 * exist, what is its primary key) and applies the one ALTER it understands to
 * that state. It is not a SQL engine: queries are compared as text.
 *
 * Run: php tests/test-db-sql.php
 *
 * @package TBT_Notes
 */

// A throwaway ABSPATH, so install()'s require_once of upgrade.php finds a file.
$abspath = rtrim( sys_get_temp_dir(), '/' ) . '/tbtn-db-sql-' . getmypid() . '/';
@mkdir( $abspath . 'wp-admin/includes', 0777, true );
file_put_contents( $abspath . 'wp-admin/includes/upgrade.php', "<?php\n" );
register_shutdown_function(
	function () use ( $abspath ) {
		@unlink( $abspath . 'wp-admin/includes/upgrade.php' );
		@rmdir( $abspath . 'wp-admin/includes' );
		@rmdir( $abspath . 'wp-admin' );
		@rmdir( $abspath );
	}
);

define( 'ABSPATH', $abspath );
define( 'ARRAY_A', 'ARRAY_A' );

function wp_timezone() {
	return new DateTimeZone( 'Europe/Warsaw' );
}

$GLOBALS['__dbdelta'] = array();

function dbDelta( $sql ) {
	$GLOBALS['__dbdelta'][] = $sql;
	return array();
}

/**
 * Recording stand-in for wpdb.
 */
class Fake_WPDB {
	public $prefix    = 'wp_';
	public $insert_id = 0;

	/** Every query sent, in order. */
	public $log = array();

	/** Membership table state. */
	public $members_exists = true;
	public $members_pk     = array( 'user_id' );
	public $alter_fails    = false;

	/** Answer for "is she a member?" (SELECT 1 …). */
	public $is_member = false;

	/** Answer for get_col(). */
	public $col = array();

	public function get_charset_collate() {
		return 'DEFAULT CHARSET=utf8mb4';
	}

	public function esc_like( $text ) {
		return addcslashes( (string) $text, '_%\\' );
	}

	public function prepare( $query, ...$args ) {
		if ( 1 === count( $args ) && is_array( $args[0] ) ) {
			$args = $args[0];
		}
		return preg_replace_callback(
			'/%[ds]/',
			function ( $m ) use ( &$args ) {
				$value = array_shift( $args );
				return '%d' === $m[0] ? (string) (int) $value : "'" . addslashes( (string) $value ) . "'";
			},
			$query
		);
	}

	public function query( $sql ) {
		$this->log[] = $sql;
		if ( 0 === strpos( $sql, 'ALTER TABLE wp_tbt_class_students DROP PRIMARY KEY, ADD PRIMARY KEY (user_id, class_id)' ) ) {
			if ( $this->alter_fails ) {
				return false;
			}
			$this->members_pk = array( 'user_id', 'class_id' );
		}
		return 1;
	}

	public function get_var( $sql ) {
		$this->log[] = $sql;
		if ( 0 === strpos( $sql, 'SHOW TABLES LIKE' ) ) {
			return $this->members_exists ? 'wp_tbt_class_students' : null;
		}
		if ( 0 === strpos( $sql, 'SELECT 1 FROM' ) ) {
			return $this->is_member ? '1' : null;
		}
		return null;
	}

	public function get_results( $sql, $output = null ) {
		$this->log[] = $sql;
		if ( 0 === strpos( $sql, 'SHOW INDEX FROM wp_tbt_class_students' ) ) {
			if ( ! $this->members_exists ) {
				return array();
			}
			// Deliberately out of key order: the reader must sort by Seq_in_index.
			$rows = array();
			foreach ( $this->members_pk as $i => $col ) {
				$rows[] = array(
					'Key_name'     => 'PRIMARY',
					'Seq_in_index' => (string) ( $i + 1 ),
					'Column_name'  => $col,
				);
			}
			return array_reverse( $rows );
		}
		return array();
	}

	public function get_row( $sql, $output = null ) {
		$this->log[] = $sql;
		return null;
	}

	public function get_col( $sql ) {
		$this->log[] = $sql;
		return $this->col;
	}

	public function last() {
		return end( $this->log );
	}

	public function count_matching( $needle ) {
		$n = 0;
		foreach ( $this->log as $sql ) {
			if ( false !== strpos( $sql, $needle ) ) {
				$n++;
			}
		}
		return $n;
	}
}

$GLOBALS['wpdb'] = new Fake_WPDB();

require_once dirname( __DIR__ ) . '/includes/class-tbt-notes-db.php';

/* ------------------------------------------------------------- Tiny test kit */

$GLOBALS['__pass'] = 0;
$GLOBALS['__fail'] = 0;

function ok( $cond, $label ) {
	if ( $cond ) {
		$GLOBALS['__pass']++;
		echo "  PASS: {$label}\n";
	} else {
		$GLOBALS['__fail']++;
		echo "  FAIL: {$label}\n";
	}
}

function has( $haystack, $needle ) {
	return false !== strpos( (string) $haystack, $needle );
}

function fresh_db() {
	$GLOBALS['wpdb'] = new Fake_WPDB();
	return $GLOBALS['wpdb'];
}

const ALTER_SQL = 'ALTER TABLE wp_tbt_class_students DROP PRIMARY KEY, ADD PRIMARY KEY (user_id, class_id), ADD KEY user_id (user_id)';

/* ------------------------------------------------------------------ Schema */

echo "Schema — the membership table definition:\n";
$GLOBALS['__dbdelta'] = array();
fresh_db();
TBT_Notes_DB::install();
$members_sql = '';
foreach ( $GLOBALS['__dbdelta'] as $sql ) {
	if ( has( $sql, 'CREATE TABLE wp_tbt_class_students' ) ) {
		$members_sql = $sql;
	}
}
ok( '' !== $members_sql, 'install() sends the membership table to dbDelta()' );
ok( has( $members_sql, 'PRIMARY KEY  (user_id,class_id)' ), 'primary key is (user_id,class_id), in dbDelta() spacing' );
ok( has( $members_sql, 'KEY user_id (user_id)' ), 'a user_id key, matching the one the migration adds' );
ok( has( $members_sql, 'KEY class_id (class_id)' ), 'the class_id key stays' );
ok( ! has( $members_sql, 'PRIMARY KEY  (user_id),' ), 'the old one-column primary key is gone' );

/* --------------------------------------------------------------- Migration */

echo "Migration — DB 7 → 8:\n";
$db = fresh_db();
$db->members_pk = array( 'user_id' );
ok( TBT_Notes_DB::migrate_membership_multi() === true, 'on the old key: migrates and answers true' );
ok( 1 === $db->count_matching( 'ALTER TABLE' ), 'exactly one ALTER' );
ok( in_array( ALTER_SQL, $db->log, true ), 'the ALTER is the one in the spec, word for word' );
ok( $db->members_pk === array( 'user_id', 'class_id' ), 'the key is now (user_id, class_id)' );
ok( TBT_Notes_DB::membership_key_is_multi() === true, 'membership_key_is_multi() confirms it' );

ok( TBT_Notes_DB::migrate_membership_multi() === true, 'second run: still true' );
ok( 1 === $db->count_matching( 'ALTER TABLE' ), 'second run: no further ALTER (a no-op)' );

$db = fresh_db();
$db->members_exists = false;
ok( TBT_Notes_DB::migrate_membership_multi() === true, 'no table yet (fresh install): true, install() creates it' );
ok( 0 === $db->count_matching( 'ALTER TABLE' ), 'no table yet: no ALTER' );
ok( 0 === $db->count_matching( 'SHOW INDEX' ), 'no table yet: no SHOW INDEX either' );

$db = fresh_db();
$db->members_pk  = array( 'user_id' );
$db->alter_fails = true;
ok( TBT_Notes_DB::migrate_membership_multi() === false, 'a failed ALTER answers false, so the DB version is not stamped' );
ok( TBT_Notes_DB::membership_key_is_multi() === false, 'and the key is reported as still the old one' );
$db->alter_fails = false;
ok( TBT_Notes_DB::migrate_membership_multi() === true, 'the next load retries and succeeds' );
ok( 2 === $db->count_matching( 'ALTER TABLE' ), 'the retry is the second ALTER' );

$db = fresh_db();
$db->members_pk = array( 'class_id', 'user_id' );
ok( TBT_Notes_DB::migrate_membership_multi() === false, 'an unexpected key is not touched, and not confirmed' );
ok( 0 === $db->count_matching( 'ALTER TABLE' ), 'an unexpected key: no ALTER' );

/* --------------------------------------------------------------- Membership */

echo "Membership — SQL:\n";
$db = fresh_db();
$db->is_member = true;
ok( TBT_Notes_DB::add_student_to_class( 2, 30 ) === true, 'add_student_to_class(): true when the row exists afterwards' );
ok( 1 === $db->count_matching( 'INSERT IGNORE INTO wp_tbt_class_students (user_id, class_id, created_at) VALUES (30, 2, ' ), 'adds with a prepared INSERT IGNORE' );
ok( 0 === $db->count_matching( 'REPLACE' ), 'never REPLACE, which would reset her join date' );
ok( has( $db->last(), 'SELECT 1 FROM wp_tbt_class_students WHERE class_id = 2 AND user_id = 30' ), 'then confirms the row exists' );

$db = fresh_db();
$db->is_member = false;
ok( TBT_Notes_DB::add_student_to_class( 2, 30 ) === false, 'add_student_to_class(): false when the row is not there afterwards' );
ok( TBT_Notes_DB::add_student_to_class( 0, 30 ) === false && TBT_Notes_DB::add_student_to_class( 2, 0 ) === false, 'ids of 0 are refused before any query' );

$db = fresh_db();
TBT_Notes_DB::get_class_id_of_student( 30 );
ok( $db->last() === 'SELECT class_id FROM wp_tbt_class_students WHERE user_id = 30 ORDER BY created_at ASC, class_id ASC LIMIT 1', 'get_class_id_of_student(): the home class (earliest join, then lowest id)' );

TBT_Notes_DB::get_class_for_student( 30 );
ok( has( $db->last(), 'WHERE m.user_id = 30 ORDER BY m.created_at ASC, m.class_id ASC LIMIT 1' ), 'get_class_for_student(): the same order, LIMIT 1' );

$db->col = array( '7', '3' );
ok( TBT_Notes_DB::get_class_ids_of_student( 30 ) === array( 7, 3 ), 'get_class_ids_of_student(): int[] in the order the query returns' );
ok( $db->last() === 'SELECT class_id FROM wp_tbt_class_students WHERE user_id = 30 ORDER BY created_at ASC, class_id ASC', 'get_class_ids_of_student(): ordered, no LIMIT' );

TBT_Notes_DB::get_classes_for_student( 30 );
ok( has( $db->last(), 'INNER JOIN wp_tbt_class_students m ON m.class_id = c.id WHERE m.user_id = 30 ORDER BY m.created_at ASC, m.class_id ASC' ), 'get_classes_for_student(): ordered the same way' );
ok( ! has( $db->last(), 'LIMIT' ), 'get_classes_for_student(): no LIMIT' );

$db = fresh_db();
ok( TBT_Notes_DB::get_class_ids_of_student( 0 ) === array() && array() === $db->log, 'user 0: no class ids and no query' );

/* ----------------------------------------------------------------- Activity */

echo "Activity — read by membership:\n";
$by_membership = 'WHERE user_id IN (SELECT user_id FROM wp_tbt_class_students WHERE class_id = 2)';

$db = fresh_db();
TBT_Notes_DB::get_activity_for_class( 2 );
ok( $db->last() === "SELECT * FROM wp_tbt_activity {$by_membership} ORDER BY id DESC LIMIT 50", 'no cursor: by membership, newest first, default limit' );

TBT_Notes_DB::get_activity_for_class( 2, 41, '', 10 );
ok( $db->last() === "SELECT * FROM wp_tbt_activity {$by_membership} AND id > 41 ORDER BY id DESC LIMIT 10", 'since_id: by membership, after the cursor' );

TBT_Notes_DB::get_activity_for_class( 2, 0, '2026-12-04 08:00:00', 500 );
ok( $db->last() === "SELECT * FROM wp_tbt_activity {$by_membership} AND created_at > '2026-12-04 08:00:00' ORDER BY id DESC LIMIT 200", 'since_time: by membership, limit still capped at 200' );

TBT_Notes_DB::count_activity_today( 2 );
ok( 0 === strpos( $db->last(), "SELECT COUNT(*) FROM wp_tbt_activity {$by_membership} AND created_at >= '" ), 'completed_today: by membership' );

TBT_Notes_DB::get_latest_activity_id( 2 );
ok( $db->last() === "SELECT MAX(id) FROM wp_tbt_activity {$by_membership}", 'poll cursor: by membership' );

ok( 0 === $db->count_matching( 'wp_tbt_activity WHERE class_id' ), 'no activity read filters on the row\'s own class_id any more' );

$db = fresh_db();
TBT_Notes_DB::get_activity_for_class( 0 );
TBT_Notes_DB::count_activity_today( 0 );
TBT_Notes_DB::get_latest_activity_id( 0 );
ok( array() === $db->log, 'class 0: no activity query at all' );

/* ----------------------------------------------------------------- Summary */

echo "\n----------------------------------------\n";
echo 'Passed: ' . $GLOBALS['__pass'] . '  Failed: ' . $GLOBALS['__fail'] . "\n";
exit( $GLOBALS['__fail'] > 0 ? 1 : 0 );
