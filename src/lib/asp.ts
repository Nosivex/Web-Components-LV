// Stands in for the Classic ASP runtime when previewing a component.
//
// Components ship into an ASP platform, so their markup contains server-side
// blocks that no browser will ever evaluate. Rather than implement ASP, we
// substitute the two shapes that actually appear in the source:
//
//   <%=TXT_IMG_PATH%>                        a variable  -> its stored value
//   <% = txtRetriever("landing","C2") %>     a call      -> a named placeholder
//
// The one exception is the featured-inventory pattern (PromosNG / RenderFeatured),
// which is rendered with real units when the caller supplies them -- see
// inventory.ts -- GetSlideShowResponsive("Name"), which leaves a slot that
// the preview fills with the dealer's real slideshow, and the CMS text blocks
// (txtRetriever and oCKEditor.RenderEditable), which leave a slot the preview
// fills with the dealer's real snippet -- see dealer-bridge.ts.
// Anything else is left as a placeholder, since guessing at it would make the
// preview lie about what the real platform will render.

import {
	inventoryMarker,
	renderFeaturedMarkup,
	type InventoryRequest,
	type InventoryResponse,
} from './inventory';
import { slideshowSlot, snippetSlot, snippetToken, type SnippetCall } from './dealer-bridge';

/** Matches an ASP block and captures its inner expression. */
const ASP_BLOCK = /<%\s*=?\s*([\s\S]*?)\s*%>/g;

