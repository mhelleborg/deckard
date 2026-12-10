/**
 * The Deckard logo: an angular eye behind a crosshair, with a glowing iris. Drawn on a 512-unit grid centred at
 * 256, 256 and placed with `eye()`. On the deck it uses only plain shapes, strokes and gradients: no filters, masks
 * or clip paths, which not every SVG renderer (Stream Deck's included) supports. "Glow" is a wider, faint stroke
 * under the bright one. The README and icon files opt in to real blur and grain filters with `rich`.
 *
 * The geometry is traced from the reference artwork: coordinates below are in the artwork's pixels relative to the
 * eye's centre, and `grid()` maps them onto the 512 grid (0.9 units a pixel).
 */

export const CYAN = "#22d3ee";
export const SILVER = "#e5e9ef";
export const ORANGE = "#f66400";

/** The cyan of the crosshair and arcs in the artwork (a touch greener than CYAN). */
const LINE = "#13d4ec";

export type EyeStyle = {
	/** Iris colour: the brand orange, or a status colour on the deck. */
	iris?: string;
	/** Hot centre of the iris. */
	core?: string;
	/** Crosshair, rings and arcs. */
	line?: string;
	/** The lids. */
	lid?: string;
	/** Draw the arcs above and below the eye (they read poorly below ~60 px). */
	arcs?: boolean;
	/** Draw the speed lines out of the eye's corners. */
	streaks?: boolean;
	/** Draw the faint wide strokes that fake a glow. */
	glow?: boolean;
	/** Overall opacity, for a watermark. */
	opacity?: number;
	/** Monochrome (one colour, no gradients): for Stream Deck's action list icons. */
	mono?: string;
	/** Text drawn in the iris instead of its scan lines (a count). */
	label?: string;
	/** Prefix for gradient ids, unique within one document. */
	id?: string;
	/** Browser-only finish (blur glow, grain on the metal) using SVG filters. Never on the deck. */
	rich?: boolean;
};

/** Grid units per pixel of the reference artwork. */
const S = 0.9;
const fx = (dx: number) => +(256 + dx * S).toFixed(2);
const fy = (dy: number) => +(256 + dy * S).toFixed(2);

/** Maps path data written in artwork pixels (relative to the eye's centre, absolute commands only) onto the grid. */
function grid(d: string): string {
	return d.replace(/([MLHVCAZ])([^MLHVCAZ]*)/g, (_m, cmd: string, args: string) => {
		const n = args.trim() ? args.trim().split(/[\s,]+/).map(Number) : [];
		const out: number[] = [];
		if (cmd === "H") n.forEach((x) => out.push(fx(x)));
		else if (cmd === "V") n.forEach((y) => out.push(fy(y)));
		else if (cmd === "A") for (let i = 0; i < n.length; i += 7) out.push(+(n[i] * S).toFixed(2), +(n[i + 1] * S).toFixed(2), n[i + 2], n[i + 3], n[i + 4], fx(n[i + 5]), fy(n[i + 6]));
		else for (let i = 0; i < n.length; i += 2) out.push(fx(n[i]), fy(n[i + 1]));
		return cmd + out.join(" ");
	});
}

/**
 * The upper-left lid; the other three are mirrors of it. A blade: a broad wing pointed at the eye's corner, whose
 * back rises in a curve to a thin band over the iris. A small notch marks where the band leaves the wing.
 */
const LID = grid(
	"M-269.5 -6.5 L-183 -66 H-126 C-100.4 -96.7 -44.5 -120 -13.5 -120 V-107.5 C-42.5 -107.5 -82.5 -80.5 -94.5 -68.5 L-97.5 -64.7 L-109.5 -55.7 L-186.3 -6.5 Z",
);
/** A needle out of the eye's corner, in the gap between the lids. */
const NEEDLE = grid("M-279.5 0 L-266 -3.6 L-262 0 L-266 3.6 Z");
const MIRRORS = ["", "matrix(-1 0 0 1 512 0)", "matrix(1 0 0 -1 0 512)", "matrix(-1 0 0 -1 512 512)"];

