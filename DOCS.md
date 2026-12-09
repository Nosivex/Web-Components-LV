# Component Library — How It Works

An admin tool for storing reusable web components (ASP + LESS + jQuery) and
previewing them live, outside the real ASP platform.

## The problem it solves

Our components ship into a Classic ASP site. Their source contains `<% %>`
blocks a browser will never run, their LESS depends on platform variables and
mixins, and their JS is jQuery 1.10.2. So you cannot just open the files in a
browser and see the component. This tool reproduces enough of the platform to
render it faithfully while you edit.

## Pages

| Route | What it does |
|---|---|
| `/admin/pages` | Pages and subpages. A page groups components; a subpage nests one level under another page. |
| `/admin/pages/<adminSlug>` | The components inside one page. |
| `/admin/pages/<adminSlug>/components/new` <br> `/admin/pages/<adminSlug>/components/<id>` | The editor. Create, edit and delete live here. |
| `/admin/variables` | Global ASP variables. |
| `/admin/configuration` | What the preview environment loads. |

The admin URL uses a separate unguessable `admin_slug`, so the management link
is not derivable from the public one.

These pages are the site's **main navigation**. Developers can also hand-write
their own Astro pages and pull in components by reference — see
[Using a component in your own page](#using-a-component-in-your-own-page).

## The editor

Four tabs, each a CodeMirror 6 editor with syntax colours, line numbers and
auto-indent:

| Tab | What goes in it |
|---|---|
| **ASP** | The markup, `<% %>` blocks and all. |
| **LESS** | The component's styles. |
| **Mixins** | LESS mixins this one component needs. Compiled *before* its LESS, so the LESS can call them. Define them with parentheses — `.thing() { … }` — or a plain `.thing { … }` ruleset is emitted as real CSS. Platform mixins are already available here without declaring anything. |
| **JS** | jQuery or vanilla. |

A **Formatear** button runs Prettier on the active tab. If the code cannot be
parsed you get the error and your code is left exactly as you wrote it; nothing
is silently rewritten.

Above the tabs, a strip shows **who created** the component, **when it was last
modified**, and its **reference snippet** with a copy button.

### Compiling is explicit

The preview only rebuilds when you press **Compilar**. It is not reactive.

Compiling is a ~140 ms server round trip that can fail, so rebuilding on every
keystroke meant error messages flashing up for code that was simply half-typed.
When the editor has drifted from what the preview is showing, a **Código
cambiado** badge appears next to the button — so on-demand compiling never
leaves you looking at a stale preview without knowing it.

Opening an existing component compiles once automatically, so you see it
immediately. A new, empty component compiles nothing until you ask.

### Why the preview is an iframe

The component's JS has to genuinely run, and its LESS must not leak into the
admin's own styling. So the preview is an `<iframe>` with a fresh document.

It is sandboxed with `allow-scripts` but deliberately **without**
`allow-same-origin`. Those two together are an escape hatch: the framed page
could then reach `parent.document` and remove its own sandbox. Leaving
`allow-same-origin` off gives the frame an opaque origin — component code can
do anything to its own document and still cannot touch the admin DOM, cookies,
or the Supabase session token.

The whole document reloads on every change rather than being patched in place.
jQuery code is not idempotent: `$(document).ready`, event bindings and plugins
stack up if you re-run them over an already-mutated DOM, and you end up with
double-bound handlers and a preview that lies. A fresh document is the only
thing that matches a real page load.

### Errors you will see

- **LESS / Mixins / Variables del sitio / Plataforma:** a compile error, tagged
  with which of those four regions it came from and, where the region is one you
  can edit, the line number *within that region*. This matters: without it, a
  fault in your mixins or in Configuration looks like a fault in your LESS, at a
  line number that does not exist in the tab you are staring at.
- **JS:** an uncaught error from inside the preview. The sandbox has no visible
  console, so the frame reports its own errors back to the editor.
- **Missing variables:** listed above the variables panel with a "Definir"
  shortcut.

## Using a component in your own page

Every component has a short **reference number** (`ref`), shown in the editor
and in the component list. Drop it into any hand-written Astro page:

```astro
---
import CodeComponent from '../components/CodeComponent.astro';
export const prerender = false;
---

<CodeComponent id="1" />
```

That renders the live example plus its source, collapsed per language. Props:

| Prop | Default | What it does |
|---|---|---|
| `id` | required | The component's `ref` number. |
| `showCode` | `true` | `false` shows only the live example, no source listing. |
| `height` | `"520px"` | Height of the preview frame. |

`ref` is a separate sequential column, not the uuid primary key, precisely so
this tag stays writable by hand — `id="1"` is usable, a uuid is not.

Nothing about such a page lives in the database: it does not appear in the admin
navigation and is unaffected if someone reorganises pages. The only thing it
reads from the database is each component it names.

Everything runs on the server. The source listing is highlighted by Astro's
built-in `<Code />` (Shiki), so it ships **zero client JavaScript** — verified:
the production build emits no client chunk for `CodeComponent`. The sandboxed
iframe is the same one the editor uses, with the same
`allow-scripts`-without-`allow-same-origin` isolation.

A working example lives at `src/pages/example-manual-page.astro`; copy it as a
starting point. A `ref` that does not exist renders a visible error rather than
nothing, since it means a typo in hand-written markup.

## ASP variables

Two shapes appear in our source, and they are handled differently:

| In your ASP | In the preview |
|---|---|
| `<%=TXT_IMG_PATH%>` | The variable's stored value. |
| `<% = txtRetriever("landing","Content2") %>` | A placeholder: `[txtRetriever]`. |

An undefined variable renders as an empty string — the same thing ASP does —
and its name is reported in the editor so an invisible gap is not a mystery.

**The stored `asp_code` always keeps the real `<% %>` blocks.** Only the preview
substitutes them, so what you copy out is still valid ASP.

### Two levels

- **Global** (`/admin/variables`) — shared across every component. Put things
  like `TXT_IMG_PATH` here.
- **Per component** (variables panel in the editor) — overrides a global of the
  same name. Useful for previewing one component against a specific value
  without changing what everything else sees. These are a preview aid; they are
  not part of the published code.

## Real inventory (PromosNG / RenderFeatured)

Components that list units are written against the platform's server objects:

```asp
<% DIM objPromos : Set objPromos = PromosNG( )
   Call objPromos.DealerID(TXT_DEALERSHIP_ID).isfeatured(1).LoadPromos().RenderMarkup()
   DIM oPromos : Set oPromos = objPromos.Promos
   if NOT oPromos Is Nothing then %>
   ...
   <%Response.Write(RenderFeatured(oPromos, "invFeaturedElement"))%>
<%End if%>
```

When the ASP contains `PromosNG(`, the preview renders it with the **real units**
of a dealer site instead of `[DIM objPromos ...]` placeholders. The three blocks
are consumed (setup, `RenderFeatured`, and its closing `End if`) and the
`RenderFeatured` call is replaced by the carousel markup the platform prints:
`#invFeaturedElement.carousel-promo` with one `li.featuredVehicle` per slide and
the previous / next controls. Class names, attribute order and slide structure
match the platform's output (checked unit by unit against the live HTML), so a
component's LESS and JS see the same DOM they would on the dealer site. With no
units, the whole `if` region renders nothing, as it does there.

Where the units come from: `inventory-json.asp`, an endpoint that lives **in the
dealer site's project** (not here) and returns the same units as JSON, ordered by
unit id. The URL defaults to the fedtraining1 site and can be changed with the
optional `PUBLIC_INVENTORY_URL` env var.

**The units are requested from the visitor's browser, never from this app's
server.** The dealer site is behind Cloudflare, which answers `403` to requests
coming from Vercel's datacenter network but serves the same URL to a browser;
the endpoint sends `Access-Control-Allow-Origin: *`, so the browser may read it.

| Piece | Role |
|---|---|
| `src/lib/inventory.ts` | Pure: types, `fetchInventory()` (browser, 6 s timeout, 60 s cache), `renderFeaturedMarkup()`, and the marker helpers. |
| `resolveAsp(..., inventory)` | Given units (editor), replaces the blocks with the carousel. Given `'defer'` (`<CodeComponent />`, rendered on the server) it leaves a `<!--ds-inventory:...-->` marker instead. |
| `CodeComponent.astro` script | Before filling the iframe, loads the units, swaps the marker for the carousel (`fillInventoryMarkers()`), and shows the note above the example if loading fails. |

Notes:

- `.isfeatured(1)` in the ASP maps to `featured=1`; without it the endpoint is
  asked for `featured=0`.
- Links are absolute (the preview has no base URL for the platform's relative
  `--xInventoryDetail?id=`). The platform's own `<script>` tags are replaced by a
  small loader that waits for jQuery, then loads Bootstrap's carousel plugin and
  `/src/V6/js/DS-Carousel.js` from the dealer site if they are missing.
- If the dealer site cannot be reached, the preview still renders: the unit
  blocks fall back to placeholders and the reason is shown above the preview
  (editor) or above the frame (`<CodeComponent />`).
- The component's **JS tab** takes plain JavaScript. Pasting `<script>` tags
  there is a syntax error inside the preview.

## Dealer data bridge (calendar events, testimonials, slideshows)

Two dealer widgets are the platform's jQuery plugins, driven entirely by the
component's own **JS tab**:

- **Events**: `/js/ds-events-Pro.js` (`dsEventsPro({...})`), data from
  `/default.asp?page=xjsEventsJson&...`, served by `events-json.asp`.
- **Testimonials**: `/js/ds-testimonials-widget.min.js` (`new SurveyWidget({...})`),
  data from `/src/util/xxFeaturedSurveys.asp?amount=N`, served by
  `testimonials-json.asp`.

Everything below is explained with the events plugin; testimonials work the same
way (the route table is in `src/lib/dealer-bridge.ts`).

```js
$('#eventsPro--option2 .index-events__list').dsEventsPro({
  calendarIDs: "12589", maxEvents: '3', truncateDesc: '80', template: '...',
  editEvents: function (events) { return events; },
});
```

Nothing about that changes here: the author keeps full control of every option
(how many events, the template, the calendar ids, `editEvents`, ...). The only
thing the preview has to solve is the plugin's data request. It calls
`/default.asp?page=xjsEventsJson&calendarIDs=...` with a **relative** URL, which
inside a preview resolves against this site (a `404`), so no events ever arrive.

When a component's JS mentions `dsEventsPro` / `xjsEventsJson` (events) or
`SurveyWidget` / `xxFeaturedSurveys` (testimonials), `buildPreviewDocument()` adds
a small script (`dealerPreviewBridge()` in `src/lib/dealer-bridge.ts`) right
before the component's JS, with only the routes that component uses. It
registers a jQuery `ajaxPrefilter` that:

1. rewrites that request to the matching `*-json.asp` on the dealer site, with
   the same query string;
2. unwraps the endpoint's `{ ok, calendars }` / `{ ok, testimonials }` response
   back into the bare array the plugin expects;
3. reports a failed request to the editor (the plugins themselves are silent).

Components whose JS uses none of them get a byte-identical preview.

`events-json.asp` and `testimonials-json.asp` live **in the dealer site's
project** (not here). They read the site's own endpoints, which send no CORS
headers, and serve the same data with `Access-Control-Allow-Origin: *`. The URLs
default to the fedtraining1 site and can be changed with the optional
`PUBLIC_EVENTS_URL` / `PUBLIC_TESTIMONIALS_URL` env vars. As with the inventory,
**the request is made by the visitor's browser, never by this app's server**
(Cloudflare refuses Vercel's network).

Notes:

- The preview also needs the plugin itself and jQuery in **Configuration >
  preview JS URLs** (`.../js/ds-events-Pro.js`,
  `.../js/ds-testimonials-widget.min.js`, `.../js/multislider.min.js`).
- `jqXHR.crossDomain` is forced to `true` in the prefilter. jQuery computes it
  from the original relative URL, before prefilters run, and would otherwise add
  `X-Requested-With`, forcing a CORS preflight the endpoint does not answer
  (reported by jQuery as a `404`, because a `srcdoc` page counts as local).
- Event links (`{linkURL}`) stay relative, exactly as the plugin builds them.

### Slideshows (`GetSlideShowResponsive`)

Slideshows are not a plugin: the dealer's index prints them on the **server**,

```asp
<div class="slideshow-promo"><%=GetSlideShowResponsive("Promo-SlideShow")%></div>
```

and the platform answers with a Bootstrap carousel (`#Promo-SlideShow.carousel.carousel-slideshow`)
whose slides are `background-image: url(/images/slideshow/...)`. Use the same
call in a component's **ASP tab**; the LESS tab styles it (`.slideshow-defaults`,
`.slideshow-sizer(...)`, `.carousel-nav-styler(...)`, ...), so any number of
designs can share the dealer's real slides.

- `resolveAsp()` (`src/lib/asp.ts`) does not run the call. It leaves a hidden
  slot, `<div hidden data-ds-slideshow="Promo-SlideShow">`, where it was. Only a
  literal name made of letters, digits, `_` and `-` is accepted; anything else
  stays a `[GetSlideShowResponsive]` placeholder.
- `buildPreviewDocument()` then adds a script (`slideshowBridge()` in
  `src/lib/dealer-bridge.ts`) that fetches `slideshow-html.asp?name=<name>` from the
  dealer site, makes the slides' root-relative image urls absolute, swaps the
  slot for the HTML (so the DOM is exactly what the platform prints) and
  starts the carousel (`$('.carousel').carousel()`; Bootstrap only auto-starts
  at window load, which the response usually misses). A failed request is
  reported to the editor.
- The platform's base CSS for `.carousel-slideshow` (`platform/slideshow.less`)
  is added **before** the component's CSS, because the preview compiles the
  platform by reference only and none of its rules reach the page. Components
  without a slideshow slot are unchanged.
- `slideshow-html.asp` lives **in the dealer site's project**. It runs the same
  `GetSlideShowResponsive(name)` and returns its HTML with
  `Access-Control-Allow-Origin: *` (errors: a non-200 status with `{ ok:false, error }`).
  Its URL defaults to the fedtraining1 site and can be changed with the optional
  `PUBLIC_SLIDESHOW_URL` env var. As above, the request is made by the visitor's
  browser.
- The slideshow arrives **after** the component's own JS has run, so a script in
  the JS tab that looks for `#Promo-SlideShow` right away will not find it.

### CMS snippets (`txtRetriever`, `oCKEditor.RenderEditable`)

The dealer's text blocks saved in the CMS are printed on the **server** with
one of two calls:

```asp
<% = txtRetriever("landing","Content1") %>
<%=oCKEditor.RenderEditable(true, "text", strPage, "home", "PreOwnedText", "")%>
```

- `resolveAsp()` does not run them. It leaves a hidden slot,
  `<span hidden data-ds-snippet-source="ckeditor" data-ds-snippet-page="index" ...>`,
  that carries the call's arguments. Any snippet created in the CMS works this
  way, with no list to keep in sync.
- The `true`/`false` first argument (edit mode on the dealer site) is ignored:
  the preview always requests the plain HTML.
- `strPage` is the page variable of the dealer's homepage, which the preview does
  not set, so it is read as `index`. Any other undefined variable makes the
  call a placeholder, as before.
- `buildPreviewDocument()` adds `snippetBridge()` (`src/lib/dealer-bridge.ts`),
  which fetches `snippet-html.asp` with `source`, `page`, `section`, `type` and
  `key` from the dealer site, makes root-relative links and images absolute, and
  swaps the slot for the snippet's HTML. An empty snippet removes the slot; an
  error is reported to the editor.
- `snippet-html.asp` lives **in the dealer site's project**. It runs the same
  calls and returns the HTML with `Access-Control-Allow-Origin: *`. Its URL defaults to the fedtraining1 site and
  can be changed with the optional `PUBLIC_SNIPPET_URL` env var.
- A call **inside an HTML attribute** (for example the YouTube ID in
  `src='//www.youtube.com/embed/<%=txtRetriever("videos","youtube")%>'`) cannot
  hold a `<span>`, so `resolveAsp()` leaves a plain token instead
  (`%%DS_SNIPPET:txt:videos:youtube%%`). The bridge fetches it and writes the
  value into that attribute. This works for any snippet, not only the video one,
  so a CMS snippet that holds a video ID, a URL or a whole embed can be used.
- Like the slideshow, the snippet arrives after the component's own JS has run.

## LESS compilation

A component's LESS is compiled **on the server**, against the platform's real
mixin files mirrored in `src/v6v7/_platform-less-ref/` (112 files, 1.1 MB).

Sources are concatenated in this order, each layer able to use the ones before
it: platform definitions → site variables (Configuration) → the **v7 template's
mixins** → the component's **Mixins** tab → the component's **LESS** tab.

So `.container`, `.transition()`, `.display-flex()`, `.fluid-property()`,
`@screen-lg-min` and the rest all just work, with nothing to declare. They are
read from the platform source, so they cannot drift from what production does.

### The template's mixins

A site's `main.less` is written against the v7 template's mixins
(`.carousel-nav-styler()`, `.finv-nav-layout()`, `.button-styler()`,
`.soc-icon-styler()`, ...), and a component's LESS uses most of them with other
parameters. Every v7 site ships them, so a component can call them without
pasting them into its **Mixins** tab. They come from the template files in
`src/v6v7/less/themes/blackdiamondhd/`, the same ones the sitewide compile uses.

They are **not** imported whole. LESS applies *every* definition that matches a
call, so a template mixin whose name already exists makes the call produce both
versions; imported whole, each template file changed the CSS of 11 to 65 of the
65 saved components. `src/lib/template-mixins.ts` builds, for each compile, the
set that cannot collide: a template definition is left out when its name is
already taken by the platform (e.g. `.display-flex()`, `.calc-text-color()`) or by
the component's own code. So a component that carries its own copy of a mixin
keeps using exactly that copy, and one that does not gets the template's.

- Only `.name(...) { }` mixins and plain `.name { }` rulesets (callable as
  `.name;`, like `.finv-defaults`) are offered; other template rules are not.
- The template's `variables.less` is imported *before* the platform, so the
  platform and Configuration override it. It only fills in the variables they do
  not define (the `@internal-*` ones the mixins read).
- An error raised inside a template mixin is reported as such, with the usual
  causes: wrong parameters, or a site variable missing in Configuration.
- Checked by compiling all saved components before and after: identical CSS,
  except the one that was missing a mixin.

Three details that are not obvious and will bite anyone changing this code:

1. **`math: 'always'` is mandatory.** The platform LESS is written for Less 3.x,
   where `/` always divides. Under Less 4's default (`parens-division`), a mixin
   like `.fluid-property` — which computes `(@max - @min) / (@end - @start) * 100`
   — fails with *"Operation on an invalid type"*.

2. **The context is imported with `@import (reference)`.** That makes every
   platform variable, mixin and class callable while emitting no CSS of its own
   (verified at 0 bytes). The compile output is only ever the component's own
   rules. `bootstrap.less` is imported whole rather than cherry-picking its
   variables/mixins files, because those are not self-contained and components
   call Bootstrap classes like `.container` as mixins.

3. **`/bootstrap-v3.2.0/...` imports are root-absolute** against the server's
   LESS root (`/src/less/`), which Node would read as a filesystem path. A
   custom `FileManager` remaps the leading slash to the mirror.

It runs server-side rather than in the browser because the platform files are on
disk there (less.js resolves their `@import` chains natively), it avoids shipping
1.1 MB of platform LESS to every editor session, and it keeps the ~156 KB browser
build of `less` out of the client bundle.

### Where the time goes

A compile started out at ~500 ms. Measured, it was three separate costs, and
LESS was the smallest of them:

| Cost | Before | After |
|---|---|---|
| `middleware` verifying the session | 160–260 ms | ~1 ms |
| Reading `settings` for the site variables | 130–500 ms | 0 ms (cached) |
| `less.render` parsing the platform context | 110–150 ms | unchanged |
| **Total, steady state** | **~500 ms** | **~140 ms median** |

Three things were done, in order of what the measurements justified:

1. **The middleware verifies the JWT locally.** It used to call
   `auth.setSession()`, a network round trip to Supabase Auth on *every*
   protected request. This project signs tokens with **ES256**, so
   `auth.getClaims()` can verify the signature against the project's JWKS —
   fetched once, then cached — in about 1 ms. Admin navigation dropped from
   ~200 ms to 12–17 ms as a side effect.

   The expired-token path is preserved deliberately: `getClaims()` rejects an
   expired JWT, and the middleware then falls back to `setSession()` to mint a
   new one from the refresh token and rewrite the cookies. Swapping in
   `getClaims()` *without* that fallback would log everyone out once an hour.

2. **The settings singleton is cached in memory.** One row, edited every few
   weeks, was costing a Supabase round trip per compile — frequently more than
   compiling. `settings.save` clears the cache explicitly so an edit applies at
   once; a 30 s TTL is the backstop for other serverless instances, which an
   explicit invalidation cannot reach. `/admin/configuration` deliberately
   reads *uncached*, since it is the surface that edits them.

3. **`less` is imported statically** in the actions module, which Astro loads at
   server start, so its 576 KB is parsed then rather than inside the first
   compile request.

### What is left, and why

The remaining ~140 ms is almost entirely `less.render` re-parsing the platform
context. Things that were measured and rejected:

- **Caching file reads:** the 112 files take **9 ms** to read from disk. Not the
  bottleneck; the cost is parsing and evaluating them.
- **Trimming the context:** the platform and Bootstrap files are mutually
  dependent — Bootstrap alone fails on `.transform`, the platform files alone
  fail on `.sr-only`. Neither half stands up without the other.
- A trivial one-rule component costs the same as the real 10 KB one, which
  confirms the component's own LESS is free next to the context.

Reusing a pre-parsed AST across compiles would be the next real win, but less.js
exposes no stable API for it.

## Configuration

Three fields. The first two are about what the preview *loads*; the third is
about what the compiler *knows*.

### External stylesheets

One URL per line, injected as `<link>` into the preview only — never into the
Astro admin pages. This is for icon fonts and any other external CSS the
platform loads in its own `<head>`:

```
//maxcdn.bootstrapcdn.com/font-awesome/4.7.0/css/font-awesome.min.css
//cdn.dealerspike.com/tp/iconmonstr-iconic-font/1.3.0/iconmonstr-iconic-font.min.css
```

Protocol-relative `//` URLs are fine — they are pinned to `https:`
automatically, so the same file loads in local dev and in production.

Note this is **not** where design-system CSS goes. The preview deliberately
injects no site baseline: a component is shown with its own compiled styles
only, not wrapped in the site's body, header and navbar CSS.

### Scripts

One URL per line, loaded before the component's own JS. jQuery goes here:

```
//ajax.googleapis.com/ajax/libs/jquery/1.10.2/jquery.min.js
```

Vanilla JS needs nothing extra. jQuery being present does not change how
`document.querySelector` behaves, so the two do not need separating.

### Site variables (LESS)

Only the values that **differ from site to site**, since those live in each
site's own theme rather than in the platform:

```less
@black: #0f0f0f;
@white: #ffffff;
@index-primary: #c8102e;
@img-path: "/images/";
```

Platform mixins and variables do **not** go here — see LESS compilation above.
If a component uses a theme variable that is not declared here, compilation
fails and the editor shows the error with the line number.

Copy real values from a site's `less/themes/<site>/variables.less`. Inventing
them makes the preview lie: the example theme's `@black` is `#0f0f0f`, and a
plausible-looking `#1a1a1a` produces visibly wrong colours.

## Data model

```
pages       id, parent_id, title, slug, admin_slug, description
components  id, ref, page_id, user_id, created_by_email, title,
            asp_code, less_code, mixins_code, js_code, variables,
            created_at, updated_at
variables   id, name, value                       -- global ASP variables
settings    preview_css_urls, preview_js_urls, preview_less_variables
```

`components.ref` is a `bigint generated always as identity` — the short number
`<CodeComponent id="…" />` uses.

`created_by_email` is denormalised on purpose: it lets the editor credit the
author without exposing `auth.users` to the client, and the credit survives that
account being deleted.

`updated_at` is stamped by the update action rather than by a trigger, so the
one place that writes components is the one place that stamps it.

`components.variables` is a JSON name→value map rather than its own table: it
is always read and written together with the component and edited as one block.
Global variables get a table because they are a shared registry with their own
screen.

Row level security is a shared-library model: everything is publicly readable
(components render on public pages) and any signed-in user can manage any row.

Schema lives in `supabase/migrations/20260907000000_init.sql` as one
starting-point migration that drops and recreates everything.

## Code layout

```
src/actions/index.ts              all mutations + the LESS compile (Astro Actions)
src/lib/asp.ts                    resolves <% %> blocks
src/lib/inventory.ts              real inventory: browser loader + RenderFeatured markup
src/lib/dealer-bridge.ts          events + testimonials + slideshows + CMS snippets: preview bridge for dealer data
src/lib/preview.ts                builds the iframe document
src/lib/less-server.ts            SERVER ONLY: compiles LESS vs platform mixins
src/lib/format.ts                 Prettier wrapper
src/lib/settings.ts               loads settings and global variables
src/components/CodeComponent.astro  renders one component anywhere, by ref
src/components/admin/
  ComponentEditor.tsx             the island: state, compile, save, delete
  CodePane.tsx                    one CodeMirror + Formatear
  ComponentPreview.tsx            the sandboxed iframe, driven by a snapshot
  VariablesPanel.tsx              per-component variables
src/pages/example-manual-page.astro    example of a hand-written page
```

`ComponentPreview` renders a **snapshot** of the code — the state as of the last
Compilar — rather than the live editor state. That is what makes compiling
explicit, and it makes staleness a plain comparison instead of extra state.

### Reference material (not application code)

```
src/v6v7/_platform-less-ref/      mirrored platform LESS — a RUNTIME dependency
src/v6v7/less/                    an example site theme, reference only
src/v6v7/site-example-structure.md  how a site on this platform is laid out
component-example/                a real component, used to verify the tool
```

`_platform-less-ref` is not documentation: the server reads it on every compile,
so it must stay committed and is listed in `astro.config.mjs` under the Vercel
adapter's `includeFiles` (enumerated, not globbed — `includeFiles` resolves each
entry with `realpath`, so `**` fails). Its risk is being a point-in-time copy;
refresh it from
`https://<site>.clients.dealerspike.net/src/less/platform/...` when the platform
moves.

