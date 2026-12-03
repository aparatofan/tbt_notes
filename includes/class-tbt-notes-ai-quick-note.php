<?php
/**
 * AI Quick Note service for TBT Notes.
 *
 * Powers the in-editor "✨ Ask AI" panel (opened by typing `/ai` or clicking the
 * toolbar button). The teacher types a short prompt during a live lesson and gets
 * a concise, lesson-friendly answer back to paste into the note.
 *
 * Design mirrors the pink Pronunciation and blue Expression-card services:
 *
 *  - the request is teacher-only and runs entirely server-side,
 *  - the OpenAI key lives server-side only (constant or filter) and is never
 *    printed, logged, localized, or sent to the browser,
 *  - the front end calls the WordPress REST endpoint, which calls OpenAI,
 *  - a per-user hourly rate limit caps accidental spend.
 *
 * Unlike the expression cards, the answer is free-form text (not stored): it is
 * generated on demand and either inserted into the note or discarded by the
 * teacher.
 *
 * @package TBT_Notes
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Class TBT_Notes_AI_Quick_Note
 */
class TBT_Notes_AI_Quick_Note {

	/**
	 * Max characters allowed for a single prompt.
	 */
	const MAX_PROMPT_LENGTH = 2000;

	/**
	 * Max characters of surrounding-note context accepted from the client. The
	 * context only ever sharpens the answer, so an overlong value is trimmed
	 * rather than rejected.
	 */
	const MAX_CONTEXT_LENGTH = 4000;

	/**
	 * Max AI requests per logged-in user per hour (spec §12).
	 */
	const RATE_LIMIT = 60;

	/**
	 * Default CEFR level used when the client does not specify one.
	 */
	const DEFAULT_LEVEL = 'B1/B2';

	/* --------------------------------------------------------------------- *
	 * Configuration
	 *
	 * Per the project's "API key handling" decision, this feature reads its own
	 * TBT_AI_QUICK_NOTE_API_KEY / TBT_AI_QUICK_NOTE_MODEL constants (defined in a
	 * server-side PHP snippet). For convenience on installs that already wired up
	 * the shared TBT_NOTES_OPENAI_API_KEY for expression cards, we fall back to
	 * that constant/filter so a teacher does not have to configure two keys.
	 * --------------------------------------------------------------------- */

	/**
	 * Resolve the OpenAI API key. Never exposed to the front end.
	 *
	 * @return string
	 */
	protected static function api_key() {
		$key = '';
		if ( defined( 'TBT_AI_QUICK_NOTE_API_KEY' ) ) {
			$key = TBT_AI_QUICK_NOTE_API_KEY;
		} elseif ( defined( 'TBT_NOTES_OPENAI_API_KEY' ) ) {
			// Fall back to the shared key used by the expression-card service.
			$key = TBT_NOTES_OPENAI_API_KEY;
		}

		/**
		 * Filter the AI Quick Note OpenAI API key (lets a Code Snippets plugin
		 * provide it). Defaults to the shared expression-card key filter so a
		 * single configured key powers every AI feature.
		 *
		 * @param string $key The API key.
		 */
		$key = apply_filters( 'tbt_ai_quick_note_api_key', apply_filters( 'tbt_notes_openai_api_key', $key ) );

		// Guard against the documentation placeholder being left in place.
		$key = is_string( $key ) ? trim( $key ) : '';
		if ( 'PASTE_TBT_AI_QUICK_NOTE_KEY_HERE' === $key ) {
			return '';
		}
		return $key;
	}

	/**
	 * Whether an API key is configured (without revealing it).
	 *
	 * @return bool
	 */
	public static function has_api_key() {
		return self::uses_hub() || '' !== self::api_key();
	}

	/**
	 * Whether TBT → AI Keys (TBT Hub 1.7.0+) holds a key for Ask AI. When it
	 * does, every answer goes through Hub; otherwise the old path (1.25.0).
	 *
	 * @return bool
	 */
	public static function uses_hub() {
		return class_exists( 'TBT_AI' ) && TBT_AI::has_key( 'notes_ask_ai' );
	}

	/**
	 * Resolve the OpenAI model. Defaults to gpt-4.1-mini per the project decision.
	 *
	 * @return string
	 */
	protected static function model() {
		// The model chosen in TBT → AI Keys wins when Hub is in charge (1.25.0).
		if ( self::uses_hub() && '' !== TBT_AI::model( 'notes_ask_ai' ) ) {
			return TBT_AI::model( 'notes_ask_ai' );
		}
		$model = '';
		if ( defined( 'TBT_AI_QUICK_NOTE_MODEL' ) ) {
			$model = TBT_AI_QUICK_NOTE_MODEL;
		} elseif ( defined( 'TBT_NOTES_OPENAI_MODEL' ) ) {
			$model = TBT_NOTES_OPENAI_MODEL;
		}
		$model = is_string( $model ) ? trim( $model ) : '';
		if ( '' === $model ) {
			$model = 'gpt-4.1-mini';
		}

		/**
		 * Filter the OpenAI model used for AI Quick Note.
		 *
		 * @param string $model The model identifier.
		 */
		$model = apply_filters( 'tbt_ai_quick_note_model', $model );
		return is_string( $model ) && '' !== trim( $model ) ? trim( $model ) : 'gpt-4.1-mini';
	}

