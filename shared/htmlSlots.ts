import { htmlTokens } from './htmlTokens.ts'

/**
 * Where a tag goes in a frame's source so the browser puts it in the document's `<head>` (or
 * `<body>`): the one way to find that place. A design's tokens, fonts, component stylesheets and
 * an import's marker, policy and base all go in this way, by inserting text at an offset, so
 * nothing else in the document is re-serialized: agents edit the source by find-and-replace, an
 * approval holds while the design's bytes do, and element ids are stamped by offset
 * (shared/elementIds.ts). Never search the source for `<head` yourself: that also finds
 * `<header>`, and a `<head>` in a comment, a script's string or an attribute's value.
 *
 * The document is read with shared/htmlTokens.ts, the way the tokenizer reads it, up to where
 * the parser would leave the head. Every kind of document gets a place: a whole one, one with no
 * `<head>` tag (the parser makes one, and hoists a leading `<style>`, `<link>` or `<meta>` into
 * it), a fragment, a doctype alone, and a stream cut mid-tag, whose unfinished tag is never split.
 */

/* what the parser keeps in the head when it meets it there (the "in head" insertion mode) */
const HEAD_CONTENT = new Set([
  'base',
  'basefont',
  'bgsound',
  'link',
  'meta',
  'title',
  'noscript',
  'noframes',
  'style',
  'script',
  'template',
])

/* text the parser keeps in the head: the tokenizer's whitespace, written out or as a character
   reference (`&#32;`, `&#x9;`, `&Tab;`, `&NewLine;`), which it decodes before it decides */
const BLANK =
  /^(?:[\t\n\f\r ]|&#0*(?:9|10|12|13|32)(?![0-9]);?|&#[xX]0*(?:9|[aAcCdD]|20)(?![0-9a-fA-F]);?|&(?:Tab|NewLine);)*$/

export interface HeadSlots {
  /** where a tag goes to come first in the head: just after `<head>`, else after `<html>`,
   *  else after the doctype, else at the very start */
  start: number
  /** where a tag goes to come after everything the head holds: at `</head>`, else where the
   *  head's content ends (the first thing the parser puts in the body, or a tag still being
   *  written), else at the very end. Head content written after `</head>` the parser moves
   *  into the head too, after what goes here. */
  end: number
  /** just after the document's own `<head>` tag, when it writes one */
  headOpenEnd?: number
  /** at the document's `</head>`, when it writes one */
  headClose?: number
  /** at the `<body>` tag, when the head ends there */
  bodyStart?: number
}

/** Where the head of `html` starts and ends, as offsets into it. */
export function headSlots(html: string): HeadSlots {
  let doctypeEnd: number | undefined
  let htmlOpenEnd: number | undefined
  let headOpenEnd: number | undefined
  let headClose: number | undefined
  let bodyStart: number | undefined
  let seenTag = false
  /* head content before any <head> tag: the parser has made the head, and ignores a later one */
  let headMade = false
  /* a <template> in the head holds any markup: none of it ends the head */
  let templates = 0
  let end = html.length
  for (const token of htmlTokens(html)) {
    if (token.kind === 'unfinished') {
      end = token.start
      break
    }
    if (token.kind === 'comment') continue
    if (token.kind === 'doctype') {
      if (!seenTag && doctypeEnd === undefined) doctypeEnd = token.end
      continue
    }
    if (token.kind === 'text') {
      if (token.raw || templates || BLANK.test(html.slice(token.start, token.end))) continue
      end = token.start
      break
    }
    seenTag = true
    if (templates) {
      if (token.name === 'template') templates += token.closing ? -1 : 1
      continue
    }
    if (token.closing) {
      if (token.name === 'head') {
        headClose = token.start
        end = token.start
        break
      }
      /* the parser ends the head at these; any other stray end tag it ignores */
      if (token.name === 'body' || token.name === 'html' || token.name === 'br') {
        end = token.start
        break
      }
      continue
    }
    if (token.name === 'html') {
      if (!headMade && headOpenEnd === undefined) htmlOpenEnd ??= token.end
    } else if (token.name === 'head') {
      if (!headMade) headOpenEnd ??= token.end
    } else if (token.name === 'template') {
      templates++
      headMade = true
    } else if (HEAD_CONTENT.has(token.name)) headMade = true
    else {
      if (token.name === 'body') bodyStart = token.start
      end = token.start
      break
    }
  }
  const start = headOpenEnd ?? htmlOpenEnd ?? doctypeEnd ?? 0
  return { start, end: headClose ?? end, headOpenEnd, headClose, bodyStart }
}

/** `html` with `markup` put first (`start`) or last (`end`) in its head. */
export function placeInHead(html: string, markup: string, where: 'start' | 'end' = 'start'): string {
  const at = headSlots(html)[where]
  return `${html.slice(0, at)}${markup}${html.slice(at)}`
}

export interface BodySlots {
  /** just after the document's `<body>` tag, when it writes one */
  openEnd?: number
  /** at the document's first `</body>`, when it writes one */
  close?: number
}

/** Where the document's own `<body>` and `</body>` tags are, as offsets into `html`. */
export function bodySlots(html: string): BodySlots {
  const slots: BodySlots = {}
  for (const token of htmlTokens(html)) {
    if (token.kind !== 'tag' || token.name !== 'body') continue
    if (!token.closing) slots.openEnd ??= token.end
    else {
      slots.close = token.start
      break
    }
  }
  return slots
}