/** A hex colour scaled towards black by f (anything that is not #rgb or #rrggbb is returned as it is). */
function shade(c: string, f: number): string {
	const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c);
	if (!m) return c;
	const h = m[1].length === 3 ? [...m[1]].map((x) => x + x).join("") : m[1];
	return "#" + [0, 2, 4].map((i) => Math.round(parseInt(h.slice(i, i + 2), 16) * f).toString(16).padStart(2, "0")).join("");
}

/** Mixes two hex colours (t = 0 gives a); anything but #rrggbb gives a. */
function mix(a: string, b: string, t: number): string {
	const p = (c: string) => (/^#[0-9a-f]{6}$/i.test(c) ? [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) : null);
	const x = p(a);
	const y = p(b);
	if (!x || !y) return a;
	return "#" + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, "0")).join("");
}

/**
 * A filter that roughens a fill like the artwork's worn metal: fine grain, broad mottling and a few dark specks.
 * Browser-only. `amount` scales the effect.
 */
function grain(id: string, amount: number, seed: number): string {
	const grey = (a: number, b: number) => [0, 1, 2].map(() => `${a} 0 0 0 ${b}`).join(" ") + " 0 0 0 0 1";
	const fine = 0.28 * amount;
	const broad = 0.24 * amount;
	return (
		`<filter id="${id}" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB">` +
		`<feTurbulence type="fractalNoise" baseFrequency="0.75" numOctaves="2" seed="${seed}" result="f"/>` +
		`<feColorMatrix in="f" type="matrix" values="${grey(fine, 1 - fine / 2)}" result="fm"/>` +
		`<feTurbulence type="fractalNoise" baseFrequency="0.07" numOctaves="3" seed="${seed + 1}" result="b"/>` +
		`<feColorMatrix in="b" type="matrix" values="${grey(broad, 1 - broad / 2)}" result="bm"/>` +
		`<feTurbulence type="turbulence" baseFrequency="0.13" numOctaves="2" seed="${seed + 2}" result="s"/>` +
		`<feColorMatrix in="s" type="matrix" values="${grey(1, 0)}" result="sg"/>` +
		`<feComponentTransfer in="sg" result="sm"><feFuncR type="table" tableValues="1 1 1 1 1 1 1 1 ${(1 - 0.45 * amount).toFixed(2)}"/><feFuncG type="table" tableValues="1 1 1 1 1 1 1 1 ${(1 - 0.45 * amount).toFixed(2)}"/><feFuncB type="table" tableValues="1 1 1 1 1 1 1 1 ${(1 - 0.45 * amount).toFixed(2)}"/></feComponentTransfer>` +
		`<feBlend in="SourceGraphic" in2="fm" mode="multiply" result="t1"/>` +
		`<feBlend in="t1" in2="bm" mode="multiply" result="t2"/>` +
		`<feBlend in="t2" in2="sm" mode="multiply" result="t3"/>` +
		`<feComposite in="t3" in2="SourceGraphic" operator="in"/></filter>`
	);
}

/** Chord half-width of a circle of radius r at height dy from its centre. */
function chord(r: number, dy: number): number {
	return Math.sqrt(Math.max(0, r * r - dy * dy));
}

const f2 = (n: number) => +n.toFixed(2);

/**
 * The left half of a split arc (artwork pixels) as a filled band w wide on a circle of radius r round (0, oy), over
 * (side -1) or under (side 1) the eye: cut square to the crosshair at x = -xi, and level at its outer end, height ye.
 */