	/* --------------------------------------------------------------------- *
	 * Presets
	 *
	 * Each preset adds a focused instruction in front of the teacher's text. The
	 * front end only ever sends the preset *key*; the wording lives here so it
	 * can be tuned without touching the client. Keep keys in sync with
	 * preset_choices() (exposed to the UI).
	 * --------------------------------------------------------------------- */

	/**
	 * How many example sentences each preset writes. Presets listed here get
	 * the shared example rules (TBT_Notes_Examples) after their instruction;
	 * Grammar and Translate are deliberately absent.
	 *
	 * @var array<string,int>
	 */
	protected static $example_counts = array(
		'define'       => 1,
		'example'      => 3,
		'compare'      => 2,
		'thesaurus'    => 3,
		'collocations' => 5,
	);

	/**
	 * Instruction fragment for each supported preset.
	 *
	 * @return array<string,string> Map of preset key => instruction.
	 */
	protected static function preset_instructions() {
		return array(
			'define'    => 'Define this word or phrase for an English lesson. '
				. 'Return exactly two lines and nothing else. '
				. 'Line 1: the term in bold, followed by a short, simple definition. '
				. 'Line 2: one natural B1/B2 example sentence, prefixed with "> " so it renders as a quote. '
				. 'Do not add a Polish translation, a heading, a title, or a label.',

			'translate' => 'Translate the following between English and Polish, choosing the natural '
				. 'translation rather than a literal one. '
				. 'Return exactly one line: the source term, an em dash, then the translation. '
				. 'For example: serendipity — szczęśliwy traf. '
				. 'Do not add a heading, a title, a label, or an example sentence.',

			'example'   => 'Give exactly 3 natural example sentences using the following word or phrase '
				. 'at B1/B2 level. '
				. 'Begin with a level-2 heading (##) containing only the word or phrase in capitals. '
				. 'Then the 3 sentences, each on its own line prefixed with "> " so it renders as a quote, '
				. 'with the word or phrase (in the form used in that sentence) in bold. '
				. 'Do not number the sentences. '
				. 'Do not add definitions, translations, explanations, or a label.',

			'grammar'   => 'Explain the following grammar point for an English lesson: practical, brief, clear and '
				. 'engaging. Use guided discovery: the student meets the examples and notices the pattern before '
				. 'reading the rule. Mix everyday and business or workplace examples. '
				. 'Use the exact structure below and nothing else. '
				. 'Begin with a level-2 heading (##) containing only the grammar point in capitals. '
				. 'Then a level-3 heading (###) reading "Notice". Under it, a numbered Markdown list of exactly '
				. '3 example sentences using "1. ", "2. ", "3. ": at least one everyday and at least one business '
				. 'or workplace example, with the target form in bold. Then a bulleted Markdown list ("- ") of '
				. '2 short questions that lead the student to spot the form and the meaning; do not answer them. '
				. 'Then a level-3 heading reading "The rule". Under it, a bulleted list of 2 to 4 short points '
				. 'covering form and use, in plain English, each with its key words in bold. '
				. 'Then a level-3 heading reading "Watch out". Under it, one common mistake, especially one Polish '
				. 'learners make, as two lines: "✗ " followed by the wrong sentence, then "✓ " followed by the '
				. 'corrected sentence. '
				. 'Then a level-3 heading reading "Your turn". Under it, a numbered list of exactly 5 short '
				. 'practice items (gap-fills or sentences to complete), mixing everyday and business, with gaps '
				. 'written as "___". End with one line beginning "**Answers:** " giving all five answers in order, '
				. 'numbered and separated by commas, e.g. "1. used to driving, 2. used to talking". '
				. 'Keep the whole answer under about 240 words. '
				. 'Do not add an introduction, a summary, a label, or any other section.',

			'compare'   => 'Compare the two words or expressions from the teacher request in simple B1 English. '
				. 'Begin with a level-2 heading (##) reading "X VS Y" in capitals, replacing X and Y with '
				. 'the actual items. '
				. 'Then one paragraph per item: the item in bold, a short explanation, then '
				. '"For example: " followed by one example sentence in italics (wrapped in single asterisks). '
				. 'End with one short paragraph summarising the difference in a single sentence, with both '
				. 'items in bold. '
				. 'Do not use level-3 headings, bullet points, or a label.',

			'thesaurus' => 'Give near-synonyms and natural alternatives for the following word or phrase, '
				. 'for use in an English lesson. '
				. 'Begin with a level-2 heading (##) containing only the word or phrase in capitals. '
				. 'Then one short paragraph defining it, with the key idea in bold. '
				. 'Then a bulleted Markdown list of exactly 3 alternatives, each written as: '
				. '"- " then the alternative in bold, then " – ", then one short example sentence in italics '
				. '(wrapped in single asterisks). '
				. 'End with one line beginning "**Key idea:** " followed by three or four words joined by '
				. 'plus signs. '
				. 'Do not add a label or any other section.',

			'collocations' => 'Give practical collocations for the following word or phrase, '
				. 'for use in an English lesson. '
				. 'Begin with a level-2 heading (##) reading "COLLOCATIONS WITH X" in capitals, '
				. 'replacing X with the word or phrase. '
				. 'Then give exactly 5 collocations. For each one, output three lines: '
				. 'line 1 is the collocation in bold; '
				. 'line 2 is a short plain-English meaning, no more than about eight words; '
				. 'line 3 is one natural example sentence, prefixed with "> " so it renders as a quote. '
				. 'Use B2/C1 British English and focus on natural, everyday usage. '
				. 'Do not number the collocations. '
				. 'Do not add a label, a translation, or any other section.',

			// Base text only; build_user_prompt() appends the type part (Items,
			// Dialogue or Story) with the requested count.
			'exercise'  => 'Write a short practice exercise for an English lesson on the language point in the '
				. "teacher's request. The student will say the answers aloud. Use British English, and keep "
				. 'vocabulary and sentence length at the requested CEFR level. '
				. 'Begin with a level-2 heading (##) naming the language point in capitals. '
				. 'Then one instruction line in italics (wrapped in single asterisks), for example '
				. '*Put the verbs in brackets into the past simple or the past continuous.* '
				. 'Write every answer inside double curly braces exactly where the gap is, for example: '
				. 'I {{was cooking}} (cook) dinner when the phone rang. '
				. 'Every gap tests the language point. The rest of the text gives the context needed to choose '
				. 'the answer, so only one answer is correct; if two are genuinely correct, write both inside '
				. 'the braces separated by " / ". '
				. 'When the student must choose the form of a given word, put the base word in brackets '
				. 'straight after the gap, for example {{was cooking}} (cook), {{didn\'t hear}} (not hear), '
				. '{{were you doing}} (you / do). When the student must supply the word itself (articles, '
				. 'prepositions, question words), give no brackets. '
				. 'Do not give a worked example. '
				. 'Do not add an answer key, a list of answers, explanations or any other section. '
				. 'Do not name real people.',
		);
	}