/** The statement block that builds the promo list: `... PromosNG( ) ... then`. */
const INVENTORY_SETUP = /PromosNG\s*\(/i;

/** `RenderFeatured(oPromos, "invFeaturedElement")`, capturing the element id. */
const RENDER_FEATURED = /RenderFeatured\s*\(\s*[A-Za-z_]\w*\s*,\s*["']([^"']+)["']\s*\)/i;

const END_IF = /^end\s+if$/i;

/**
 * The whole `if NOT oPromos Is Nothing then ... End if` region. With no units
 * the platform prints nothing for it, heading included.
 */
const INVENTORY_REGION =
	/<%[^%]*PromosNG\s*\([\s\S]*?\bthen\s*%>[\s\S]*?<%\s*end\s+if\s*%>/i;

/**
 * `GetSlideShowResponsive("Promo-SlideShow")`, capturing the slideshow's name.
 * The name is a folder under /images/slideshow, so only its safe characters
 * are accepted; anything else stays a plain placeholder.
 */
const SLIDESHOW_CALL = /^GetSlideShowResponsive\s*\(\s*["']([A-Za-z0-9_-]{1,60})["']\s*\)$/i;

/** A bare variable reference, e.g. TXT_IMG_PATH or my_var2. */
const SIMPLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** `txtRetriever("page","key")`, capturing the argument list. */
const TXT_RETRIEVER_CALL = /^txtRetriever\s*\(([\s\S]*)\)$/i;

/** `oCKEditor.RenderEditable(editable, "type", page, "section", "key", "")`, capturing the arguments. */
const RENDER_EDITABLE_CALL = /^oCKEditor\.RenderEditable\s*\(([\s\S]*)\)$/i;

/** A quoted literal such as "landing" or 'home'. */
const QUOTED_LITERAL = /^(["'])([^"']*)\1$/;

/** The characters a CMS page, section, key or type may use (same rule as snippet-html.asp). */
const SNIPPET_IDENT = /^[A-Za-z0-9_-]{1,80}$/;

/**
 * The page the dealer's homepage is built for. Its ASP passes `strPage`, a page
 * variable the preview does not set, so that one name falls back to it.
 */
const HOMEPAGE = 'index';

/** A function call, e.g. txtRetriever("landing","Content2"). */
const FUNCTION_CALL = /^([A-Za-z_][A-Za-z0-9_]*)\s*\(/;

export interface AspResolution {
	code: string;
	/**
	 * Variable names the code referenced that are defined nowhere. They render
	 * as an empty string (which is what ASP itself does), so the editor lists
	 * them instead — an invisible gap is otherwise very hard to diagnose.
	 */
	missing: string[];
	/** Function calls that were replaced by a placeholder. */
	placeholders: string[];
	/** True when the featured-inventory blocks were rendered with real units. */
	usedInventory: boolean;
}

/**
 * Whether this ASP builds a promo list the platform way, and how it filters it.
 * Null when it does not, so callers can skip fetching inventory entirely.
 */
export function inventoryRequestFor(aspCode: string): InventoryRequest | null {
	if (!INVENTORY_SETUP.test(aspCode)) return null;

	return { featured: /\.isfeatured\s*\(\s*1\s*\)/i.test(aspCode) };
}

/** One argument of a call, as a string when it is a literal or a defined variable. */
function snippetArgument(raw: string, variables: Record<string, string>): string | undefined {
	const literal = QUOTED_LITERAL.exec(raw);
	if (literal) return literal[2];
	if (SIMPLE_NAME.test(raw)) return variables[raw];
	return undefined;
}

function isSnippetIdent(value: string | undefined): value is string {
	return value !== undefined && SNIPPET_IDENT.test(value);
}

/**
 * The CMS snippet an ASP call prints, or null when the call is neither of the
 * two text-block shapes or its arguments cannot be read.
 */
export function snippetCallFor(
	expression: string,
	variables: Record<string, string>,
): SnippetCall | null {
	const txt = TXT_RETRIEVER_CALL.exec(expression);

	if (txt) {
		const args = txt[1].split(',').map((arg) => arg.trim());
		if (args.length !== 2) return null;

		const page = snippetArgument(args[0], variables);
		const key = snippetArgument(args[1], variables);
		if (!isSnippetIdent(page) || !isSnippetIdent(key)) return null;

		return { source: 'txt', page, key };
	}

	const editable = RENDER_EDITABLE_CALL.exec(expression);

	if (editable) {
		// Arguments: editable flag, type, page, section, key, default text. The
		// flag only matters on the dealer site (edit mode), so it is ignored here.
		const args = editable[1].split(',').map((arg) => arg.trim());
		if (args.length < 5) return null;

		const type = snippetArgument(args[1], variables);
		const page = snippetArgument(args[2], variables) ?? (args[2] === 'strPage' ? HOMEPAGE : undefined);
		const section = snippetArgument(args[3], variables);
		const key = snippetArgument(args[4], variables);
		if (!isSnippetIdent(type) || !isSnippetIdent(page) || !isSnippetIdent(section) || !isSnippetIdent(key)) {
			return null;
		}

		return { source: 'ckeditor', type, page, section, key };
	}

	return null;
}

/**
 * True when `offset` sits inside an open HTML tag (e.g. inside `src="..."`),
 * where injecting a `<span>` slot would break the attribute.
 */
function isInsideHtmlTag(source: string, offset: number): boolean {
	for (let i = offset - 1; i >= 0; i--) {
		const ch = source[i];
		if (ch === '>') {
			// Skip ASP closing delimiters (`%>`) so a preceding ASP block inside
			// the same tag does not look like the end of an HTML tag.
			if (i > 0 && source[i - 1] === '%') {
				i--;
				continue;
			}
			return false;
		}
		if (ch === '<') {
			if (source[i + 1] === '%') continue;
			return true;
		}
	}
	return false;
}

/**
 * Substitutes ASP blocks using the given variables.
 *
 * `variables` should already be the merged map: global values with the
 * component's own overrides applied on top. See mergeVariables().
 *
 * `inventory` is optional. When given, the PromosNG / RenderFeatured blocks are
 * replaced by the markup the platform would print for those units; without it
 * they fall back to placeholders like any other server-side call.
 *
 * Pass 'defer' when the units cannot be known yet (the server renders before a
 * browser exists to ask the dealer for them): the blocks are consumed the same
 * way, but RenderFeatured leaves a marker that the page script later swaps for
 * the carousel -- see fillInventoryMarkers() in inventory.ts.
 */
export function resolveAsp(
	aspCode: string,
	variables: Record<string, string>,
	inventory: InventoryResponse | 'defer' | null = null,
): AspResolution {
	const missing = new Set<string>();
	const placeholders = new Set<string>();
	let usedInventory = false;
	let inventoryIfOpen = false;
	const request = inventoryRequestFor(aspCode);

	// No units: the platform's `if NOT oPromos Is Nothing` is false, so the whole
	// region -- heading and wrapper included -- renders nothing.
	const source =
		inventory && inventory !== 'defer' && inventory.units.length === 0
			? aspCode.replace(INVENTORY_REGION, () => {
					usedInventory = true;
					return '';
				})
			: aspCode;

	const code = source.replace(ASP_BLOCK, (_match, rawExpression: string, offset: number) => {
		const expression = rawExpression.trim();

		if (!expression) return '';

		if (inventory) {
			if (INVENTORY_SETUP.test(expression)) {
				usedInventory = true;
				inventoryIfOpen = /\bthen$/i.test(expression);
				return '';
			}

			const featured = RENDER_FEATURED.exec(expression);

			if (featured) {
				usedInventory = true;
				return inventory === 'defer'
					? inventoryMarker(featured[1], request?.featured ?? false)
					: renderFeaturedMarkup(inventory.units, featured[1]);
			}

			// Closes the `if ... then` the setup block opened, nothing else.
			if (inventoryIfOpen && END_IF.test(expression)) {
				inventoryIfOpen = false;
				return '';
			}
		}

		// The platform prints the dealer's slideshow here. It cannot be run, so a
		// slot stays in its place and the preview fills it in the browser; see
		// dealer-bridge.ts.
		const slideshow = SLIDESHOW_CALL.exec(expression);

		if (slideshow) return slideshowSlot(slideshow[1]);

		// A CMS text block. Filled in the browser from snippet-html.asp, see
		// dealer-bridge.ts. Calls with arguments this cannot read fall through to
		// the placeholder below, like any other unknown call.
		const snippet = snippetCallFor(expression, variables);

		if (snippet) return isInsideHtmlTag(source, offset) ? snippetToken(snippet) : snippetSlot(snippet);

		if (SIMPLE_NAME.test(expression)) {
			const value = variables[expression];

			if (value === undefined) {
				missing.add(expression);
				// Empty string, matching what ASP prints for an undefined
				// variable. The name is reported through `missing` instead.
				return '';
			}

			return value;
		}

		const call = FUNCTION_CALL.exec(expression);

		if (call) {
			placeholders.add(call[1]);
			return `[${call[1]}]`;
		}

		// Some other server-side expression. Show it is a placeholder rather
		// than dropping it silently.
		placeholders.add(expression);
		return `[${expression}]`;
	});

	return { code, missing: [...missing], placeholders: [...placeholders], usedInventory };
}

/**
 * Global variables with the component's own on top.
 *
 * Component-level entries win, which is the point of having both: a component
 * can preview against a specific value without changing what every other
 * component sees.
 */
export function mergeVariables(
	global: Record<string, string>,
	component: Record<string, string>,
): Record<string, string> {
	return { ...global, ...component };
}

/**
 * Every variable name an ASP source references, in order of first appearance.
 * Used by the editor to offer the author the names their code actually needs.
 */
export function referencedVariableNames(aspCode: string): string[] {
	const names = new Set<string>();

	for (const match of aspCode.matchAll(ASP_BLOCK)) {
		const expression = match[1].trim();
		if (SIMPLE_NAME.test(expression)) {
			names.add(expression);
		}
	}

	return [...names];
}
