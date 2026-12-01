// Real dealer inventory for component previews.
//
// Components that list units are written against the platform's server-side
// objects:
//
//   <% DIM objPromos : Set objPromos = PromosNG( )
//      Call objPromos.DealerID(TXT_DEALERSHIP_ID).isfeatured(1).LoadPromos().RenderMarkup()
//      DIM oPromos : Set oPromos = objPromos.Promos
//      if NOT oPromos Is Nothing then %>
//        ...
//        <%Response.Write(RenderFeatured(oPromos, "invFeaturedElement"))%>
//      <%End if%>
//
// A browser cannot run that, so the preview asks a dealer site for the same
// units as JSON (inventory-json.asp, which lives on the dealer site) and
// rebuilds the markup RenderFeatured would have printed. See resolveAsp() in
// asp.ts for where this plugs in.
//
// The units are requested FROM THE BROWSER, never from this app's server. The
// dealer site sits behind Cloudflare, which answers 403 to requests that come
// from Vercel's datacenter network but serves the very same URL to a visitor's
// browser; inventory-json.asp sends CORS headers so the browser may read it.
//
// This file is deliberately pure -- no Node APIs -- so the editor island, the
// page scripts and the server-side resolveAsp() can all import it.

/** One unit, as inventory-json.asp returns it. */
export interface InventoryUnit {
	id: string;
	title: string;
	year: number | null;
	make: string;
	model: string;
	condition: string;
	type: string;
	class: string;
	mileage: number | null;
	notes: string;
	price: number | null;
	priceText: string | null;
	msrp: number | null;
	/** "1" when the image is a stock photo (the platform's `data-istrim`). */
	isTrimImage: string;
	image: string;
	/** Absolute URL of the unit's detail page. */
	url: string;
	/** Every attribute RenderFeatured printed, keyed by its CSS class. */
	attributes: Record<string, string>;
}

export interface InventoryResponse {
	ok: boolean;
	source: 'featured' | 'all';
	dealer: { id: number | null; name: string | null; url: string };
	count: number;
	units: InventoryUnit[];
	error?: string;
}

export interface InventoryRequest {
	/** Mirrors `.isfeatured(1)` in the ASP chain. */
	featured: boolean;
	limit?: number;
}

/** Where the preview reads inventory from when PUBLIC_INVENTORY_URL is not set. */
export const DEFAULT_INVENTORY_URL =
	'https://fedtraining1.clients.dealerspike.net/inventory-json.asp';

const FETCH_TIMEOUT_MS = 6_000;
const CACHE_TTL_MS = 60_000;

/** Dealer endpoint. PUBLIC_ so Astro ships it to the browser, where it is used. */
function inventoryUrl(): string {
	return (import.meta.env.PUBLIC_INVENTORY_URL as string | undefined)?.trim() || DEFAULT_INVENTORY_URL;
}

// A page can hold several components and an editor recompiles repeatedly; the
// same units are not worth asking for twice within a minute. Keyed by request
// shape, and it stores the promise so concurrent callers share one request.
const loads = new Map<string, { promise: Promise<InventoryResponse>; at: number }>();

/**
 * Loads the dealer's inventory. BROWSER ONLY -- see the note at the top.
 * Rejects with a readable message, so callers can show why the units are missing.
 */
export function fetchInventory(request: InventoryRequest): Promise<InventoryResponse> {
	const key = `${request.featured ? 1 : 0}:${request.limit ?? 0}`;
	const cached = loads.get(key);

	if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
		return cached.promise;
	}

	const url = new URL(inventoryUrl());
	if (!request.featured) url.searchParams.set('featured', '0');
	if (request.limit) url.searchParams.set('limit', String(request.limit));

	const promise = (async () => {
		let response: Response;

		try {
			response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
		} catch {
			// fetch gives no detail for a CORS or network failure, so say what is likely.
			throw new Error('could not reach the dealer site (network, CORS or timeout)');
		}

		if (!response.ok) {
			throw new Error(`the dealer site answered ${response.status}`);
		}

		const body = (await response.json().catch(() => null)) as InventoryResponse | null;

		if (!body || body.ok !== true || !Array.isArray(body.units)) {
			throw new Error(body?.error ?? 'invalid inventory response');
		}

		return body;
	})();

	loads.set(key, { promise, at: Date.now() });
	// A failed load must not be served from cache for the next minute.
	promise.catch(() => loads.delete(key));

	return promise;
}