	/**
	 * Type part of the Exercise instruction, with the count filled in.
	 *
	 * @param string $type  Normalised exercise type.
	 * @param int    $count Normalised item/gap count.
	 * @return string
	 */
	protected static function exercise_type_instruction( $type, $count ) {
		$n = (string) (int) $count;
		switch ( $type ) {
			case 'dialogue':
				return 'Write one natural dialogue of 6 to 12 lines between two of these characters: '
					. 'Alita, Pete, Sven, Kat. Put each line on its own line, starting with the speaker\'s name '
					. 'in bold followed by a colon, for example **Pete:** '
					. 'Include exactly ' . $n . ' gaps in total. Number them in order, writing **(1)**, **(2)** '
					. 'and so on just before each gap, for example **(1)** {{was barking}} (bark).';
			case 'story':
				return 'Write one short connected story as a single paragraph about one of these characters: '
					. 'Alita, Pete, Sven, Kat. Include exactly ' . $n . ' gaps. Number them in order, writing '
					. '**(1)**, **(2)** and so on just before each gap.';
			default:
				return 'Write exactly ' . $n . ' numbered sentences ("1. ", "2. ", …), each about a different '
					. 'everyday situation, each with exactly one gap.';
		}
	}

	/**
	 * Exercise level: A1–C1 (case-insensitive, returned upper-case), else B1.
	 *
	 * @param mixed $v Raw value.
	 * @return string
	 */
	public static function exercise_level( $v ) {
		$v = is_scalar( $v ) ? strtoupper( trim( (string) $v ) ) : '';
		return in_array( $v, array( 'A1', 'A2', 'B1', 'B2', 'C1' ), true ) ? $v : 'B1';
	}