function arcBand(r: number, oy: number, side: 1 | -1, w: number, xi: number, ye: number): string {
	const ro = r + w / 2;
	const ri = r - w / 2;
	const dy = Math.abs(ye - oy);
	const yAt = (rad: number) => oy + side * chord(rad, xi);
	const sw = side < 0 ? 0 : 1;
	return grid(
		`M${-xi} ${f2(yAt(ro))} A${ro} ${ro} 0 0 ${sw} ${f2(-chord(ro, dy))} ${ye} L${f2(-chord(ri, dy))} ${ye} A${ri} ${ri} 0 0 ${1 - sw} ${-xi} ${f2(yAt(ri))} Z`,
	);
}

/** The upper-left quarter of the iris ring, w wide: its ends cut parallel to the crosshair, g either side of it. */
function ringQuarter(r: number, w: number, g: number): string {
	const ro = r + w / 2;
	const ri = r - w / 2;
	return grid(`M${-g} ${f2(-chord(ro, g))} A${ro} ${ro} 0 0 0 ${f2(-chord(ro, g))} ${-g} L${f2(-chord(ri, g))} ${-g} A${ri} ${ri} 0 0 1 ${-g} ${f2(-chord(ri, g))} Z`);
}

const RING_R = 76.5;
const crossV = (top: number, bottom: number) => grid(`M0 ${-top} V-107.5 M0 -90.5 V-61 M0 61 V90.5 M0 106.5 V${bottom}`);
/** The left arm of the horizontal crosshair, h high, its outer end cut on a slant. */
const crossH = (h: number) => grid(`M-165.5 ${-h / 2} H-64 V${h / 2} H${-165.5 + h * 0.7} Z`);
/** Faint teal slats between the lids and the ring, echoing the speed lines. */
const SLATS = grid("M-139 -21 H-89 M89 -21 H139 M-139 21 H-89 M89 21 H139");

/** Speed lines out of the left corner (y, inner end, outer end); the right ones mirror them. Inner ends are cut on the lid's slant. */
const STREAKS: [number, number, number][] = [
	[-42, -250.5, -440],
	[-22.5, -277.5, -470],
	[-3, -305.5, -488],
	[20, -280.5, -452],
	[40, -253.5, -408],
];
/** One path per speed line (each fades along its own length), h high. */
function streakPaths(h: number): string[] {
	return STREAKS.map(([y, x0, x1]) => {
		if (y === -3) return grid(`M${x1} ${y - h / 2} H${x0 + 1.5} L${x0 - 3} ${y} L${x0 + 1} ${y + h / 2} H${x1} Z`); // notched end
		const slant = y < 0 ? 1.45 * h : -1.45 * h;
		// A parallelogram: the inner end is cut parallel to the nearest lid edge.
		return grid(`M${x1} ${y - h / 2} H${x0 + slant / 2} L${x0 - slant / 2} ${y + h / 2} H${x1} Z`);
	});
}

