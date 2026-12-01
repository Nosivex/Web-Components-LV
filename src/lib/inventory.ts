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
// This file is deliberately pure -- no Node APIs, no env -- so the editor island
// (browser) and the server pages can both import it. The server-side fetch and
// cache live in inventory-server.ts.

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

/** Where the preview reads inventory from when INVENTORY_URL is not set. */
export const DEFAULT_INVENTORY_URL =
	'https://fedtraining1.clients.dealerspike.net/inventory-json.asp';

/**
 * Browser-side loader. It goes through our own /api/inventory rather than the
 * dealer site directly, so it never depends on that site's CORS allow-list.
 */
export async function fetchInventoryViaApi(request: InventoryRequest): Promise<InventoryResponse> {
	const params = new URLSearchParams({ featured: request.featured ? '1' : '0' });
	if (request.limit) params.set('limit', String(request.limit));

	const response = await fetch(`/api/inventory?${params}`);
	const body = (await response.json().catch(() => null)) as InventoryResponse | null;

	if (!response.ok || !body?.ok) {
		throw new Error(body?.error ?? `El servicio de inventario respondió ${response.status}`);
	}

	return body;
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