	/**
	 * Exercise type: items, dialogue or story, else items.
	 *
	 * @param mixed $v Raw value.
	 * @return string
	 */
	public static function exercise_type( $v ) {
		$v = is_scalar( $v ) ? strtolower( trim( (string) $v ) ) : '';
		return in_array( $v, array( 'items', 'dialogue', 'story' ), true ) ? $v : 'items';
	}

	/**
	 * Exercise count: an integer clamped to 3–9; non-numeric → 6.
	 *
	 * @param mixed $v Raw value.
	 * @return int
	 */
	public static function exercise_count( $v ) {
		if ( ! is_scalar( $v ) || ! is_numeric( trim( (string) $v ) ) ) {
			return 6;
		}
		return max( 3, min( 9, (int) trim( (string) $v ) ) );
	}

	/**
	 * Tidy an Exercise answer: drop any answer key or worked example the model
	 * added anyway, and collapse runs of blank lines. An answer with no {{…}}
	 * gap token is returned unchanged (fail open).
	 *
	 * @param string $answer Cleaned model answer (Markdown).
	 * @return string
	 */
	public static function format_exercise( $answer ) {
		$answer = (string) $answer;
		if ( ! preg_match( '/\{\{[^{}\n]+?\}\}/u', $answer ) ) {
			return $answer;
		}
		$out = array();
		foreach ( preg_split( '/\r?\n/', $answer ) as $line ) {
			// Strip leading emphasis, heading, quote and list markers before testing.
			$probe = (string) preg_replace( '/^(?:[\s*#>]|[-•]\s|\d+[.)]\s)+/u', '', $line );
			if ( preg_match( '/^(?:answers?|answer key|key)\s*\**\s*:/iu', $probe )
				|| preg_match( '/^(?:▶|example\s*\**\s*:)/iu', $probe ) ) {
				continue;
			}
			$out[] = $line;
		}
		$text = implode( "\n", $out );
		$text = (string) preg_replace( '/\n{3,}/', "\n\n", $text );
		return trim( $text );
	}

	/**
	 * Preset choices for the UI: key + human label. Labels are translatable.
	 *
	 * @return array[] List of array{key:string,label:string}.
	 */
	public static function preset_choices() {
		return array(
			array(
				'key'   => 'define',
				'label' => __( 'Define', 'tbt-notes' ),
			),
			array(
				'key'   => 'translate',
				'label' => __( 'Translate', 'tbt-notes' ),
			),
			array(
				'key'   => 'example',
				'label' => __( 'Example', 'tbt-notes' ),
			),
			array(
				'key'   => 'grammar',
				'label' => __( 'Grammar', 'tbt-notes' ),
			),
			array(
				'key'   => 'compare',
				'label' => __( 'Compare', 'tbt-notes' ),
			),
			array(
				'key'   => 'thesaurus',
				'label' => __( 'Thesaurus', 'tbt-notes' ),
			),
			array(
				'key'   => 'collocations',
				'label' => __( 'Collocations', 'tbt-notes' ),
			),
			array(
				'key'   => 'exercise',
				'label' => __( 'Exercise', 'tbt-notes' ),
			),
		);
	}

	/**
	 * Normalise a requested preset to a known key, or '' if none/unknown.
	 *
	 * @param string $preset Raw preset value.
	 * @return string
	 */
	protected static function normalize_preset( $preset ) {
		$preset = is_string( $preset ) ? strtolower( trim( $preset ) ) : '';
		$known  = self::preset_instructions();
		return isset( $known[ $preset ] ) ? $preset : '';
	}

	/* --------------------------------------------------------------------- *
	 * Text helpers
	 * --------------------------------------------------------------------- */

	/**
	 * Collapse whitespace runs to single spaces and trim. Used for the prompt.
	 *
	 * @param string $text Raw text.
	 * @return string
	 */
	protected static function clean_prompt( $text ) {
		$text = is_string( $text ) ? $text : '';
		// Strip any markup a paste might have carried in; the model wants plain text.
		$text = function_exists( 'wp_strip_all_tags' ) ? wp_strip_all_tags( $text ) : strip_tags( $text );
		$text = preg_replace( '/[ \t]+/u', ' ', $text );
		if ( null === $text ) {
			$text = '';
		}
		// Collapse 3+ newlines to a single blank line, then trim.
		$text = preg_replace( '/\n{3,}/', "\n\n", $text );
		return trim( (string) $text );
	}

	/**
	 * Character length helper (multibyte aware).
	 *
	 * @param string $text Text.
	 * @return int
	 */
	protected static function text_length( $text ) {
		$text = (string) $text;
		return function_exists( 'mb_strlen' ) ? mb_strlen( $text, 'UTF-8' ) : strlen( $text );
	}

