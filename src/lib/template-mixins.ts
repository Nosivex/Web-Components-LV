// The v7 site template's mixins, made available to every component.
//
// SERVER ONLY (reads the LESS files from disk).
//
// A site's main.less is written against the template's mixins (`.button-styler()`,
// `.carousel-nav-styler()`, `.finv-nav-layout()`, ...), and a component's LESS
// uses most of them with different parameters. They are the same files in every
// v7 site, so a component should be able to call them without pasting them into
// its own Mixins tab.
//
// They cannot simply be imported. LESS applies EVERY definition that matches a
// call, so adding a template mixin whose name already exists elsewhere makes the
// call produce both versions. Imported whole, the template changed the CSS of
// 11 to 65 existing components per file (measured against all saved components).
//
// So the library is built per component, and a template definition is left out
// whenever its name is already taken:
//   * by the platform (it is the one components have always compiled against), or
//   * by the component's own code (its Mixins or LESS tab). A component that
//     carries its own copy of a mixin keeps using exactly that one.
// What remains cannot collide with anything, so it only ever adds what a call
// was missing.

import fs from 'node:fs';
import path from 'node:path';

interface TemplateBlock {
	name: string;
	kind: 'mixin' | 'ruleset';
	text: string;
}

/**
 * Blanks out comments and string contents, keeping every other character in
 * place, so braces and semicolons can be scanned without tripping over them.
 */
function mask(source: string): string {
	const out = source.split('');
	const blank = (from: number, to: number) => {
		for (let k = from; k < to; k++) if (out[k] !== '\n') out[k] = ' ';
	};

	let i = 0;
	while (i < source.length) {
		const c = source[i];
		const next = source[i + 1];

		if (c === '/' && next === '*') {
			const close = source.indexOf('*/', i + 2);
			const end = close < 0 ? source.length : close + 2;
			blank(i, end);
			i = end;
			continue;
		}

		// `//` starts a comment, except inside an unquoted url (`http://`, `url(//cdn`).
		if (c === '/' && next === '/' && source[i - 1] !== ':' && source[i - 1] !== '(') {
			const newline = source.indexOf('\n', i);
			const end = newline < 0 ? source.length : newline;
			blank(i, end);
			i = end;
			continue;
		}

		if (c === '"' || c === "'") {
			let j = i + 1;
			while (j < source.length && source[j] !== c) {
				if (source[j] === '\\') j++;
				j++;
			}
			blank(i + 1, Math.min(j, source.length));
			i = j + 1;
			continue;
		}

		i++;
	}

	return out.join('');
}

/** The top-level `header { ... }` blocks of a LESS file, as source text. */
function topLevelBlocks(source: string): { header: string; text: string }[] {
	const masked = mask(source);
	const blocks: { header: string; text: string }[] = [];

	let depth = 0;
	let parens = 0;
	let statementStart = 0;
	let headerEnd = 0;

	for (let i = 0; i < masked.length; i++) {
		const ch = masked[i];

		// `@{name}` interpolation: its braces are not a block.
		if (ch === '@' && masked[i + 1] === '{') {
			const close = masked.indexOf('}', i);
			i = close < 0 ? masked.length : close;
			continue;
		}

		if (ch === '(') parens++;
		else if (ch === ')') parens = Math.max(0, parens - 1);
		else if (ch === '{') {
			if (depth === 0) headerEnd = i;
			depth++;
		} else if (ch === '}') {
			depth = Math.max(0, depth - 1);

			if (depth === 0) {
				const header = masked.slice(statementStart, headerEnd).trim();
				const leading = masked.slice(statementStart).search(/\S/);
				blocks.push({
					header,
					text: source.slice(statementStart + Math.max(0, leading), i + 1),
				});
				statementStart = i + 1;
			}
		} else if (ch === ';' && depth === 0 && parens === 0) {
			// A top-level statement with no block (an @import, a variable).
			statementStart = i + 1;
		}
	}

	return blocks;
}

/** Keeps only what a component can call: `.name(...) { }` and `.name { }`. */
function classify(header: string): { name: string; kind: 'mixin' | 'ruleset' } | null {
	const mixin = /^\.([A-Za-z_][\w-]*)\s*\(/.exec(header);
	if (mixin) return { name: mixin[1], kind: 'mixin' };

	const ruleset = /^\.([A-Za-z_][\w-]*)$/.exec(header);
	if (ruleset) return { name: ruleset[1], kind: 'ruleset' };

	return null;
}

const NAME = /\.([A-Za-z_][\w-]*)/g;

/** Every `.name` mentioned anywhere in the platform's LESS. */
function platformNames(platformRoot: string): Set<string> {
	const names = new Set<string>();

	const walk = (dir: string) => {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) walk(full);
			else if (entry.name.endsWith('.less')) {
				for (const match of fs.readFileSync(full, 'utf8').matchAll(NAME)) names.add(match[1]);
			}
		}
	};

	walk(platformRoot);
	return names;
}

/**
 * The names a component defines or uses as selectors, i.e. every `.name` that is
 * not a plain call (`.name;` / `.name(args);`). Calls are what the library is
 * for, so they are the one mention that must not exclude a name.
 */
function ownNames(componentCode: string): Set<string> {
	const code = mask(componentCode);
	const names = new Set<string>();

	for (const match of code.matchAll(NAME)) {
		const after = code.slice(match.index + match[0].length);
		const isCall = /^\s*(\((?:[^()]|\([^()]*\))*\))?\s*(!important\s*)?(;|\})/.test(after);
		if (!isCall) names.add(match[1]);
	}

	return names;
}

export interface TemplateMixins {
	/** LESS text with every template definition this component can use. */
	forComponent(componentCode: string): string;
}

/**
 * @param platformRoot  the mirrored platform LESS (its names are never overridden)
 * @param templateFiles  the template files to read, as paths relative to platformRoot
 */
export function createTemplateMixins(platformRoot: string, templateFiles: string[]): TemplateMixins {
	let blocks: TemplateBlock[] | null = null;
	let taken: Set<string> | null = null;

	function load() {
		if (blocks && taken) return { blocks, taken };

		const found: TemplateBlock[] = [];

		for (const file of templateFiles) {
			const source = fs.readFileSync(path.join(platformRoot, file), 'utf8');

			for (const block of topLevelBlocks(source)) {
				const kind = classify(block.header);
				if (kind) found.push({ ...kind, text: block.text });
			}
		}

		blocks = found;
		taken = platformNames(platformRoot);

		return { blocks, taken };
	}

	return {
		forComponent(componentCode) {
			const library = load();
			const own = ownNames(componentCode);

			return library.blocks
				.filter((block) => !library.taken.has(block.name) && !own.has(block.name))
				.map((block) => block.text)
				.join('\n');
		},
	};
}