/** The eye as SVG markup, centred at cx, cy and `width` px wide (it is about 0.65 as tall as wide, arcs included). */
export function eye(cx: number, cy: number, width: number, style: EyeStyle = {}): string {
	const k = width / 512;
	const id = style.id ?? "dk";
	const mono = style.mono;
	const rich = !mono && style.rich === true;
	const line = mono ?? style.line ?? LINE;
	const iris = mono ?? style.iris ?? ORANGE;
	const core = mono ?? style.core ?? "#ffe94f";
	const lid = mono ?? style.lid;
	const glow = style.glow ?? !mono;
	const arcs = style.arcs !== false;

	// Lines keep at least ~1.3 px on screen, so the crosshair and ring survive on small keys.
	const lw = (px: number) => Math.max(px * S, 1.3 / k);
	const wCross = lw(7.2);
	const wRing = lw(6.2);
	const wArc = lw(7.5);

	const defs: string[] = [];
	let lidUpper = line;
	let lidLower = line;
	let sphereFill = iris;
	let barFill = core;
	if (!mono) {
		// Brushed silver: dark at the blade's point, bright towards the band over the iris. Lower lids a shade darker.
		const g = (name: string, stops: [number, string][]) =>
			`<linearGradient id="${id}${name}" gradientUnits="userSpaceOnUse" x1="${fx(-270)}" y1="${fy(0)}" x2="${fx(-30)}" y2="${fy(-110)}">` +
			stops.map(([o, c]) => `<stop offset="${o}" stop-color="${c}"/>`).join("") +
			`</linearGradient>`;
		const tint = (c: string) => (lid ? lid : c);
		defs.push(
			g("lu", [
				[0, tint("#84888a")],
				[0.35, tint("#a8abad")],
				[0.7, tint("#cfd2d3")],
				[1, tint("#d9e3e6")],
			]),
			g("ll", [
				[0, tint("#7e8284")],
				[0.35, tint("#a0a4a6")],
				[0.7, tint("#b2b8b9")],
				[1, tint("#a9c6c9")],
			]),
			`<radialGradient id="${id}s" cx="0.5" cy="0.5" r="0.5" fx="0.62" fy="0.62"><stop offset="0" stop-color="${mix(iris, core, 0.32)}"/><stop offset="0.5" stop-color="${mix(iris, core, 0.1)}"/><stop offset="0.82" stop-color="${iris}"/><stop offset="1" stop-color="${shade(iris, 0.7)}"/></radialGradient>`,
			`<radialGradient id="${id}h" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="${iris}" stop-opacity="${glow ? 0.3 : 0.22}"/><stop offset="0.75" stop-color="${iris}" stop-opacity="${glow ? 0.2 : 0.15}"/><stop offset="1" stop-color="${iris}" stop-opacity="0"/></radialGradient>`,
			`<linearGradient id="${id}hs" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${iris}" stop-opacity="0"/><stop offset="0.3" stop-color="${iris}" stop-opacity="0.7"/><stop offset="0.7" stop-color="${iris}" stop-opacity="0.7"/><stop offset="1" stop-color="${iris}" stop-opacity="0"/></linearGradient>`,
			`<linearGradient id="${id}b" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${mix(core, iris, 0.35)}"/><stop offset="0.3" stop-color="${core}"/><stop offset="0.7" stop-color="${core}"/><stop offset="1" stop-color="${mix(core, iris, 0.35)}"/></linearGradient>`,
		);
		lidUpper = `url(#${id}lu)`;
		lidLower = `url(#${id}ll)`;
		sphereFill = `url(#${id}s)`;
		barFill = core;
		if (style.streaks)
			defs.push(
				`<linearGradient id="${id}t" x1="1" y1="0" x2="0" y2="0"><stop offset="0" stop-color="${line}" stop-opacity="0.9"/><stop offset="0.4" stop-color="${line}" stop-opacity="0.62"/><stop offset="0.7" stop-color="${line}" stop-opacity="0.28"/><stop offset="1" stop-color="${line}" stop-opacity="0"/></linearGradient>`,
			);
		if (rich)
			defs.push(
				`<filter id="${id}gl" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="5" result="b"/><feComponentTransfer in="b" result="c"><feFuncA type="linear" slope="0.55"/></feComponentTransfer><feMerge><feMergeNode in="c"/><feMergeNode in="SourceGraphic"/></feMerge></filter>`,
				`<filter id="${id}gi" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="14"/></filter>`,
				grain(`${id}gr`, 1, 7),
				`<radialGradient id="${id}gx"><stop offset="0" stop-color="#fffaf0" stop-opacity="0.8"/><stop offset="0.3" stop-color="#e8dccb" stop-opacity="0.35"/><stop offset="1" stop-color="#e8dccb" stop-opacity="0"/></radialGradient>`,
			);
	}

	const lidsOf = (d: string, which: number[]) => which.map((i) => (MIRRORS[i] ? `<path d="${d}" transform="${MIRRORS[i]}"/>` : `<path d="${d}"/>`)).join("");
	const upper = lidsOf(LID, [0, 1]);
	const lower = lidsOf(LID, [2, 3]);
	const needles = lidsOf(NEEDLE, [0, 1]);

	const cross = crossV(arcs ? 185 : 140, arcs ? 150.5 : 140);
	// Ring and arcs are filled bands (their ends cut square to the crosshair, the arcs' outer ends level).
	const wRingPx = wRing / S;
	const wArcPx = wArc / S;
	const both = (d: string, pair: number[]) => pair.map((i) => `<path d="${d}"${MIRRORS[i] ? ` transform="${MIRRORS[i]}"` : ""}/>`).join("");
	const ringQ = ringQuarter(RING_R, wRingPx, 16.5 - Math.max(0, wRingPx - 7) / 2);
	// A small white icon has no room for the ring: it keeps the lids, crosshair and a bigger pupil.
	const tiny = !!mono && k < 0.15;
	const bands: [string, number][] = tiny
		? [
				["", 1],
				["", 1],
			]
		: [
				[both(ringQ, [0, 1]), 0.5],
				[both(ringQ, [2, 3]), 0.36],
			];
	bands.push([both(crossH(lw(6.2) / S), [0, 1]), 0.82]);
	if (arcs)
		bands.push(
			[both(arcBand(242, 89, -1, wArcPx, 25, -86.4), [0, 1]), 0.8],
			[both(arcBand(238.7, -94.4, 1, wArcPx, 25, 91.3), [0, 1]), 0.6],
		);
	// The artwork lights its lines unevenly: the vertical crosshair brightest, the ring dimmest. On the deck the dim
	// ones are lifted so they still read on a small key.
	const lit = (o: number) => (rich ? o : mono ? 1 : Math.max(o, 0.8));
	const linePaths = (w: number, opacity: number, ring = true) =>
		`<g fill="none" stroke="${line}" stroke-linecap="butt">` +
		`<path d="${cross}" stroke-width="${wCross + w}" stroke-opacity="${opacity}"/>` +
		`</g>` +
		bands
			.filter((_b, i) => ring || i > 1)
			.map(([d, o]) =>
				w ? `<g fill="${line}" fill-opacity="${opacity}" stroke="${line}" stroke-opacity="${opacity}" stroke-width="${w}" stroke-linejoin="round">${d}</g>` : `<g fill="${line}" fill-opacity="${opacity * lit(o)}">${d}</g>`,
			)
			.join("");
	const streaks = style.streaks
		? `<g fill="${mono ? line : `url(#${id}t)`}">${[0, 1].flatMap((i) => streakPaths(4.6).map((d) => `<path d="${d}"${MIRRORS[i] ? ` transform="${MIRRORS[i]}"` : ""}/>`)).join("")}</g>`
		: "";

	// Iris: a ball of bright horizontal bars over a dim, slatted halo, or a label on a plain disc.
	const R = style.label || tiny ? 52 : 40;
	const irisMarkup = (() => {
		const c = (r: number, fill: string, extra = "") => `<circle cx="256" cy="256" r="${(r * S).toFixed(2)}" fill="${fill}"${extra}/>`;
		if (mono) return c(R, iris);
		const bar = (dy: number, half: number, h: number) => grid(`M${-half} ${dy - h / 2} H${half} V${dy + h / 2} H${-half} Z`);
		const halo =
			(rich ? `<circle cx="256" cy="256" r="${(48 * S).toFixed(2)}" fill="${iris}" fill-opacity="0.4" filter="url(#${id}gi)"/>` : "") +
			c(63, `url(#${id}h)`) +
			(style.label
				? ""
				: `<path d="${[-45, -32.5, -19.5, 19.5, 32.5, 45].map((dy) => bar(dy, chord(62, dy) * 0.95, 2.4)).join(" ")}" fill="url(#${id}hs)"/>`);
		if (style.label)
			return (
				halo +
				c(R, sphereFill) +
				`<text x="256" y="${256 + 17}" font-family="Bahnschrift, Segoe UI, sans-serif" font-size="${style.label.length > 2 ? 40 : 50}" font-weight="700" fill="#0a0a0a" text-anchor="middle">${style.label}</text>`
			);
		// Latitude lines of a ball seen side on: 20 degrees apart, so they crowd towards the poles.
		const bars = [-34.6, -25.7, -13.7, 13.7, 25.7, 34.6].map((dy) => bar(dy, chord(R, dy) + 1.5, Math.abs(dy) > 30 ? 3.2 : 4.2)).join(" ");
		return (
			halo +
			c(R, sphereFill) +
			`<path d="${bars}" fill="url(#${id}b)"/>` +
			// The middle bar runs past the ball towards the crosshair.
			`<path d="${bar(0, 52, 6)}" fill="url(#${id}b)"/>`
		);
	})();

	const edge = mono ? "" : ` stroke="#f2f6f8" stroke-opacity="0.75" stroke-width="${Math.max(1.3 * S, 0.6 / k).toFixed(2)}" stroke-linejoin="miter"`;
	const lids =
		(mono
			? // Thickened so the band over the iris stays at least ~1.5 px wide.
				`<g fill="${line}" stroke="${line}" stroke-width="${Math.max(0, 1.5 / k - 10.8).toFixed(1)}" stroke-linejoin="round">${upper}${lower}</g>` + (tiny ? "" : `<g fill="${line}">${needles}</g>`)
			: `<g${rich ? ` filter="url(#${id}gr)"` : ""}><g fill="${lidUpper}"${edge}>${upper}</g><g fill="${lidLower}"${edge}>${lower}</g></g>` +
				`<g fill="#d5d9db">${needles}</g>` +
				// Specular glints where the upper bands leave the wings, as in the artwork.
				(rich ? [-1, 1].map((sx) => `<ellipse cx="${fx(sx * 104)}" cy="${fy(-53)}" rx="${(18 * S).toFixed(1)}" ry="${(3 * S).toFixed(1)}" transform="rotate(${sx * 34} ${fx(sx * 104)} ${fy(-53)})" fill="url(#${id}gx)"/>`).join("") : ""));

	return (
		`<g transform="translate(${(cx - 256 * k).toFixed(2)} ${(cy - 256 * k).toFixed(2)}) scale(${k.toFixed(4)})"${style.opacity !== undefined ? ` opacity="${style.opacity}"` : ""}>` +
		(defs.length ? `<defs>${defs.join("")}</defs>` : "") +
		(glow && !rich ? linePaths(14, 0.13) : "") +
		(glow && !mono ? `<path d="${SLATS}" stroke="${line}" stroke-opacity="0.28" stroke-width="${lw(4)}"/>` : "") +
		// The ring is unlit in the artwork: in the rich finish it stays out of the glow.
		(rich ? bands.slice(0, 2).map(([d, o]) => `<g fill="${line}" fill-opacity="${o}">${d}</g>`).join("") : "") +
		`<g${rich ? ` filter="url(#${id}gl)"` : ""}>${linePaths(0, 1, !rich)}${streaks}</g>` +
		irisMarkup +
		lids +
		`</g>`
	);
}

/**
 * "DECKARD" as filled outlines, traced from the artwork: a wide geometric face with rounded D, C and R, a K whose
 * arms meet off the stem, and an A without a crossbar (a Λ). In artwork pixels: 888 wide, 84 high.
 */
const LETTERS: string[] = (() => {
	const t = 15.5;
	// D with rounded right corners: x0..x1, right stem from xs.
	const D = (x0: number, x1: number, xs: number) => {
		const ro = 24;
		const ri = 12;
		return (
			`M${x0} 0 H${x1 - ro} A${ro} ${ro} 0 0 1 ${x1} ${ro} V${84 - ro} A${ro} ${ro} 0 0 1 ${x1 - ro} 84 H${x0} Z ` +
			`M${x0 + t} ${t} V${84 - t} H${xs - ri} A${ri} ${ri} 0 0 0 ${xs} ${84 - t - ri} V${t + ri} A${ri} ${ri} 0 0 0 ${xs - ri} ${t} Z`
		);
	};
	const ro = 24;
	const ri = 12;
	return [
		D(0, 106, 90.5),
		// E: the middle arm is shorter.
		`M149 0 H235 V${t} H${149 + t + 0.5} V34 H225 V49.5 H${149 + t + 0.5} V${84 - t} H235 V84 H149 Z`,
		// C with rounded left corners.
		`M367 0 V${t} H${291.5 + ri} A${ri} ${ri} 0 0 0 291.5 ${t + ri} V${84 - t - ri} A${ri} ${ri} 0 0 0 ${291.5 + ri} ${84 - t} H367 V84 H${275.5 + ro} A${ro} ${ro} 0 0 1 275.5 ${84 - ro} V${ro} A${ro} ${ro} 0 0 1 ${275.5 + ro} 0 Z`,
		// K: the upper arm runs into the stem, the lower one springs from the upper arm's underside.
		`M411 0 H427 V41.7 L481.8 0 H504 L454.3 42.5 L506 84 H482.7 L441.8 51.7 L427 61.7 V84 H411 Z`,
		// Λ: flat apex, no crossbar.
		`M533 84 L580.5 0 H592.5 L640 84 H621 L586.5 22.5 L550 84 Z`,
		// R: rounded bowl, a straight leg from the bowl's foot.
		`M673 0 H738 A21 21 0 0 1 759 21 V34 A21 21 0 0 1 738 55 H735 L761.7 84 H741.7 L714.9 55 H688.5 V84 H673 Z M688.5 ${t} V40 H735 A8 8 0 0 0 743 32 V${t + 8} A8 8 0 0 0 735 ${t} Z`,
		D(798, 888, 872),
	];
})();

export const WORDMARK = LETTERS.join(" ");
/** Size of the wordmark in its own units. */
export const WORDMARK_WIDTH = 888;
export const WORDMARK_HEIGHT = 84;

/** Silver gradient and bevel for the wordmark, plus the grain filter when `rich`. Returns [defs, attributes]. */
export function wordmarkPaint(id: string, rich: boolean): [string, string] {
	const defs =
		`<linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#d4d6d7"/><stop offset="0.5" stop-color="#c3c5c6"/><stop offset="1" stop-color="#a9acae"/></linearGradient>` +
		(rich
			? grain(`${id}gr`, 1.3, 3)
			: "");
	return [defs, `fill="url(#${id})" stroke="#f4f7f8" stroke-opacity="0.8" stroke-width="1.2" stroke-linejoin="round"${rich ? ` filter="url(#${id}gr)"` : ""}`];
}

/**
 * The full logo: eye over the wordmark and tagline, on a dark field. For the README and docs. Laid out in the
 * reference artwork's pixels.
 */
export function logoLockup(): string {
	const [vx, vy, W, H] = [15, 170, 1040, 590];
	const [wmDefs, wmPaint] = wordmarkPaint("wm", true);
	return (
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx} ${vy} ${W} ${H}" width="${W}" height="${H}">` +
		`<defs>${wmDefs}` +
		`<radialGradient id="bg" cx="0.48" cy="0.42" r="0.75"><stop offset="0" stop-color="#02080a"/><stop offset="0.6" stop-color="#010304"/><stop offset="1" stop-color="#000000"/></radialGradient>` +
		`<linearGradient id="tl" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#03b4c4" stop-opacity="0.1"/><stop offset="0.18" stop-color="#03b4c4" stop-opacity="0.85"/><stop offset="1" stop-color="#03b4c4"/></linearGradient>` +
		`<filter id="tg" x="-10%" y="-50%" width="120%" height="200%"><feGaussianBlur stdDeviation="2.5" result="b"/><feComponentTransfer in="b" result="c"><feFuncA type="linear" slope="0.6"/></feComponentTransfer><feMerge><feMergeNode in="c"/><feMergeNode in="SourceGraphic"/></feMerge></filter>` +
		`</defs>` +
		`<rect x="${vx}" y="${vy}" width="${W}" height="${H}" rx="24" fill="url(#bg)"/>` +
		eye(522.5, 405, 512 / S, { streaks: true, id: "lk", rich: true }) +
		`<path transform="translate(99 577)" d="${WORDMARK}" ${wmPaint}/>` +
		`<g filter="url(#tg)">` +
		`<path d="M55 708.5 H186 V712 H55 Z" fill="url(#tl)"/><path d="M1018 708.5 H918 V712 H1018 Z" fill="url(#tl)" transform="translate(1936 0) scale(-1 1)"/>` +
		`<text x="219" y="723.5" textLength="671" lengthAdjust="spacing" font-family="Bahnschrift, 'DIN Alternate', 'Segoe UI', Helvetica, Arial, sans-serif" font-size="32" font-weight="400" fill="#1cb0c4">AGENT SESSION CONTROL</text>` +
		`</g>` +
		`</svg>`
	);
}