	/**
	 * Trim free-form context to a safe length without rejecting the request.
	 *
	 * @param string $text  Raw context.
	 * @param int    $limit Max characters.
	 * @return string
	 */
	protected static function trim_context( $text, $limit ) {
		$text = is_string( $text ) ? $text : '';
		$text = function_exists( 'wp_strip_all_tags' ) ? wp_strip_all_tags( $text ) : strip_tags( $text );
		$text = trim( preg_replace( '/\s+/u', ' ', (string) $text ) );
		if ( '' === $text ) {
			return '';
		}
		if ( self::text_length( $text ) <= $limit ) {
			return $text;
		}
		return function_exists( 'mb_substr' ) ? mb_substr( $text, 0, $limit, 'UTF-8' ) : substr( $text, 0, $limit );
	}

	/**
	 * Reduce an AI answer to safe text. The answer is inserted into the note as
	 * plain text by the client, so we strip markup and normalise newlines but
	 * keep the visible line structure.
	 *
	 * @param mixed $value Raw value.
	 * @return string
	 */
	protected static function clean_answer( $value ) {
		$value = is_string( $value ) ? $value : '';
		$value = function_exists( 'wp_strip_all_tags' ) ? wp_strip_all_tags( $value ) : strip_tags( $value );
		$value = str_replace( "\r\n", "\n", $value );
		$value = str_replace( "\r", "\n", $value );
		$value = preg_replace( '/\n{3,}/', "\n\n", $value );
		// Trim trailing spaces on each line.
		$value = preg_replace( '/[ \t]+(\n)/', '$1', (string) $value );
		return trim( (string) $value );
	}

	/**
	 * Most example sentences the Example layout keeps.
	 */
	const MAX_EXAMPLES = 5;

	/**
	 * Force an Example answer into the house layout:
	 *
	 *     ## TERM
	 *     > Sentence with the **term** in bold.
	 *     > ...
	 *
	 * The heading is the model's own (in capitals) or, failing that, the term
	 * the teacher asked about. List/quote markers are stripped from each
	 * sentence; a sentence with no bold gets its first match of the term
	 * bolded. If no sentence can be found the answer is returned unchanged
	 * (fail open).
	 *
	 * @param string $answer Cleaned model answer (Markdown).
	 * @param string $term   Fallback term: the selected text or the prompt.
	 * @return string
	 */
	public static function format_examples( $answer, $term ) {
		$heading   = '';
		$sentences = array();

		foreach ( preg_split( '/\n/', (string) $answer ) as $line ) {
			$line = trim( $line );
			if ( '' === $line ) {
				continue;
			}
			if ( preg_match( '/^#{1,6}\s+(.+)$/u', $line, $m ) ) {
				if ( '' === $heading ) {
					$heading = trim( str_replace( '**', '', $m[1] ) );
				}
				continue;
			}
			// Strip list/quote markers, possibly stacked ("> 1. ...").
			$line = trim( (string) preg_replace( '/^(?:(?:\d+[.)]|[-*•]|>)\s+)+/u', '', $line ) );
			// Skip label lines such as "Examples:".
			if ( '' === $line || preg_match( '/^[^.!?]{0,30}:$/u', $line ) ) {
				continue;
			}
			$sentences[] = $line;
		}

		if ( empty( $sentences ) ) {
			return (string) $answer;
		}
		$sentences = array_slice( $sentences, 0, self::MAX_EXAMPLES );

		if ( '' === $heading ) {
			$heading = trim( preg_replace( '/\s+/u', ' ', (string) $term ) );
		}
		$upper = function_exists( 'mb_strtoupper' ) ? mb_strtoupper( $heading, 'UTF-8' ) : strtoupper( $heading );
		$plain = trim( (string) $heading );

		$out = array();
		if ( '' !== $upper ) {
			$out[] = '## ' . $upper;
		}
		foreach ( $sentences as $sentence ) {
			if ( false === strpos( $sentence, '**' ) && '' !== $plain ) {
				$re       = '/(?<![\p{L}\p{N}])(' . preg_quote( $plain, '/' ) . ')(?![\p{L}\p{N}])/iu';
				$bolded   = preg_replace( $re, '**$1**', $sentence, 1 );
				$sentence = null === $bolded ? $sentence : $bolded;
			}
			$out[] = '> ' . $sentence;
		}
		return implode( "\n", $out );
	}

	/* --------------------------------------------------------------------- *
	 * Prompt construction
	 * --------------------------------------------------------------------- */