`less/` and `site-example-structure.md` are read by people, not by the app.
Nothing under `src/v6v7/` should ever be imported by an Astro page.

`buildPreviewDocument()` is in `src/lib/` and not inside the island on purpose:
the public pages will need the identical document, so what an author sees while
editing is what the team sees later.

Mutations go through Astro Actions, not API routes, so the island gets
end-to-end types and Zod validation. Each handler builds a Supabase client from
the caller's own access token, so RLS evaluates the real `auth.uid()`.

Delete accepts form data so the per-row delete buttons stay plain
`<form method="POST">` and keep working with JavaScript disabled, while the
editor calls the same action with a `FormData`.

## Notes and limits

- The editor is `client:only` — CodeMirror needs a real DOM and cannot be
  server-rendered.
- `prettier` loads on first use, so it stays out of the initial bundle. Its
  entry points are listed in `astro.config.mjs` under `optimizeDeps.include`
  because Vite's dev scanner does not follow dynamic imports; without that the
  first format fails with *"Failed to fetch dynamically imported module"*.
- `less` is server-only and marked `ssr.external`, so Vite leaves it as a real
  Node dependency that can read the platform files from disk.
- The example LESS uses syntax Less 4 deprecates and warns about: `.container;`
  and `.ul-zero-out;` without parentheses, and `.transform ( … )` with a space
  before the parenthesis. It compiles, but the warnings are real.
- CodeMirror has no ASP mode; the HTML mode is used, which colours everything
  except the `<% %>` blocks. Prettier has no ASP parser either, so formatting
  ASP is best-effort via the HTML parser.
- Subpages are one level deep. Only top-level pages are offered as a parent,
  which makes a parent cycle impossible to create through the UI.
- The database-driven public pages (`/<slug>`, from the pages/subpages
  navigation) are not built yet. `<CodeComponent />` covers the hand-written
  case today, and those pages will reuse it.
- `<CodeComponent />` compiles the component's LESS on every request (~140 ms
  each). Fine for a docs page with a handful of components; if a page ever
  carries dozens, the compiled CSS is the thing to cache — key it on the
  component's `updated_at` plus the site variables.