// ---------------------------------------------------------------------------
// Deferred rendering
// ---------------------------------------------------------------------------
//
// The server renders a component's page before any browser exists to ask the
// dealer for units, so it leaves a marker where the carousel goes. The page
// script finds it, loads the units in the browser, and swaps the carousel in.

const MARKER_PATTERN = /<!--ds-inventory:([01]):([^>]*?)-->/g;

/** What resolveAsp() leaves in the markup for RenderFeatured when deferring. */
export function inventoryMarker(elementId: string, featured: boolean): string {
	return `<!--ds-inventory:${featured ? 1 : 0}:${elementId}-->`;
}

/** The distinct inventory requests a deferred document is waiting on. */
export function inventoryRequestsIn(html: string): InventoryRequest[] {
	const flags = new Set<boolean>();
	for (const match of html.matchAll(MARKER_PATTERN)) flags.add(match[1] === '1');
	return [...flags].map((featured) => ({ featured }));
}

/**
 * Replaces every marker with the carousel for its units. `unitsFor` returns null
 * when that request failed; its markers are removed rather than left in the page.
 */
export function fillInventoryMarkers(
	html: string,
	unitsFor: (featured: boolean) => InventoryResponse | null,
): string {
	return html.replace(MARKER_PATTERN, (_marker, featured: string, elementId: string) => {
		const inventory = unitsFor(featured === '1');
		return inventory ? renderFeaturedMarkup(inventory.units, elementId) : '';
	});
}

// ---------------------------------------------------------------------------
// Markup
// ---------------------------------------------------------------------------

const ATTRIBUTE_LABELS: Record<string, string> = {
	price: 'Price',
	price_text: 'Price',
	condition: 'Condition',
	year: 'Year',
	manuf: 'Make',
	model: 'Model',
	vehtypename: 'Type',
	bodysubtype: 'Class',
	notes: 'Notes',
	mileage: 'Mileage',
};