	/**
	 * Base system instruction shared by every request (spec §14).
	 *
	 * @param string $level Requested CEFR level.
	 * @return string
	 */
	protected static function system_instruction( $level ) {
		$level = '' !== trim( (string) $level ) ? trim( (string) $level ) : self::DEFAULT_LEVEL;
		return 'You are an assistant for an English teacher using The Blue Tree lesson notes during live lessons. '
			. 'Give concise, practical, lesson-friendly answers. '
			. 'Default to ' . $level . ' English unless the user asks for another level. '
			. 'Follow the requested output format exactly: emit no section label, no title, and no '
			. 'commentary beyond what the format asks for. '
			. 'Use Markdown only — "##" for headings, "**bold**", "*italics*", "1. " numbered lists, '
			. '"- " bulleted lists, "> " quotes. Never emit HTML. '
			. 'Avoid long explanations. '
			. 'Do not add introductions like "Certainly" or "Here is the answer". '
			. 'Return only the answer, formatted so it can be pasted directly into a lesson note.';
	}

	/**
	 * Assemble the user-facing prompt from the preset, the teacher's text, and
	 * any optional note context.
	 *
	 * @param array $args term/prompt, preset, selected_text, note_title, note_context.
	 * @return string
	 */
	protected static function build_user_prompt( array $args ) {
		$parts = array();

		$preset = self::normalize_preset( isset( $args['preset'] ) ? $args['preset'] : '' );
		if ( '' !== $preset ) {
			$instructions = self::preset_instructions();
			$parts[]      = $instructions[ $preset ];

			if ( 'exercise' === $preset ) {
				$parts[] = self::exercise_type_instruction(
					self::exercise_type( isset( $args['exercise_type'] ) ? $args['exercise_type'] : '' ),
					self::exercise_count( isset( $args['exercise_count'] ) ? $args['exercise_count'] : '' )
				);
			}

			// Shortcuts that write example sentences also get the example rules.
			if ( isset( self::$example_counts[ $preset ] ) ) {
				$n = self::$example_counts[ $preset ];
				if ( 1 === $n ) {
					$parts[] = TBT_Notes_Examples::block( array( 'single' => 'choose' ), false );
				} else {
					$parts[] = TBT_Notes_Examples::block( array( 'counts' => TBT_Notes_Examples::strand_counts( $n, false ) ), false );
				}
				$parts[] = 'These rules shape the content of the example sentences only. Keep exactly the output format above.';
			}
		}

		$selected = isset( $args['selected_text'] ) ? trim( (string) $args['selected_text'] ) : '';
		if ( '' !== $selected ) {
			$parts[] = "Selected text from the note:\n" . $selected;
		}

		$parts[] = "Teacher's request:\n" . $args['prompt'];

		// Optional context only sharpens the answer; clearly mark it as background.
		$note_title = isset( $args['note_title'] ) ? trim( (string) $args['note_title'] ) : '';
		if ( '' !== $note_title ) {
			$parts[] = 'Lesson title (for context only): ' . $note_title;
		}
		$note_context = isset( $args['note_context'] ) ? trim( (string) $args['note_context'] ) : '';
		if ( '' !== $note_context ) {
			$parts[] = "Surrounding note text (for context only, do not repeat it):\n" . $note_context;
		}

		return implode( "\n\n", $parts );
	}

	/* --------------------------------------------------------------------- *
	 * Public entry point
	 * --------------------------------------------------------------------- */

