<?php
/**
 * Highlight run extraction shared by the server-side extractors
 * (Expression cards = blue, Pronunciation = pink).
 *
 * @package TBT_Notes
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Reads highlighted fragments out of a lesson body.
 */
class TBT_Notes_Highlights {

	/**
	 * Block-level elements: a new one always ends a highlight run.
	 */
	const BLOCK_TAGS = array( 'p', 'li', 'ol', 'ul', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'div', 'table', 'tr', 'td', 'th' );

	/**
	 * Raw text of each highlight in a lesson body, in document order.
	 *
	 * One highlight over mixed formatting ("<strong>interested</strong> in") is
	 * saved by Quill as one element per format run, each with the colour class.
	 * This joins consecutive highlighted text back into one fragment.
	 * Unhighlighted whitespace between two pieces joins them; any other
	 * unhighlighted text, a <br>/<img> or a new block ends the run. Mirrors
	 * highlightRuns() in tbt-notes.js so teacher and server agree.
	 *
	 * Falls back to one fragment per element when ext-dom is missing.
	 *
	 * @param string $html      Lesson body HTML.
	 * @param string $class_key Highlight class, e.g. 'tbt-hl-blue'.
	 * @return string[] Raw (not yet normalised) fragments.
	 */
	public static function runs( $html, $class_key ) {
		$html = (string) $html;
		if ( '' === trim( $html ) ) {
			return array();
		}
		if ( ! class_exists( 'DOMDocument' ) ) {
			return self::runs_regex( $html, $class_key );
		}

		// Encode non-ASCII as numeric entities so DOMDocument keeps UTF-8.
		$wrapped = '<div data-tbt-root="1">' . $html . '</div>';
		if ( function_exists( 'mb_encode_numericentity' ) ) {
			$wrapped = mb_encode_numericentity( $wrapped, array( 0x80, 0x10FFFF, 0, 0x10FFFF ), 'UTF-8' );
		}

		$dom = new DOMDocument();
		libxml_use_internal_errors( true );
		$dom->loadHTML( $wrapped, LIBXML_HTML_NOIMPLIED | LIBXML_HTML_NODEFDTD );
		libxml_clear_errors();

		$root = $dom->documentElement;
		if ( ! $root ) {
			return array();
		}

		$state = array(
			'runs'    => array(),
			'current' => null,
			'gap'     => '',
			'block'   => null,
		);
		self::walk( $root, $root, (string) $class_key, false, $root, $state );
		self::close( $state );
		return $state['runs'];
	}

	/**
	 * Depth-first walk carrying the highlight flag and nearest block down.
	 *
	 * @param DOMNode $node   Current node.
	 * @param DOMNode $root   Wrapper root.
	 * @param string  $class  Highlight class.
	 * @param bool    $in_hl  Inside an element with the class.
	 * @param DOMNode $block  Nearest block ancestor (or root).
	 * @param array   $state  Run state (by reference).
	 */
	protected static function walk( $node, $root, $class, $in_hl, $block, &$state ) {
		foreach ( $node->childNodes as $child ) {
			if ( XML_TEXT_NODE === $child->nodeType || XML_CDATA_SECTION_NODE === $child->nodeType ) {
				$text = (string) $child->nodeValue;
				if ( '' === $text ) {
					continue;
				}
				if ( $block !== $state['block'] ) {
					self::close( $state );
					$state['block'] = $block;
				}
				if ( $in_hl ) {
					$state['current'] = ( null === $state['current'] ? '' : $state['current'] . $state['gap'] ) . $text;
					$state['gap']     = '';
				} elseif ( null !== $state['current'] && ! preg_match( '/\S/u', $text ) ) {
					$state['gap'] .= $text;
				} else {
					self::close( $state );
				}
				continue;
			}
			if ( XML_ELEMENT_NODE !== $child->nodeType ) {
				continue;
			}
			$tag = strtolower( $child->nodeName );
			if ( 'br' === $tag || 'img' === $tag ) {
				self::close( $state );
				continue;
			}
			$child_hl = $in_hl;
			if ( ! $child_hl ) {
				$classes  = ' ' . preg_replace( '/\s+/', ' ', (string) $child->getAttribute( 'class' ) ) . ' ';
				$child_hl = false !== strpos( $classes, ' ' . $class . ' ' );
			}
			$child_block = in_array( $tag, self::BLOCK_TAGS, true ) ? $child : $block;
			self::walk( $child, $root, $class, $child_hl, $child_block, $state );
		}
	}

	/**
	 * End the current run, if any.
	 *
	 * @param array $state Run state (by reference).
	 */
	protected static function close( &$state ) {
		if ( null !== $state['current'] ) {
			$state['runs'][] = $state['current'];
		}
		$state['current'] = null;
		$state['gap']     = '';
	}

	/**
	 * Regex fallback used only when ext-dom is unavailable: one fragment per
	 * element (does not join split highlights).
	 *
	 * @param string $html      Lesson body HTML.
	 * @param string $class_key Highlight class.
	 * @return string[]
	 */
	protected static function runs_regex( $html, $class_key ) {
		$out = array();
		$re  = '/<([a-z0-9]+)\b[^>]*class="[^"]*\b' . preg_quote( $class_key, '/' ) . '\b[^"]*"[^>]*>(.*?)<\/\1>/is';
		if ( preg_match_all( $re, $html, $m ) ) {
			foreach ( $m[2] as $inner ) {
				$inner = preg_replace( '/<[^>]*>/', '', $inner );
				$out[] = html_entity_decode( $inner, ENT_QUOTES, 'UTF-8' );
			}
		}
		return $out;
	}
}