/** Text and attribute values come from another site, so they are escaped. */
function escapeHtml(value: string): string {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

/** Only plain http(s) URLs, and nothing that could break out of `url(...)`. */
function safeUrl(value: string): string {
	return /^https?:\/\/[^\s"'()<>\\]+$/i.test(value) ? value : '';
}

function labelFor(key: string): string {
	return ATTRIBUTE_LABELS[key] ?? key.charAt(0).toUpperCase() + key.slice(1);
}

function renderSlide(unit: InventoryUnit, index: number): string {
	const image = safeUrl(unit.image);
	const url = safeUrl(unit.url);
	const attributes = unit.attributes ?? {};

	const attributeItems = Object.entries(attributes)
		.map(
			([key, value]) =>
				`<li class='featuredVehicleAttr ${escapeHtml(key)}'><label>${escapeHtml(labelFor(key))}</label><span class='value'>${escapeHtml(value)}</span></li>`,
		)
		.join('\n');

	const titleYear = attributes.year ?? (unit.year === null ? '' : String(unit.year));
	const titleMake = attributes.manuf ?? unit.make ?? '';
	const titleModel = attributes.model ?? unit.model ?? '';

	const imageMarkup = image
		? `<div class='image-container'><div role='img'  class='image-container-image' style="background-image:url(${image});"></div>
<!--[if lt IE 9]>
<img class='image-container-image' src='${image}'>
<![endif]--></div>`
		: `<div class='image-container'></div>`;

	return `
<div class='item${index === 0 ? ' active' : ''}' data-slide-number='${index}'>
<ul>
<li class='featuredVehicle  thumb-${index} fb-1 cb-0 cl-False${unit.isTrimImage === '1' ? ' stockimg' : ''}' data-unitid='${escapeHtml(unit.id)}' data-istrim='${escapeHtml(unit.isTrimImage ?? '')}' data-msrp='${unit.msrp ?? ''}'>
<a  class='featured-content' href='${escapeHtml(url)}'>
<div class='vehicle-container'>
${imageMarkup}
<div class='data'><ul>
${attributeItems}

</ul><!-- .data ul --></div>
</div>
<div class='vehicle-title'><h3><span class='year'>${escapeHtml(titleYear)}</span><span class='manuf'>${escapeHtml(titleMake)}</span><span class='model'>${escapeHtml(titleModel)}</span></h3></div>
</a>
</li>

</ul>
</div>
`;
}

/**
 * Starts the carousel the way the platform does, for a preview document.
 *
 * On the real site the page already has jQuery, Bootstrap's carousel plugin and
 * /src/V6/js/DS-Carousel.js loaded. The preview loads jQuery *after* the
 * markup, and has neither of the other two, so this waits for jQuery and then
 * pulls in whichever piece is missing before calling `.DSCarousel()`.
 */
function carouselBootstrap(elementId: string, assetOrigin: string): string {
	const id = JSON.stringify(elementId).replace(/</g, '\\u003c');
	const origin = JSON.stringify(assetOrigin).replace(/</g, '\\u003c');

	return `<script type='text/javascript'>
(function () {
	var ELEMENT_ID = ${id};
	var ASSET_ORIGIN = ${origin};
	var BOOTSTRAP_JS = 'https://netdna.bootstrapcdn.com/bootstrap/3.1.1/js/bootstrap.min.js';

	function load(src, done) {
		var script = document.createElement('script');
		script.src = src;
		script.onload = done;
		script.onerror = done;
		document.head.appendChild(script);
	}

	function start() {
		var $carousels = $('#' + ELEMENT_ID + '.carousel-promo');
		if (!$carousels.length) return;
		if ($.fn.DSCarousel) { $carousels.DSCarousel(); }
		else if ($.fn.carousel) { $carousels.carousel(); }
	}

	function whenReady() {
		if (!window.jQuery) { return setTimeout(whenReady, 50); }
		var queue = [];
		if (!$.fn.carousel) queue.push(BOOTSTRAP_JS);
		if (!$.fn.DSCarousel && ASSET_ORIGIN) queue.push(ASSET_ORIGIN + '/src/V6/js/DS-Carousel.js');
		(function next() {
			var src = queue.shift();
			if (!src) return start();
			load(src, next);
		})();
	}

	whenReady();
})();
</script>`;
}

/**
 * What RenderFeatured(oPromos, elementId) prints: a Bootstrap carousel with one
 * unit per slide, plus its previous / next controls.
 *
 * Kept byte-for-byte compatible with the platform's own output (class names,
 * attribute order, slide structure) so a component's LESS and JS behave the
 * same here as on the dealer site. Two deliberate differences: links are
 * absolute, because the preview document has no base URL to resolve the
 * platform's relative `--xInventoryDetail?id=` against, and the platform's own
 * <script> tags are replaced by carouselBootstrap().
 */
export function renderFeaturedMarkup(units: InventoryUnit[], elementId: string): string {
	if (units.length === 0) return '';

	const id = escapeHtml(elementId);
	let assetOrigin = '';
	try {
		assetOrigin = new URL(units[0].url).origin;
	} catch {
		// No usable URL: the carousel still falls back to Bootstrap's own.
	}

	return `<div id='${id}' class='carousel  slide   carousel-promo ' data-interval='5000'  >
<div class='carousel-inner'>
${units.map(renderSlide).join('')}
</div>
<div class='carousel-nav'><a href='#${id}' class='left carousel-control' data-slide='prev' aria-label='Previous' role='button'><span class='fa fa-caret-left'></span></a><a href='#${id}' class='right carousel-control' data-slide='next' aria-label='Next' role='button'><span class='fa fa-caret-right'></span></a>
</div>

</div>
${carouselBootstrap(elementId, assetOrigin)}`;
}