	/**
	 * Generate an answer for a teacher prompt.
	 *
	 * @param array $args {
	 *     Request arguments.
	 *
	 *     @type string $prompt        Required. The teacher's free-text prompt.
	 *     @type string $preset        Optional. A preset key (define, translate, …).
	 *     @type string $level         Optional. CEFR level, defaults to B1/B2.
	 *     @type string $selected_text Optional. Text the teacher selected in the note.
	 *     @type string $note_title    Optional. The lesson title for context.
	 *     @type string $note_context  Optional. Surrounding note text for context.
	 *     @type string $exercise_type  Optional. Exercise only: items, dialogue or story.
	 *     @type string $exercise_count Optional. Exercise only: number of items/gaps (3–9).
	 * }
	 * @return array|WP_Error array{ answer:string } on success.
	 */
	public static function answer( array $args ) {
		$prompt = self::clean_prompt( isset( $args['prompt'] ) ? $args['prompt'] : '' );
		if ( '' === $prompt ) {
			return new WP_Error( 'tbt_ai_empty_prompt', __( 'Please type a prompt for the AI.', 'tbt-notes' ), array( 'status' => 400 ) );
		}
		if ( self::text_length( $prompt ) > self::MAX_PROMPT_LENGTH ) {
			return new WP_Error( 'tbt_ai_prompt_too_long', __( 'That prompt is too long. Please shorten it and try again.', 'tbt-notes' ), array( 'status' => 400 ) );
		}

		if ( ! self::uses_hub() && '' === self::api_key() ) {
			return new WP_Error( 'tbt_ai_no_api_key', __( 'AI is not available at the moment. Please try again.', 'tbt-notes' ), array( 'status' => 500 ) );
		}

		$rate = self::check_rate_limit();
		if ( is_wp_error( $rate ) ) {
			return $rate;
		}

		$preset = self::normalize_preset( isset( $args['preset'] ) ? $args['preset'] : '' );
		$level  = isset( $args['level'] ) ? (string) $args['level'] : self::DEFAULT_LEVEL;
		if ( 'exercise' === $preset ) {
			$level = self::exercise_level( $level );
		}

		$user_prompt = self::build_user_prompt(
			array(
				'prompt'        => $prompt,
				'preset'        => isset( $args['preset'] ) ? $args['preset'] : '',
				'selected_text' => self::trim_context( isset( $args['selected_text'] ) ? $args['selected_text'] : '', self::MAX_CONTEXT_LENGTH ),
				'note_title'    => isset( $args['note_title'] ) ? $args['note_title'] : '',
				'note_context'  => self::trim_context( isset( $args['note_context'] ) ? $args['note_context'] : '', self::MAX_CONTEXT_LENGTH ),
				'exercise_type'  => isset( $args['exercise_type'] ) ? $args['exercise_type'] : '',
				'exercise_count' => isset( $args['exercise_count'] ) ? $args['exercise_count'] : '',
			)
		);

		$answer = self::call_openai( self::system_instruction( $level ), $user_prompt );
		if ( is_wp_error( $answer ) ) {
			return $answer;
		}

		// Only count successful generations against the quota.
		self::bump_rate_limit();

		// Example sentences always come out in the same layout, whatever the
		// model returned: heading, then one quote per sentence, term in bold.
		if ( 'example' === $preset ) {
			$selected = self::trim_context( isset( $args['selected_text'] ) ? $args['selected_text'] : '', 80 );
			$answer   = self::format_examples( $answer, '' !== $selected ? $selected : $prompt );
		}

		// Exercise: no answer key, no worked example.
		if ( 'exercise' === $preset ) {
			$answer = self::format_exercise( $answer );
		}

		return array( 'answer' => $answer );
	}

	/* --------------------------------------------------------------------- *
	 * OpenAI call + parsing
	 * --------------------------------------------------------------------- */

	/**
	 * Call the OpenAI Responses API and return the answer text.
	 *
	 * @param string $system Developer/system instruction.
	 * @param string $prompt Assembled user prompt.
	 * @return string|WP_Error
	 */
	protected static function call_openai( $system, $prompt ) {
		$key   = self::api_key();
		$model = self::model();

		// TBT → AI Keys: own key and model, low reasoning effort (ignored by
		// gpt-4.1-mini), the Anthropic backup and the spend log (1.25.0). The
		// answer goes through the same parser, wrapped as a Responses body.
		if ( self::uses_hub() ) {
			$result = TBT_AI::text(
				'notes_ask_ai',
				array(
					'system'        => $system,
					'user'          => $prompt,
					'max_tokens'    => 4096,
					'timeout'       => 60,
					'reasoning'     => 'low',
					'default_model' => $model,
				)
			);
			if ( is_wp_error( $result ) ) {
				// phpcs:ignore WordPress.PHP.DevelopmentFunctions.error_log_error_log -- diagnostics only; not exposed to the browser.
				error_log( sprintf( '[TBT Notes] AI Quick Note via AI Keys failed: %s', $result->get_error_message() ) );
				return new WP_Error( 'tbt_ai_api', __( 'AI is not available at the moment. Please try again.', 'tbt-notes' ), array( 'status' => 502 ) );
			}
			return self::parse_openai_response( wp_json_encode( array( 'output_text' => (string) $result['text'] ) ) );
		}

		$body = array(
			'model' => $model,
			'input' => array(
				array(
					'role'    => 'system',
					'content' => array(
						array(
							'type' => 'input_text',
							'text' => $system,
						),
					),
				),
				array(
					'role'    => 'user',
					'content' => array(
						array(
							'type' => 'input_text',
							'text' => $prompt,
						),
					),
				),
			),
		);

		$response = wp_remote_post(
			'https://api.openai.com/v1/responses',
			array(
				'timeout' => 45,
				'headers' => array(
					'Authorization' => 'Bearer ' . $key,
					'Content-Type'  => 'application/json',
				),
				'body'    => wp_json_encode( $body ),
			)
		);

		if ( is_wp_error( $response ) ) {
			$transport = $response->get_error_message();
			// phpcs:ignore WordPress.PHP.DevelopmentFunctions.error_log_error_log -- diagnostics only; not exposed to the browser.
			error_log( sprintf( '[TBT Notes] AI Quick Note request failed (transport): model=%s error=%s', $model, $transport ) );
			return new WP_Error( 'tbt_ai_http', __( 'The request took too long. Please try again.', 'tbt-notes' ), array( 'status' => 502 ) );
		}

		$code = (int) wp_remote_retrieve_response_code( $response );
		$raw  = wp_remote_retrieve_body( $response );
		if ( 200 !== $code || '' === $raw ) {
			// phpcs:ignore WordPress.PHP.DevelopmentFunctions.error_log_error_log -- diagnostics only; not exposed to the browser.
			error_log( sprintf( '[TBT Notes] AI Quick Note error: http_status=%d model=%s body=%s', $code, $model, $raw ) );
			return new WP_Error( 'tbt_ai_api', __( 'AI is not available at the moment. Please try again.', 'tbt-notes' ), array( 'status' => 502 ) );
		}

		return self::parse_openai_response( $raw );
	}