/**
 * The app tile (512 units square, for icon.svg and the marketplace PNGs): the eye and wordmark on a dark rounded
 * square with a cyan rim, laid out as in the artwork's icon. Browser-only: it uses filters.
 */
export function logoTile(): string {
	// The artwork's tile is 437.5 px wide; it maps onto x 8..504 here.
	const f = 496 / 437.5;
	const [wmDefs, wmPaint] = wordmarkPaint("tw", true);
	const wmScale = (354 * f) / WORDMARK_WIDTH;
	return (
		`<defs>${wmDefs}` +
		`<radialGradient id="tbg" cx="0.22" cy="0.12" r="1"><stop offset="0" stop-color="#151c1f"/><stop offset="0.35" stop-color="#080c0d"/><stop offset="0.7" stop-color="#020405"/><stop offset="1" stop-color="#050809"/></radialGradient>` +
		`<linearGradient id="trim" x1="0.65" y1="0" x2="0.35" y2="1"><stop offset="0" stop-color="#b8fbff"/><stop offset="0.12" stop-color="#3fd2e4"/><stop offset="0.45" stop-color="#2a8f9c"/><stop offset="0.8" stop-color="#205f69"/><stop offset="1" stop-color="#1c6470"/></linearGradient>` +
		`<filter id="tglow" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="5" result="b"/><feComponentTransfer in="b" result="c"><feFuncA type="linear" slope="0.7"/></feComponentTransfer><feMerge><feMergeNode in="c"/><feMergeNode in="SourceGraphic"/></feMerge></filter>` +
		`${grain("tgr", 1.2, 11)}` +
		`</defs>` +
		`<rect x="8" y="8" width="496" height="496" rx="80" fill="url(#tbg)" filter="url(#tgr)"/>` +
		`<rect x="9.5" y="9.5" width="493" height="493" rx="78.5" fill="none" stroke="url(#trim)" stroke-width="3" filter="url(#tglow)"/>` +
		// The tile's eye is drawn a little taller than the lockup's.
		`<g transform="translate(0 ${232 - 232 * 1.12}) scale(1 1.12)">` +
		eye(256, 232, (350 * f) / 0.9826, { id: "t", rich: true }) +
		`</g>` +
		`<path transform="translate(${(8 + (1116 - 1069.5) * f).toFixed(1)} ${(8 + (589 - 267.5) * f).toFixed(1)}) scale(${wmScale.toFixed(4)})" d="${WORDMARK}" ${wmPaint}/>`
	);
}