	/**
	 * Pull the answer text out of an OpenAI Responses API body. Robust to the
	 * several shapes the API can return (flattened output_text, or output[] ->
	 * content[] chunks).
	 *
	 * @param string $response Raw JSON response body.
	 * @return string|WP_Error
	 */
	protected static function parse_openai_response( $response ) {
		$decoded = json_decode( (string) $response, true );
		if ( ! is_array( $decoded ) ) {
			return self::parse_error( $response );
		}

		$text = '';

		// 1. Prefer a flattened output_text if the API provided one.
		if ( isset( $decoded['output_text'] ) && is_string( $decoded['output_text'] ) && '' !== trim( $decoded['output_text'] ) ) {
			$text = $decoded['output_text'];
		} elseif ( isset( $decoded['output_text'] ) && is_array( $decoded['output_text'] ) ) {
			$text = implode( '', array_filter( $decoded['output_text'], 'is_string' ) );
		}

		// 2. Otherwise walk output[] -> content[] collecting every text payload.
		if ( '' === trim( $text ) && isset( $decoded['output'] ) && is_array( $decoded['output'] ) ) {
			$chunks = array();
			foreach ( $decoded['output'] as $item ) {
				if ( ! is_array( $item ) || empty( $item['content'] ) || ! is_array( $item['content'] ) ) {
					continue;
				}
				foreach ( $item['content'] as $chunk ) {
					if ( is_array( $chunk ) && isset( $chunk['text'] ) && is_string( $chunk['text'] ) && '' !== trim( $chunk['text'] ) ) {
						$chunks[] = $chunk['text'];
					}
				}
			}
			$text = implode( "\n", $chunks );
		}

		$answer = self::clean_answer( $text );
		if ( '' === $answer ) {
			return self::parse_error( $response );
		}

		return $answer;
	}

	/**
	 * Shared "could not read the AI response" error. The raw body is logged for
	 * diagnostics only — it is never returned to the browser.
	 *
	 * @param string $raw Raw OpenAI response body, if available.
	 * @return WP_Error
	 */
	protected static function parse_error( $raw = '' ) {
		// phpcs:ignore WordPress.PHP.DevelopmentFunctions.error_log_error_log -- diagnostics only; not exposed to the browser.
		error_log( sprintf( '[TBT Notes] AI Quick Note response could not be parsed: model=%s body=%s', self::model(), (string) $raw ) );
		return new WP_Error( 'tbt_ai_parse', __( 'Could not read the AI response. Please try again.', 'tbt-notes' ), array( 'status' => 502 ) );
	}

	/* --------------------------------------------------------------------- *
	 * Rate limiting (per user, per hour) — spec §12
	 * --------------------------------------------------------------------- */

	/**
	 * Transient key for the current user's hourly counter.
	 *
	 * @return string
	 */
	protected static function rate_key() {
		return 'tbt_ai_quick_note_rate_user_' . get_current_user_id();
	}

	/**
	 * Refuse generation if the user is over their hourly quota.
	 *
	 * @return true|WP_Error
	 */
	protected static function check_rate_limit() {
		if ( TBT_Notes_Capabilities::is_rate_limit_exempt() ) {
			return true;
		}
		$count = (int) get_transient( self::rate_key() );
		if ( $count >= self::RATE_LIMIT ) {
			return new WP_Error( 'tbt_ai_rate', __( 'You have reached the hourly limit for AI requests. Please try again later.', 'tbt-notes' ), array( 'status' => 429 ) );
		}
		return true;
	}

	/**
	 * Increment the current user's hourly counter.
	 */
	protected static function bump_rate_limit() {
		if ( TBT_Notes_Capabilities::is_rate_limit_exempt() ) {
			return;
		}
		$key   = self::rate_key();
		$count = (int) get_transient( $key );
		set_transient( $key, $count + 1, HOUR_IN_SECONDS );
	}
}
