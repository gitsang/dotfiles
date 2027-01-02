import * as React from "react";
import { Fragment, createContext, createElement, forwardRef, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { jsx, jsxs } from "react/jsx-runtime";
import * as ReactDOM from "react-dom";
// pi-web/web/node_modules/cn/dist/tables.js
const P = 48;
const U = (s, o = 0) => {
	const out = new Int32Array(s.length);
	for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) - P - o;
	return out;
};
const PS = (counts) => {
	const out = new Int32Array(counts.length + 1);
	for (let i = 0; i < counts.length; i++) out[i + 1] = out[i] + counts[i];
	return out;
};
const DZ = (s) => {
	const out = new Int32Array(s.length);
	let a = 0;
	for (let i = 0; i < s.length; i++) {
		const z = s.charCodeAt(i) - P;
		a += z >>> 1 ^ -(z & 1);
		out[i] = a;
	}
	return out;
};
const GROUP_COUNT = 384;
const customValidatorNames = [];
const edgeStart = PS(U("E0500002005282000000002000150000020021820000011200000003022202000300004200120000200420001200021200301200010400162000010000220021010:2192001200220012000220012000200200200400010200040000000000400200108200110100000022010313000162002000020020012020080213000228200000000082000000000120002000120020020040101020300130001001010"));
const labelStart = PS(U(":11111111211111119311546544411119731869:671397415686432441111111111161114151214313433415:78311132233313187211117221449443411141111151152226611131111112212518142224214215421421542142424242516171151615616347111111111197911327451111111111111111111113134714133513411111311111111111111111111112444411111342312715245411117:3"));
const labelText = "@containerabcdefghinlmoprstunderlineviawzccentlignnimatespectuto-colsrowsaglorightnessckdrop-sisbcontrastfiltergrayscalehue-rotateinvertopacityslurrightnessaturateepia-coniclinearpositionradialsizeockurrderttom-belrstxyespacing-xyaretoursorlnt-umnsendspantartainentrasteividerop-shadowurationcorationlay-xyasendillexontromlter-featuresstretchapr-xyayscaleidow-colsrowsue-rotatedentlinesetvert-beringsxyeshadoweiadingftnest-clamp-imageabein-lrstxyskx--b-coniclpositionrsizet-x-y-fromto-fromto-inearfromto-fromto-adialfromto-fromtofromtofromtofromtoblockhinlinew-screenesblockhinlinewbjectpacityrutlinederigin-offsetbelrstxyesrspective-originaceholderioghtng-offsettateundedw-xyz-belrstlreseslr-endspantartaturatecepiahizekewpace-taleroll-xyz-barmpbelrstxyesbelrstxyes-thumbrackadowrink-xyxyartrokeabextora-shadowpckingnsformitionlate-xyz-offsetill-changeoom";
const edgeTarget = (() => {
	const N = edgeStart.length - 1;
	const sizes = new Int32Array(N);
	for (let i = N - 1; i >= 0; i--) {
		let s = 1;
		let c = i + 1;
		for (let k = edgeStart[i]; k < edgeStart[i + 1]; k++) {
			s += sizes[c];
			c += sizes[c];
		}
		sizes[i] = s;
	}
	const out = new Int32Array(edgeStart[N]);
	let e = 0;
	for (let i = 0; i < N; i++) {
		let c = i + 1;
		for (let k = edgeStart[i]; k < edgeStart[i + 1]; k++) {
			out[e++] = c;
			c += sizes[c];
		}
	}
	return out;
})();
const nodeGroup = U("02000000000000900<=0?000B000F00F00ŏI0J0LNPRTVX0000]_a00000000000000000000000rst0000000zŏ00000000000ŏ0000000ŏ00000000000000000000000000000000000000000000000000000000000000Ë000000000000000000000Þ000000000000000000ð0000000ø0ùúûüýþÿĀāĂăĄąĆ000000000000000000000000000000000000000000ħ0ĨĪ00000000000000000000ļĽ00000Ŭ000000", 1);
const vlistPat = PS(U("123333359346463635126536711576"));
const vlistOps = U("93203242332583253248325D>E?F@03263243255B:032523853:0325B:8GA032542H<C=12727B:0328432553;D>E?3257D>032585:0325B:;0328B:032");
const vlistRef = U("012113445661666666789111:5;;;;;;;;444;;;:62999<1161=62>>?61:21@ABCD4446996:64E:::;:?::64:F114GHHIHHHHIHH1HH1HH1HHHHHH::EEJ4444::EE4444441691;644444114244444:;K6666555555555555555999666664444444444444444444444226?6:66644L9M?D:111::::6DE199");
const vlistGroup = DZ("020200202020020020020020020020200200200200200200200002020202001003040106000200200200200200200200200200200200200200200200200200200200200200200200200200200200020020020020020020002020200202002002002002002002002002002020002002020020200220200200200200200200200200200200020020020000200020002000200200200020020020002000200200200020020202002020202000200200020022000200200020020002002000200220002002000200W0Z00020020002002020002002000200g0j0002002000200200020020002002000200200020020002000200002000002002002002002000200020000200002002002002002002002020020020200200200200200200200200202020020020020020020020020002002002020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020002002002002002002000200200200200200200200200200020202020002000200020002002002002000020200200");
const nodeVlist = (() => {
	const out = (/* @__PURE__ */ new Int32Array(319)).fill(-1);
	const A = DZ("02422242:222222242224222242442222222422222244442242226224222426222422442462222422622222222626222462242622422622422424242422222222422222222242422222222222222222622442224222222222222224424442262222222222222222222226224222424242422224422422422222");
	const V = DZ("02222222222222222222202222222222222222222222221422222222222222222222222222222222222Y\\222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222221422222222222222222222222222222222222222Ŀł222222222222222222");
	for (let i = 0; i < A.length; i++) out[A[i]] = V[i];
	return out;
})();
const SETS = "container |break-after- all auto avoid avoid-page column left page right|break-before- all auto avoid avoid-page column left page right|break-inside-a uto void void-column void-page|box-decoration- clone slice|box- border content| contents flow-root hidden table table-caption table-cell table-column table-column-group table-footer-group table-header-group table-row table-row-group| not-sr-only sr-only|float- end left none right start|clear- both end left none right start|isolat e ion-auto|overflow- auto clip hidden scroll visible|overflow-x- auto clip hidden scroll visible|overflow-y- auto clip hidden scroll visible|overscroll- auto contain none|overscroll-x- auto contain none|overscroll-y- auto contain none| absolute fixed relative static sticky| collapse invisible visible|justify- around baseline between center center-safe end end-safe evenly normal start stretch|justify-items- center center-safe end end-safe normal start stretch|justify-self- auto center center-safe end end-safe start stretch|items- baseline baseline-last center center-safe end end-safe start stretch|self- auto baseline baseline-last center center-safe end end-safe start stretch|place-content- around baseline between center center-safe end end-safe evenly start stretch|place-items- baseline center center-safe end end-safe start stretch|place-self- auto center center-safe end end-safe start stretch| antialiased subpixel-antialiased| italic not-italic|normal-nums |ordinal |slashed-zero | lining-nums oldstyle-nums| proportional-nums tabular-nums| diagonal-fractions stacked-fractions| no-underline overline| capitalize lowercase normal-case uppercase|truncate |whitespace- break-spaces normal nowrap pre pre-line pre-wrap|break- all keep normal words|wrap- anywhere break-word normal|hyphens- auto manual none|mix-blend- color color-burn color-dodge darken difference exclusion hard-light hue lighten luminosity multiply normal overlay plus-darker plus-lighter saturation screen soft-light|table- auto fixed|caption- bottom top|backface- hidden visible|appearance- auto none|scheme- dark light light-dark normal only-dark only-light|field-sizing- content fixed|pointer-events- auto none|resize  -none -x -y|snap- align-none center end start|snap- always normal|snap- both none x y|snap- mandatory proximity|touch- auto manipulation none|touch-pan- left right x|touch-pan- down up y|touch-pinch-zoom |select- all auto none text|forced-color-adjust- auto none| normal size| baseline bottom middle sub super text-bottom text-top top| bounce none ping pulse spin| auto square video| auto fr max min px|none | auto full px| fixed local scroll|clip- border content padding text|origin- border content padding| bottom bottom-left bottom-right center left left-bottom left-top right right-bottom right-top top top-left top-right| no-repeat repeat repeat-round repeat-space repeat-x repeat-y| auto contain cover|blend- color color-burn color-dodge darken difference exclusion hard-light hue lighten luminosity multiply normal overlay saturation screen soft-light|to- b bl br l r t tl tr| auto dvh fit full lh lvh max min px screen svh| dashed dotted double hidden none solid| collapse separate|px |auto |full | content none strict| inline-size size|layout |paint |style | around baseline between center center-safe end end-safe evenly normal start stretch| alias all-scroll auto cell col-resize context-menu copy crosshair default e-resize ew-resize grab grabbing help move n-resize ne-resize nesw-resize no-drop none not-allowed ns-resize nw-resize nwse-resize pointer progress row-resize s-resize se-resize sw-resize text vertical-text w-resize wait zoom-in zoom-out| dashed dotted double solid wavy| auto from-font|reverse |initial | in in-out initial linear out| col col-reverse row row-reverse| nowrap wrap wrap-reverse| auto initial none| black bold extrabold extralight light medium normal semibold thin| condensed expanded extra-condensed extra-expanded normal semi-condensed semi-expanded ultra-condensed ultra-expanded|flow- col col-dense dense row row-dense| none subgrid| auto dvh dvw fit full lh lvh lvw max min px screen svh svw| block flex grid table| auto dvw fit full lvw max min px screen svw| loose none normal px relaxed snug tight|through |item | inside outside| decimal disc none| auto px| clip-border clip-content clip-fill clip-padding clip-stroke clip-view no-clip| add exclude intersect subtract| alpha luminance match|origin- border content fill padding stroke view|type- alpha luminance| circle ellipse| closest-corner closest-side farthest-corner farthest-side|at- bottom bottom-left bottom-right center left left-bottom left-top right right-bottom right-top top top-left top-right| dvh fit full lh lvh max min none px screen svh| auto dvh dvw fit full lh lvh lvw max min none px screen svh svw| dvw fit full lvw max min none px screen svw| auto dvh dvw fit full lvh lvw max min none prose px svh svw| auto dvh dvw fit full lvh lvw max min none px screen svh svw| contain cover fill none scale-down| first last none| distant dramatic midrange near none normal|inset | full none|3d | auto smooth|gutter- auto both stable| auto none thin| inner none| auto dvh dvw fit full lvh lvw max min px svh svw|base | center end justify left right start| clip ellipsis| balance nowrap pretty wrap| normal tight tighter wide wider widest| cpu gpu none| 3d flat| all colors none opacity shadow transform| discrete normal| full px| auto dvh dvw fit full lvh lvw max min px screen svh svw| auto contents scroll transform".split("|").map((s) => {
	const tails = s.split(" ");
	const prefix = tails.shift();
	for (let i = 0; i < tails.length; i++) tails[i] = prefix + tails[i];
	return tails;
});
const AA = DZ("0000000000000000000000000000000000000000000000000000000000000262242:6@200000006:240B428:4422400002046044222426220026642642462026224222824220022400000000\\00N222422242222222224062242222222422226264222422222222222222442804222422222222222222222222220<4<0204260002444020204224422");
const AG = DZ("ɠ222222222222222222222222222222222222222222222222222222222222˕4222226>6ʰ22ʷʺʷʺʷ42ʴ2ʓ22>621422ɶ222ɹɼɷɺɷɺ22ɱ42222ɨ2ɧ26622ɘɓ244ƸƵ222]d24242ǖǓƚÄȫ2263ȨȥȨ2222222ǣ222222222222222222ǂƽ2ƾƵ2222222422222ƜƑ22222222222222222222144Ŧţ22Ţş222222222222222222222ĸ2ı68ĦģĦɡŰ4Ġ«®ĝ822ĔđĔ2ē2222622");
const AS = DZ("02222222222222222222222222222222222222222222222222222222222222222202021422222222CF2200GJ021042222WZ222IL0ad2c10h2222U00X202[^2w0000120zy|}22:22z22222222222G000qOVI00000{2<40000@00000G¦§000ª00000000000000021K¬«00®000000000000000000000222HGH_1¸222½2¾2222ÇÊ000­°2±");
const litAnchor = /* @__PURE__ */ new Int32Array(987);
const litGroup = /* @__PURE__ */ new Int32Array(987);
const litPool = /* @__PURE__ */ new Int32Array(987);
let poolText = "";
const poolOffsets = /* @__PURE__ */ new Int32Array(1022);
{
	const tailRef = /* @__PURE__ */ new Map();
	let nextRef = 0;
	let e = 0;
	for (let i = 0; i < AA.length; i++) for (const tail of SETS[AS[i]]) {
		let r = tailRef.get(tail);
		if (r === void 0) {
			r = nextRef++;
			tailRef.set(tail, r);
			poolOffsets[r * 2] = poolText.length;
			poolOffsets[r * 2 + 1] = tail.length;
			poolText += tail;
		}
		litAnchor[e] = AA[i];
		litGroup[e] = AG[i];
		litPool[e] = r;
		e++;
	}
}
const adjGid = DZ("0b2N:222@R>F@286¦2@H2D266226FB22B2>BD\\6N22222Z222D222p");
const adjStart = PS(U("1::24444432:442:44:44>222222:44:4421322511111311111114"));
const adjTgt = DZ("24A;33N=C@H4A;33N=C@<27;83:;8393NQ:3NQʰ222ˉºŴŽ2R2=18cƴÅŇ=cĞÛC1ƈǝȈ:ħ25=11D3A@4=<1;1DEr25;11B3?<6;:371BCn9@7=<8192>2E121@9@EHE@9>2T25511<398454131<=V25511<398454131<=ƧNž2Đå242L222290000f22500ɛ000ǘ222");
const patGid = U("ĳ");
const patTgt = U("");
const postfixLookupGroups = U("1");
var tables_generated_default = {
	GROUP_COUNT,
	customValidatorNames,
	edgeStart,
	labelStart,
	labelText,
	edgeTarget,
	nodeGroup,
	nodeVlist,
	vlistPat,
	vlistOps,
	vlistRef,
	vlistGroup,
	litAnchor,
	litGroup,
	litPool,
	poolOffsets,
	poolText,
	adjGid,
	adjStart,
	adjTgt,
	patGid,
	patTgt,
	postfixLookupGroups,
	orderSensitiveModifiers: "* ** after backdrop before details-content file first-letter first-line marker placeholder selection"
};
// pi-web/web/node_modules/cn/dist/engine.js
const IS_JSC = "line" in /* @__PURE__ */ new Error();
const EXTERNAL = -1;
const DEAD = -1;
const fnv = (str, s, e) => {
	let h = 0x811c9dc5;
	for (let p = s; p < e; p++) h = Math.imul(h ^ str.charCodeAt(p), 16777619);
	return h;
};
const spanHash = (str, s, e) => {
	const len = e - s;
	let h = Math.imul(len, 0x9e3779b1) ^ str.charCodeAt(s);
	if (len > 3) {
		const q = len >> 2;
		const m = len >> 1;
		h = Math.imul(h ^ str.charCodeAt(s + 1) << 8 ^ str.charCodeAt(s + 2) << 16 ^ str.charCodeAt(s + q), 0x85ebca6b);
		h = Math.imul(h ^ str.charCodeAt(s + m) << 8 ^ str.charCodeAt(s + m + q) << 16 ^ str.charCodeAt(e - 3), 0xc2b2ae35);
		h ^= str.charCodeAt(e - 2) << 8 ^ str.charCodeAt(e - 1) << 16;
		for (let p = s + 3, q = e - 4; p < s + 8 && p < q; p++, q--) h = Math.imul(h ^ str.charCodeAt(p) ^ str.charCodeAt(q) << 8, 16777619);
	}
	return h ^ h >>> 15 | 0;
};
const createEngine = (T, validatorImpls, options = {}) => {
	const { GROUP_COUNT, edgeStart, labelStart, labelText, edgeTarget, nodeGroup, nodeVlist, vlistPat, vlistOps, vlistRef, vlistGroup, litAnchor, litGroup, litPool, poolOffsets, poolText, adjGid, adjStart, adjTgt, patGid, patTgt, postfixLookupGroups, customValidatorNames, orderSensitiveModifiers } = T;
	const adjRow = new Int32Array(GROUP_COUNT).fill(-1);
	for (let i = 0; i < adjGid.length; i++) adjRow[adjGid[i]] = i;
	let maxAdj = 0;
	for (let r = 0; r + 1 < adjStart.length; r++) {
		const n = adjStart[r + 1] - adjStart[r];
		if (n > maxAdj) maxAdj = n;
	}
	let CLAIM_PER_TOKEN = 32;
	while (CLAIM_PER_TOKEN < 2 * (1 + maxAdj + patGid.length)) CLAIM_PER_TOKEN <<= 1;
	const vgStart = new Int32Array(vlistRef.length + 1);
	for (let l = 0; l < vlistRef.length; l++) vgStart[l + 1] = vgStart[l] + vlistPat[vlistRef[l] + 1] - vlistPat[vlistRef[l]];
	const postfixLookupSet = new Uint8Array(GROUP_COUNT);
	for (let i = 0; i < postfixLookupGroups.length; i++) postfixLookupSet[postfixLookupGroups[i]] = 1;
	const nodeCount = edgeStart.length - 1;
	const nodeHasLit = new Uint8Array(nodeCount);
	let litMaxLen = 0;
	let litNoArb = true;
	for (let i = 0; i < litAnchor.length; i++) {
		nodeHasLit[litAnchor[i]] = 1;
		const len = poolOffsets[litPool[i] * 2 + 1];
		if (len > litMaxLen) litMaxLen = len;
		const c0 = poolText.charCodeAt(poolOffsets[litPool[i] * 2]);
		if (c0 === 91 || c0 === 40) litNoArb = false;
	}
	let LIT_SIZE = 1;
	while (LIT_SIZE < litAnchor.length * 2) LIT_SIZE <<= 1;
	const litTable = new Int32Array(LIT_SIZE).fill(-1);
	for (let i = 0; i < litAnchor.length; i++) {
		const off = poolOffsets[litPool[i] * 2];
		let idx = (fnv(poolText, off, off + poolOffsets[litPool[i] * 2 + 1]) ^ Math.imul(litAnchor[i], 0x9e3779b1) | 0) & LIT_SIZE - 1;
		while (litTable[idx] !== -1) idx = idx + 1 & LIT_SIZE - 1;
		litTable[idx] = i;
	}
	const litProbe = (anchor, input, s, e) => {
		let idx = (fnv(input, s, e) ^ Math.imul(anchor, 0x9e3779b1) | 0) & LIT_SIZE - 1;
		const len = e - s;
		for (;;) {
			const entry = litTable[idx];
			if (entry === -1) return -1;
			if (litAnchor[entry] === anchor && poolOffsets[litPool[entry] * 2 + 1] === len) {
				const off = poolOffsets[litPool[entry] * 2];
				let ok = true;
				for (let k = 0; k < len; k++) if (poolText.charCodeAt(off + k) !== input.charCodeAt(s + k)) {
					ok = false;
					break;
				}
				if (ok) return litGroup[entry];
			}
			idx = idx + 1 & LIT_SIZE - 1;
		}
	};
	const cacheSize = options.cacheSize ?? 8192;
	const RAW_PREFIX = options.prefix ?? T.prefix ?? "";
	const FULL_PREFIX = RAW_PREFIX === "" ? "" : RAW_PREFIX + ":";
	const FPL = FULL_PREFIX.length;
	const vCustom = (customValidatorNames ?? []).map((name) => {
		const fn = validatorImpls && validatorImpls[name];
		if (!fn) throw new Error("cn: missing validator " + name);
		return fn;
	});
	const lengthUnitRegex = /\d+(%|px|r?em|[sdl]?v([hwib]|min|max)|pt|pc|in|cm|mm|cap|ch|ex|r?lh|cq(w|h|i|b|min|max))|\b(calc|min|max|clamp)\(.+\)|^0$/;
	const colorFunctionRegex = /^(rgba?|hsla?|hwb|(ok)?(lab|lch)|color-mix)\(.+\)$/;
	const shadowRegex = /^(inset_)?-?((\d+)?\.?(\d+)[a-z]+|0)_-?((\d+)?\.?(\d+)[a-z]+|0)/;
	const imageRegex = /^(url|image|image-set|cross-fade|element|(repeating-)?(linear|radial|conic)-gradient)\(.+\)$/;
	let aKind = 0;
	let aLabelS = -1;
	let aLabelE = -1;
	let aValS = -1;
	let aValE = -1;
	const isWordCode = (c) => c >= 97 && c <= 122 || c >= 65 && c <= 90 || c >= 48 && c <= 57 || c === 95;
	const isUniWS = (c) => /\s/.test(String.fromCharCode(c));
	const analyzeArb = (input, s, e) => {
		aKind = 0;
		aLabelS = -1;
		if (e - s < 3) return;
		const c0 = input.charCodeAt(s);
		const cl = input.charCodeAt(e - 1);
		if (c0 === 91 && cl === 93) aKind = 1;
		else if (c0 === 40 && cl === 41) aKind = 2;
		else return;
		aValS = s + 1;
		aValE = e - 1;
		let p = s + 1;
		if (isWordCode(input.charCodeAt(p))) {
			p++;
			while (p < e - 1) {
				const c = input.charCodeAt(p);
				if (!isWordCode(c) && c !== 45) break;
				p++;
			}
			if (p < e - 2 && input.charCodeAt(p) === 58) {
				aLabelS = s + 1;
				aLabelE = p;
				aValS = p + 1;
			}
		}
	};
	const spanEq = (input, s, e, str) => {
		if (e - s !== str.length) return false;
		for (let i = 0; i < str.length; i++) if (input.charCodeAt(s + i) !== str.charCodeAt(i)) return false;
		return true;
	};
	const fractionRegex = /^\d+(?:\.\d+)?\/\d+(?:\.\d+)?$/;
	const tshirtRegex = /^(\d+(\.\d+)?)?(xs|sm|md|lg|xl)$/;
	const isNumStr = (v) => !!v && !Number.isNaN(Number(v));
	const spanIsNamedContainerQuery = (input, s, e) => {
		if (e - s < 11 || !spanEq(input, s, s + 10, "@container")) return false;
		if (input.charCodeAt(s + 10) === 47) return e - s >= 12;
		const c11 = input.charCodeAt(s + 11);
		return c11 === 115 && e - s >= 17 && spanEq(input, s + 10, s + 16, "-size/") || c11 === 110 && e - s >= 19 && spanEq(input, s + 10, s + 18, "-normal/");
	};
	const VKIND = [
		1,
		1,
		1,
		1,
		1,
		1,
		1,
		1,
		2,
		2,
		2,
		2,
		2,
		2,
		2
	];
	const VLABELS = "length|number|number weight|family-name|position percentage|length size bg-size|image url|shadow|length|family-name|position percentage|length size bg-size|image url|shadow|number weight".split("|").map((s) => s.split(" "));
	const VFALL = [
		2,
		3,
		1,
		0,
		0,
		0,
		4,
		5,
		0,
		0,
		0,
		0,
		0,
		1,
		1
	];
	const runValidator = (op, input, s, e) => {
		if (op >= 10) {
			if (op >= 25) return vCustom[op - 25](input.slice(s, e));
			const i = op - 10;
			if (aKind !== VKIND[i]) return false;
			if (aLabelS >= 0) {
				for (const L of VLABELS[i]) if (spanEq(input, aLabelS, aLabelE, L)) return true;
				return false;
			}
			switch (VFALL[i]) {
				case 0: return false;
				case 1: return true;
				case 2: {
					const v = input.slice(aValS, aValE);
					return lengthUnitRegex.test(v) && !colorFunctionRegex.test(v);
				}
				case 3: return isNumStr(input.slice(aValS, aValE));
				case 4: return imageRegex.test(input.slice(aValS, aValE));
				default: return shadowRegex.test(input.slice(aValS, aValE));
			}
		}
		switch (op) {
			case 0: return true;
			case 1: return aKind === 0;
			case 2: return aKind === 1;
			case 3: return aKind === 2;
			case 4: return fractionRegex.test(input.slice(s, e));
			case 5: return isNumStr(input.slice(s, e));
			case 6: {
				const v = input.slice(s, e);
				return !!v && Number.isInteger(Number(v));
			}
			case 7: return e > s && input.charCodeAt(e - 1) === 37 && isNumStr(input.slice(s, e - 1));
			case 8: return tshirtRegex.test(input.slice(s, e));
			default: return spanIsNamedContainerQuery(input, s, e);
		}
	};
	const orderSensitive = new Set(typeof orderSensitiveModifiers === "string" ? orderSensitiveModifiers.split(" ") : orderSensitiveModifiers);
	const internSpan = (map, input, s, e, imp, make) => {
		const h = fnv(input, s, e) ^ (imp ? 0x9e3779b9 : 0) | 0;
		let bucket = map.get(h);
		if (bucket !== void 0) outer: for (let b = 0; b < bucket.length; b++) {
			const en = bucket[b];
			if (en.imp !== imp || en.k.length !== e - s) continue;
			for (let i = 0; i < en.k.length; i++) if (en.k.charCodeAt(i) !== input.charCodeAt(s + i)) continue outer;
			return en.id;
		}
		else map.set(h, bucket = []);
		const k = input.slice(s, e);
		const id = make(k);
		bucket.push({
			k,
			imp,
			id
		});
		return id;
	};
	let ctxByHash = /* @__PURE__ */ new Map();
	let ctxByCanon = /* @__PURE__ */ new Map();
	let nextCtxId = 2;
	const MAX_CTX = 4096;
	const canonicalizeContext = (raw, important) => {
		const mods = [];
		let dB = 0, dP = 0, start = 0;
		for (let i = 0; i < raw.length; i++) {
			const c = raw.charCodeAt(i);
			if (dB === 0 && dP === 0 && c === 58) {
				mods.push(raw.slice(start, i));
				start = i + 1;
			} else if (c === 91) dB++;
			else if (c === 93) dB--;
			else if (c === 40) dP++;
			else if (c === 41) dP--;
		}
		mods.push(raw.slice(start));
		let canonical = mods[0];
		if (mods.length > 1) {
			const result = [];
			let segment = [];
			for (const mod of mods) if (mod.charCodeAt(0) === 91 || orderSensitive.has(mod)) {
				if (segment.length) {
					result.push(...segment.sort());
					segment = [];
				}
				result.push(mod);
			} else segment.push(mod);
			if (segment.length) result.push(...segment.sort());
			canonical = result.join(":");
		}
		const key = important ? canonical + " !" : canonical;
		let id = ctxByCanon.get(key);
		if (id === void 0) ctxByCanon.set(key, id = nextCtxId++);
		return id;
	};
	let dynByHash = /* @__PURE__ */ new Map();
	let nextDynId = GROUP_COUNT;
	const MAX_DYN = GROUP_COUNT + 4096;
	const newDynId = () => nextDynId++;
	const ID_LIMIT = 2097152;
	const TOKEN_TABLE = 8192;
	const memoHash = new Int32Array(TOKEN_TABLE);
	const memoStr = new Array(TOKEN_TABLE).fill(null);
	const memoGid = new Int32Array(TOKEN_TABLE);
	const memoCtx = new Int32Array(TOKEN_TABLE);
	const memoFlags = new Uint8Array(TOKEN_TABLE);
	let memoTick = 0;
	const memoPut = (way0, input, ts, te, h, gid, ctxId, flags) => {
		let slot = way0;
		if (memoStr[way0] !== null) {
			if (memoStr[way0 | 1] === null) slot = way0 | 1;
			else if ((memoTick++ & 3) === 0) slot = way0 | memoTick >> 2 & 1;
			else return;
		}
		memoStr[slot] = input.slice(ts, te);
		memoHash[slot] = h;
		memoGid[slot] = gid;
		memoCtx[slot] = ctxId;
		memoFlags[slot] = flags;
	};
	const memoReset = () => memoStr.fill(null);
	let cap = 256;
	let tokI32 = [
		new Int32Array(cap),
		new Int32Array(cap),
		new Int32Array(cap),
		new Int32Array(cap)
	];
	let [tokStart, tokEnd, tokGid, tokCtx] = tokI32;
	let tokFlags = new Uint8Array(cap);
	let keep = new Uint8Array(cap);
	const growTokens = () => {
		cap *= 2;
		tokI32 = tokI32.map((a) => {
			const n = new Int32Array(cap);
			n.set(a);
			return n;
		});
		[tokStart, tokEnd, tokGid, tokCtx] = tokI32;
		const nf = new Uint8Array(cap);
		nf.set(tokFlags);
		tokFlags = nf;
		keep = new Uint8Array(cap);
	};
	let ckptCap = 64;
	let ckptNode = new Int32Array(ckptCap);
	let ckptTail = new Int32Array(ckptCap);
	const claim0 = new Int32Array(GROUP_COUNT);
	let CLAIM_TABLE = 2048;
	let claimShift = 21;
	let claimKeys = new Float64Array(CLAIM_TABLE);
	let claimEpochs = new Int32Array(CLAIM_TABLE);
	let epoch = 0;
	const claimTest = (ctx, gid) => {
		if (ctx === 0 && gid < GROUP_COUNT) {
			if (claim0[gid] === epoch) return 1;
			claim0[gid] = epoch;
			return 0;
		}
		const key = ctx * 2097152 + gid + 1;
		let idx = Math.imul(key, 0x9e3779b1) >>> claimShift;
		for (;;) {
			if (claimEpochs[idx] !== epoch) break;
			if (claimKeys[idx] === key) return 1;
			idx = idx + 1 & CLAIM_TABLE - 1;
		}
		claimKeys[idx] = key;
		claimEpochs[idx] = epoch;
		return 0;
	};
	const resolveAt = (input, bs, endPos, nodeAt, ckptAt) => {
		if (endPos - bs >= 2 && input.charCodeAt(bs) === 91 && input.charCodeAt(endPos - 1) === 93) {
			let colon = -1;
			for (let p = bs + 1; p < endPos - 1; p++) if (input.charCodeAt(p) === 58) {
				colon = p;
				break;
			}
			if (colon === -1 || colon === bs + 1) return EXTERNAL;
			return internSpan(dynByHash, input, bs + 1, colon, 0, newDynId);
		}
		if (nodeAt >= 0 && nodeGroup[nodeAt] >= 0) return nodeGroup[nodeAt];
		for (let k = ckptAt - 1; k >= 0; k--) {
			const tailStart = ckptTail[k];
			if (tailStart > endPos) continue;
			const nodeId = ckptNode[k];
			const tlen = endPos - tailStart;
			if (nodeHasLit[nodeId] === 1 && tlen > 0 && tlen <= litMaxLen) {
				const c0 = input.charCodeAt(tailStart);
				if (litNoArb === false || c0 !== 91 && c0 !== 40) {
					const g = litProbe(nodeId, input, tailStart, endPos);
					if (g >= 0) return g;
				}
			}
			const vl = nodeVlist[nodeId];
			if (vl < 0) continue;
			const pat = vlistRef[vl];
			const vs = vlistPat[pat];
			const ve = vlistPat[pat + 1];
			if (vs === ve) continue;
			analyzeArb(input, tailStart, endPos);
			const g0 = vgStart[vl] - vs;
			for (let v = vs; v < ve; v++) if (runValidator(vlistOps[v], input, tailStart, endPos)) return vlistGroup[g0 + v];
		}
		return EXTERNAL;
	};
	const mergeClassList = (input) => {
		const n = input.length;
		let tokenCount = 0;
		let totalTokenChars = 0;
		let sawNonSpaceWS = false;
		if (nextCtxId > MAX_CTX || ctxByHash.size > MAX_CTX) {
			ctxByHash = /* @__PURE__ */ new Map();
			ctxByCanon = /* @__PURE__ */ new Map();
			nextCtxId = 2;
			memoReset();
		}
		if (nextDynId > MAX_DYN) {
			dynByHash = /* @__PURE__ */ new Map();
			nextDynId = GROUP_COUNT;
			memoReset();
		}
		let i = 0;
		while (i < n) {
			let c = input.charCodeAt(i);
			if (c === 32 || c >= 9 && c <= 13 || c >= 160 && isUniWS(c)) {
				if (c !== 32) sawNonSpaceWS = true;
				i++;
				continue;
			}
			const ts = i;
			let th = 0;
			while (i < n) {
				c = input.charCodeAt(i);
				if (c <= 32) {
					if (c === 32) break;
					if (c >= 9 && c <= 13) {
						sawNonSpaceWS = true;
						break;
					}
				} else if (c >= 160 && isUniWS(c)) {
					sawNonSpaceWS = true;
					break;
				}
				th = Math.imul(th ^ c, 16777619);
				i++;
			}
			const te = i;
			const len = te - ts;
			if (tokenCount === cap) growTokens();
			const t = tokenCount++;
			tokStart[t] = ts;
			tokEnd[t] = te;
			totalTokenChars += len;
			th ^= Math.imul(len, 0x9e3779b1);
			const h = th ^ th >>> 15 | 0;
			const way0 = h & 8190;
			{
				let hitAt = -1;
				if (memoHash[way0] === h && memoStr[way0] !== null && memoStr[way0].length === len) hitAt = way0;
				else if (memoHash[way0 | 1] === h && memoStr[way0 | 1] !== null && memoStr[way0 | 1].length === len) hitAt = way0 | 1;
				if (hitAt >= 0) {
					const s = memoStr[hitAt];
					let ok = true;
					for (let k = 0; k < len; k++) if (s.charCodeAt(k) !== input.charCodeAt(ts + k)) {
						ok = false;
						break;
					}
					if (ok) {
						tokGid[t] = memoGid[hitAt];
						tokCtx[t] = memoCtx[hitAt];
						tokFlags[t] = memoFlags[hitAt];
						continue;
					}
				}
			}
			let pts = ts;
			if (FPL !== 0) {
				if (te - ts <= FPL || !input.startsWith(FULL_PREFIX, ts)) {
					tokGid[t] = EXTERNAL;
					memoPut(way0, input, ts, te, h, EXTERNAL, 0, 0);
					continue;
				}
				pts = ts + FPL;
			}
			let depthB = 0, depthP = 0;
			let lastColon = -1, lastSlash = -1;
			for (let p = pts; p < te; p++) {
				const pc = input.charCodeAt(p);
				if (depthB === 0 && depthP === 0) {
					if (pc === 58) {
						lastColon = p;
						continue;
					}
					if (pc === 47) {
						lastSlash = p;
						continue;
					}
				}
				if (pc === 91) depthB++;
				else if (pc === 93) depthB--;
				else if (pc === 40) depthP++;
				else if (pc === 41) depthP--;
			}
			const modStart = lastColon >= pts ? lastColon + 1 : pts;
			let bs = modStart;
			let be = te;
			let important = false;
			let prefixShift = 0;
			if (be > bs && input.charCodeAt(be - 1) === 33) {
				important = true;
				be--;
			} else if (be > bs && input.charCodeAt(bs) === 33) {
				important = true;
				bs++;
				prefixShift = 1;
			}
			let postfixEnd = -1;
			if (lastSlash > modStart) {
				postfixEnd = lastSlash + prefixShift;
				if (postfixEnd >= be) postfixEnd = -1;
			}
			let feedStart = bs;
			if (be - bs > 1 && input.charCodeAt(bs) === 45) feedStart = bs + 1;
			let node = 0;
			let lp = 0;
			let le = 0;
			let pending = -1;
			let ckptTop = 0;
			if (nodeVlist[0] >= 0 || nodeHasLit[0] === 1) {
				ckptNode[0] = 0;
				ckptTail[0] = feedStart;
				ckptTop = 1;
			}
			let slashNode = DEAD;
			let slashCkpt = 0;
			for (let p = feedStart; p < be; p++) {
				if (p === postfixEnd) {
					slashNode = lp < le ? DEAD : node;
					slashCkpt = ckptTop;
				}
				if (node !== DEAD) {
					const cc = input.charCodeAt(p);
					let arrived = -1;
					if (lp < le) {
						if (labelText.charCodeAt(lp) === cc) {
							lp++;
							if (lp === le) arrived = node = pending;
						} else node = DEAD;
					} else {
						const es = edgeStart[node];
						const ee = edgeStart[node + 1];
						let next = DEAD;
						for (let e = es; e < ee; e++) {
							const ls = labelStart[e];
							if (labelText.charCodeAt(ls) === cc) {
								if (labelStart[e + 1] - ls === 1) arrived = next = edgeTarget[e];
								else {
									lp = ls + 1;
									le = labelStart[e + 1];
									pending = edgeTarget[e];
									next = node;
								}
								break;
							}
						}
						node = next;
					}
					if (arrived >= 0 && (nodeVlist[arrived] >= 0 || nodeHasLit[arrived] === 1) && p + 1 < be && input.charCodeAt(p + 1) === 45) {
						if (ckptTop === ckptCap) {
							ckptCap *= 2;
							const nv = new Int32Array(ckptCap);
							nv.set(ckptNode);
							ckptNode = nv;
							const nt = new Int32Array(ckptCap);
							nt.set(ckptTail);
							ckptTail = nt;
						}
						ckptNode[ckptTop] = arrived;
						ckptTail[ckptTop] = p + 2;
						ckptTop++;
					}
				}
			}
			if (postfixEnd === be) {
				slashNode = lp < le ? DEAD : node;
				slashCkpt = ckptTop;
			}
			const endNode = lp < le ? DEAD : node;
			let gid;
			let hasPostfix = false;
			if (postfixEnd >= 0) {
				hasPostfix = true;
				gid = resolveAt(input, bs, postfixEnd, slashNode, slashCkpt);
				if (gid !== EXTERNAL && gid < GROUP_COUNT && postfixLookupSet[gid]) {
					const gidFull = resolveAt(input, bs, be, endNode, ckptTop);
					if (gidFull !== EXTERNAL && gidFull !== gid) {
						gid = gidFull;
						hasPostfix = false;
					}
				} else if (gid === EXTERNAL) {
					gid = resolveAt(input, bs, be, endNode, ckptTop);
					hasPostfix = false;
				}
			} else gid = resolveAt(input, bs, be, endNode, ckptTop);
			let ctxId = 0;
			let flags = 0;
			if (gid === EXTERNAL) tokGid[t] = EXTERNAL;
			else {
				flags = hasPostfix ? 1 : 0;
				ctxId = pts >= lastColon ? important ? 1 : 0 : internSpan(ctxByHash, input, pts, lastColon, important ? 1 : 0, (k) => canonicalizeContext(k, important));
				tokGid[t] = gid;
				tokFlags[t] = flags;
				tokCtx[t] = ctxId;
			}
			memoPut(way0, input, ts, te, h, gid, ctxId, flags);
		}
		if (tokenCount === 0) return "";
		if (tokenCount === 1) return tokStart[0] === 0 && tokEnd[0] === n ? input : input.slice(tokStart[0], tokEnd[0]);
		if (tokenCount * CLAIM_PER_TOKEN > CLAIM_TABLE) {
			while (tokenCount * CLAIM_PER_TOKEN > CLAIM_TABLE) {
				CLAIM_TABLE <<= 1;
				claimShift--;
			}
			claimKeys = new Float64Array(CLAIM_TABLE);
			claimEpochs = new Int32Array(CLAIM_TABLE);
		}
		if (nextCtxId >= ID_LIMIT || nextDynId >= ID_LIMIT) throw new Error("cn: too many distinct classes in one merge");
		epoch = epoch + 1 | 0;
		if (epoch === 0) {
			claim0.fill(0);
			claimEpochs.fill(0);
			epoch = 1;
		}
		let didDrop = false;
		for (let t = tokenCount - 1; t >= 0; t--) {
			const gid = tokGid[t];
			if (gid === EXTERNAL) {
				keep[t] = 1;
				continue;
			}
			const ctxId = tokCtx[t];
			if (claimTest(ctxId, gid) === 1) {
				keep[t] = 0;
				didDrop = true;
				continue;
			}
			keep[t] = 1;
			if (gid < GROUP_COUNT) {
				const r = adjRow[gid];
				if (r >= 0) for (let k = adjStart[r]; k < adjStart[r + 1]; k++) claimTest(ctxId, adjTgt[k]);
				if (tokFlags[t] & 1) {
					for (let k = 0; k < patGid.length; k++) if (patGid[k] === gid) claimTest(ctxId, patTgt[k]);
				}
			}
		}
		if (!didDrop && !sawNonSpaceWS && n === totalTokenChars + tokenCount - 1) return input;
		let out = "";
		let t = 0;
		while (t < tokenCount) {
			if (!keep[t]) {
				t++;
				continue;
			}
			const runStart = tokStart[t];
			let runEnd = tokEnd[t];
			let u = t + 1;
			while (u < tokenCount && keep[u] && tokStart[u] === runEnd + 1 && input.charCodeAt(runEnd) === 32) {
				runEnd = tokEnd[u];
				u++;
			}
			if (out.length > 0) out += " ";
			out += input.slice(runStart, runEnd);
			t = u;
		}
		return out;
	};
	const DOOR_SIZE = 16384;
	const door = new Int32Array(DOOR_SIZE * 2);
	let doorBase = 0;
	let doorEpoch = 1;
	let cache = Object.create(null);
	let prevCache = Object.create(null);
	let cacheMap = /* @__PURE__ */ new Map();
	let prevCacheMap = /* @__PURE__ */ new Map();
	let cacheCount = 0;
	let doorMarks = 0;
	const rotateDoor = () => {
		doorBase ^= DOOR_SIZE;
		doorEpoch = doorEpoch + 1 | 0;
		doorMarks = 0;
	};
	const mergeCached = (input) => {
		let merged = cache[input];
		if (merged !== void 0) return merged;
		const hash = spanHash(input, 0, input.length);
		const slot = (hash & 16383) + doorBase;
		const wasSeen = door[slot] === (hash ^ doorEpoch) || door[slot ^ DOOR_SIZE] === (hash ^ doorEpoch - 1);
		if (wasSeen) {
			merged = prevCache[input];
			if (merged !== void 0) {
				cache[input] = merged;
				return merged;
			}
		}
		merged = mergeClassList(input);
		if (wasSeen) {
			cache[input] = merged;
			if (++cacheCount > cacheSize) {
				cacheCount = 0;
				prevCache = cache;
				cache = Object.create(null);
				rotateDoor();
			}
		} else {
			door[slot] = hash ^ doorEpoch;
			if (++doorMarks > DOOR_SIZE) rotateDoor();
		}
		return merged;
	};
	const mergeCachedMap = (input) => {
		let merged = cacheMap.get(input);
		if (merged !== void 0) return merged;
		const hash = spanHash(input, 0, input.length);
		const slot = (hash & 16383) + doorBase;
		const wasSeen = door[slot] === (hash ^ doorEpoch) || door[slot ^ DOOR_SIZE] === (hash ^ doorEpoch - 1);
		if (wasSeen) {
			merged = prevCacheMap.get(input);
			if (merged !== void 0) {
				cacheMap.set(input, merged);
				return merged;
			}
		}
		merged = mergeClassList(input);
		if (wasSeen) {
			cacheMap.set(input, merged);
			if (++cacheCount > cacheSize) {
				cacheCount = 0;
				prevCacheMap = cacheMap;
				cacheMap = /* @__PURE__ */ new Map();
				rotateDoor();
			}
		} else {
			door[slot] = hash ^ doorEpoch;
			if (++doorMarks > DOOR_SIZE) rotateDoor();
		}
		return merged;
	};
	const seenBefore = (input) => {
		const hash = spanHash(input, 0, input.length);
		const slot = (hash & 16383) + doorBase;
		if (door[slot] === (hash ^ doorEpoch) || door[slot ^ DOOR_SIZE] === (hash ^ doorEpoch - 1)) return true;
		door[slot] = hash ^ doorEpoch;
		if (++doorMarks > DOOR_SIZE) rotateDoor();
		return false;
	};
	const mergeString = cacheSize === 0 ? mergeClassList : IS_JSC ? (input) => {
		const merged = cacheMap.get(input);
		return merged !== void 0 ? merged : mergeCachedMap(input);
	} : mergeCached;
	const merge = function() {
		return arguments.length === 1 && typeof arguments[0] === "string" ? mergeString(arguments[0]) : mergeString(twJoin.apply(null, arguments));
	};
	return {
		merge,
		mergeString,
		seenBefore: cacheSize === 0 ? () => false : seenBefore,
		mergeUncached: mergeClassList
	};
};
const resolveValue = (v, clsxMode) => {
	if (!v) return "";
	if (typeof v === "string") return v;
	let out = "";
	if (typeof v.length === "number" && (clsxMode ? Array.isArray(v) : true)) {
		const arr = v;
		for (let i = 0; i < arr.length; i++) {
			const item = arr[i];
			if (!item) continue;
			const r = typeof item === "string" ? item : resolveValue(item, clsxMode);
			if (r) {
				if (out) out += " ";
				out += r;
			}
		}
		return out;
	}
	if (clsxMode) {
		if (typeof v === "number") return "" + v;
		if (typeof v === "object") {
			for (const k in v) if (v[k]) {
				if (out) out += " ";
				out += k;
			}
		}
	}
	return out;
};
const joinArgs = (args, clsxMode) => {
	let s = "";
	for (let i = 0; i < args.length; i++) {
		const a = args[i];
		if (!a) continue;
		const r = typeof a === "string" ? a : resolveValue(a, clsxMode);
		if (r) {
			if (s) s += " ";
			s += r;
		}
	}
	return s;
};
/** join-only, `twJoin`-compatible (strings + nested arrays, falsy skipped) */
const twJoin = function() {
	return joinArgs(arguments, false);
};
const BUCKET_CAP = 256;
const BUCKET_MISS_CAP = 16;
const BUCKET_SKIP = 1024;
const CHURN_SIZE = 4096;
const wrapClsx = (mergeString, fresh) => {
	const seenBefore = fresh === void 0 ? () => true : fresh.seenBefore;
	const mergeUncached = fresh === void 0 ? mergeString : fresh.mergeUncached;
	let argCache = /* @__PURE__ */ new Map();
	let prevArgCache = /* @__PURE__ */ new Map();
	let argCount = 0;
	let lastHit = null;
	let churnKey = null;
	let churnOwn = [];
	let churnVal = [];
	let churnTick = 0;
	const churnLookup = (key, own, join) => {
		if (churnKey === null) {
			churnKey = new Array(CHURN_SIZE).fill("");
			churnOwn = new Array(CHURN_SIZE).fill("");
			churnVal = new Array(CHURN_SIZE).fill("");
		}
		const way0 = spanHash(key, 0, key.length) & 4094;
		if (churnKey[way0] === key && churnOwn[way0] === own) return churnVal[way0];
		if (churnKey[way0 | 1] === key && churnOwn[way0 | 1] === own) return churnVal[way0 | 1];
		const merged = mergeString(join ? own + " " + key : key);
		const slot = churnKey[way0] === "" ? way0 : way0 | (churnKey[way0 | 1] === "" ? 1 : churnTick++ & 1);
		churnKey[slot] = key;
		churnOwn[slot] = own;
		churnVal[slot] = merged;
		return merged;
	};
	const match3 = (e, v0, v1, v2) => {
		let k = 0;
		if (v0) {
			if (v0 !== e.a0) return false;
			k = 1;
		}
		if (v1) {
			if (v1 !== (k === 0 ? e.a0 : e.a1)) return false;
			k++;
		}
		if (v2) {
			if (v2 !== (k === 0 ? e.a0 : k === 1 ? e.a1 : e.a2)) return false;
			k++;
		}
		return k === e.t;
	};
	const matchN = (e, vals) => {
		const ea = e.a;
		let k = 0;
		for (let i = 0; i < vals.length; i++) {
			const v = vals[i];
			if (!v) continue;
			if (v !== ea[k]) return false;
			k++;
		}
		return k === e.t;
	};
	const resolveArgs = (vals, probed) => {
		const nArgs = vals.length;
		const pred = lastHit === null ? null : lastHit.n;
		if (!probed) {
			if (pred !== null && matchN(pred, vals)) {
				lastHit = pred;
				return pred.r;
			}
			if (lastHit !== null && lastHit !== pred && matchN(lastHit, vals)) return lastHit.r;
		}
		let first = "";
		let firstIdx = -1;
		let truthy = 0;
		let hasResolvedValue = false;
		for (let i = 0; i < nArgs; i++) {
			let v = vals[i];
			if (!v) continue;
			if (typeof v !== "string") {
				v = vals[i] = resolveValue(v, true);
				if (!v) continue;
				hasResolvedValue = true;
			}
			if (firstIdx < 0) {
				first = v;
				firstIdx = i;
			}
			truthy++;
		}
		if (truthy === 0) return "";
		if (truthy === 1) return mergeString(first);
		if (hasResolvedValue) {
			if (pred !== null && matchN(pred, vals)) {
				lastHit = pred;
				return pred.r;
			}
			if (lastHit !== null && lastHit !== pred && matchN(lastHit, vals)) return lastHit.r;
		}
		let bucket = argCache.get(first);
		if (bucket === void 0) {
			bucket = prevArgCache.get(first);
			if (bucket !== void 0) argCache.set(first, bucket);
		}
		let hit = null;
		if (bucket !== void 0) {
			if (bucket.skip > 0) {
				bucket.skip--;
				lastHit = null;
				let joined = first;
				for (let i = firstIdx + 1; i < nArgs; i++) {
					const v = vals[i];
					if (v) joined += " " + v;
				}
				return churnLookup(joined, "", false);
			}
			const entries = bucket.e;
			outer: for (let b = 0; b < entries.length; b++) {
				const e = entries[b];
				if (e.t !== truthy) continue;
				const ea = e.a;
				let k = 1;
				for (let i = firstIdx + 1; i < nArgs; i++) {
					const v = vals[i];
					if (v && v !== ea[k++]) continue outer;
				}
				hit = e;
				break;
			}
			if (hit !== null) bucket.miss = 0;
		}
		if (hit === null) {
			let joined = first;
			const a = [first];
			for (let i = firstIdx + 1; i < nArgs; i++) {
				const v = vals[i];
				if (!v) continue;
				joined += " " + v;
				a.push(v);
			}
			if (!seenBefore(joined)) return mergeUncached(joined);
			hit = {
				r: mergeString(joined),
				t: a.length,
				a0: a[0],
				a1: a[1],
				a2: a[2] ?? "",
				a,
				n: null
			};
			if (bucket === void 0) argCache.set(first, bucket = {
				e: [],
				miss: 0,
				skip: 0,
				at: 0
			});
			else if (++bucket.miss > BUCKET_MISS_CAP) {
				bucket.miss = BUCKET_MISS_CAP;
				bucket.skip = BUCKET_SKIP;
				bucket.e.length = 0;
				bucket.at = 0;
			}
			const entries = bucket.e;
			if (entries.length < BUCKET_CAP) entries.push(hit);
			else {
				entries[bucket.at] = hit;
				bucket.at = bucket.at + 1 & 255;
			}
			if (++argCount > 1e3) {
				argCount = 0;
				prevArgCache = argCache;
				argCache = /* @__PURE__ */ new Map();
			}
		}
		if (lastHit !== null && lastHit !== hit) lastHit.n = hit;
		lastHit = hit;
		return hit.r;
	};
	const mergeSingleValue = (value) => Array.isArray(value) ? resolveArgs(value.slice(), false) : mergeString(resolveValue(value, true));
	return function(v0, v1, v2) {
		const nArgs = arguments.length;
		if ((nArgs | 1) === 3) {
			const lh = lastHit;
			if (lh !== null) {
				const pred = lh.n;
				if (pred !== null && match3(pred, v0, v1, v2)) {
					lastHit = pred;
					return pred.r;
				}
				if (lh !== pred && match3(lh, v0, v1, v2)) return lh.r;
			}
			if (nArgs === 2 && typeof v1 === "string" && v1 !== "") {
				const bucket = argCache.get(v0);
				if (bucket !== void 0 && bucket.skip > 0) {
					bucket.skip--;
					lastHit = null;
					return churnLookup(v1, v0, true);
				}
			}
			return resolveArgs([
				v0,
				v1,
				v2
			], true);
		}
		if (nArgs === 1) return typeof v0 === "string" ? mergeString(v0) : mergeSingleValue(v0);
		const lh = lastHit;
		if (lh !== null) {
			const pred = lh.n;
			if (pred !== null) {
				const pa = pred.a;
				let k = 0;
				let ok = true;
				for (let i = 0; i < nArgs; i++) {
					const v = arguments[i];
					if (!v) continue;
					if (v !== pa[k]) {
						ok = false;
						break;
					}
					k++;
				}
				if (ok && k === pred.t) {
					lastHit = pred;
					return pred.r;
				}
			}
			if (lh !== pred) {
				const la = lh.a;
				let k = 0;
				let ok = true;
				for (let i = 0; i < nArgs; i++) {
					const v = arguments[i];
					if (!v) continue;
					if (v !== la[k]) {
						ok = false;
						break;
					}
					k++;
				}
				if (ok && k === lh.t) return lh.r;
			}
		}
		const vals = [];
		for (let i = 0; i < nArgs; i++) vals.push(arguments[i]);
		return resolveArgs(vals, true);
	};
};
// pi-web/web/node_modules/cn/dist/index.js
const instance = /* @__PURE__ */ createEngine(tables_generated_default);
/**
* Merge Tailwind CSS classes with clsx-style arguments (strings, arrays,
* objects, conditionals). Drop-in replacement for `twMerge(clsx(...))`.
*/
const cn = /* @__PURE__ */ wrapClsx(instance.mergeString, instance);
instance.merge;
// pi-web/web/node_modules/lucide-react/dist/esm/shared/src/utils/toKebabCase.mjs
const toKebabCase = (value) => {
	if (/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)) return value;
	return (value.match(/\d+[xX]\d+|[A-Z]?[a-z]+|[A-Z]|\d+/g) ?? []).join("-").toLowerCase();
};
// pi-web/web/node_modules/lucide-react/dist/esm/shared/src/utils/toLucideIconData.mjs
function toLucideIconData(iconName, iconNode, aliases = []) {
	if (iconNode == null) throw new Error("[lucide]: iconNode is required when icon name is used");
	return {
		name: toKebabCase(iconName),
		size: 24,
		node: iconNode,
		...aliases.length > 0 ? { aliases } : {}
	};
}
// pi-web/web/node_modules/lucide-react/dist/esm/shared/src/utils/toCamelCase.mjs
const toCamelCase = (string) => {
	let out = "";
	let upperNext = false;
	for (const ch of string) {
		if (ch === "-" || ch === "_" || ch <= " ") {
			upperNext = out.length > 0;
			continue;
		}
		if (out.length === 0) out += ch.toLowerCase();
		else out += upperNext ? ch.toUpperCase() : ch;
		upperNext = false;
	}
	return out;
};
// pi-web/web/node_modules/lucide-react/dist/esm/shared/src/utils/toPascalCase.mjs
const toPascalCase = (string) => {
	const camelCase = toCamelCase(string);
	return camelCase.charAt(0).toUpperCase() + camelCase.slice(1);
};
// pi-web/web/node_modules/lucide-react/dist/esm/shared/src/utils/mergeClasses.mjs
const mergeClasses = (...classes) => {
	const tokens = /* @__PURE__ */ new Set();
	for (const cls of classes) {
		if (typeof cls !== "string") continue;
		for (const token of cls.split(/\s+/)) if (token) tokens.add(token);
	}
	return [...tokens].join(" ");
};
// pi-web/web/node_modules/lucide-react/dist/esm/shared/src/build/defaultAttributes.mjs
const defaultAttributes = {
	xmlns: "http://www.w3.org/2000/svg",
	width: 24,
	height: 24,
	viewBox: "0 0 24 24",
	fill: "none",
	stroke: "currentColor",
	"stroke-width": 2,
	"stroke-linecap": "round",
	"stroke-linejoin": "round"
};
// pi-web/web/node_modules/lucide-react/dist/esm/shared/src/build/buildLucideIconNode.mjs
function isDefined(value) {
	return value !== null && value !== void 0;
}
function buildLucideIconNode(icon, params = {}) {
	const attributeNames = params.attributeNames ?? {};
	const getAttributeName = (attributeName) => attributeNames[attributeName] ?? attributeName;
	const viewBoxWidth = icon.size ?? icon.width ?? defaultAttributes["width"];
	const viewBoxHeight = icon.size ?? icon.height ?? defaultAttributes["height"];
	const aliasClassNames = icon.aliases?.filter((alias) => typeof alias === "string" && alias.trim() !== "").map((alias) => `lucide-${alias}`) ?? [];
	const iconClassNames = [...icon.name ? [`lucide-${icon.name}`] : [], ...aliasClassNames];
	const classNamesFromClassName = params.className?.split(" ").filter(Boolean) ?? [];
	const className = params.includeDefaultClasses === false ? mergeClasses(...classNamesFromClassName) : mergeClasses("lucide", ...iconClassNames, ...classNamesFromClassName);
	let calculatedStrokeWidth = params.strokeWidth ?? defaultAttributes["stroke-width"];
	if (params.absoluteStrokeWidth) {
		const scaled = Number(calculatedStrokeWidth) * Number(icon.size ?? icon.width ?? defaultAttributes["width"]) / Number(params.size ?? params.width ?? defaultAttributes["width"]);
		if (Number.isFinite(scaled)) calculatedStrokeWidth = scaled;
	}
	return [
		"svg",
		{
			...Object.entries(defaultAttributes).reduce((attrs, [attrName, value]) => {
				attrs[getAttributeName(attrName)] = value;
				return attrs;
			}, {}),
			..."color" in params && params.color && { [getAttributeName("stroke")]: params.color },
			..."size" in params && isDefined(params.size) && {
				[getAttributeName("width")]: params.size,
				[getAttributeName("height")]: params.size
			},
			..."width" in params && isDefined(params.width) && { [getAttributeName("width")]: params.width },
			..."height" in params && isDefined(params.height) && { [getAttributeName("height")]: params.height },
			[getAttributeName("stroke-width")]: calculatedStrokeWidth,
			...className && { [getAttributeName("class")]: className },
			[getAttributeName("viewBox")]: `0 0 ${viewBoxWidth} ${viewBoxHeight}`,
			...params.hasA11yProp === false ? { [getAttributeName("aria-hidden")]: "true" } : {},
			..."attributes" in params && params.attributes
		},
		icon.node.map((child) => {
			const [name, attrs, children] = child;
			const nextAttrs = params.nonScalingStroke ? {
				[getAttributeName("vector-effect")]: "non-scaling-stroke",
				...attrs
			} : attrs;
			return children ? [
				name,
				nextAttrs,
				children
			] : [name, nextAttrs];
		})
	];
}
// pi-web/web/node_modules/lucide-react/dist/esm/shared/src/build/buildLucideIconForReact.mjs
function buildLucideIconForReact(icon, params = {}) {
	return buildLucideIconNode(icon, {
		...params,
		attributeNames: {
			...params.attributeNames,
			class: "className",
			"stroke-width": "strokeWidth",
			"stroke-linecap": "strokeLinecap",
			"stroke-linejoin": "strokeLinejoin",
			"vector-effect": "vectorEffect"
		}
	});
}
// pi-web/web/node_modules/lucide-react/dist/esm/shared/src/utils/hasA11yProp.mjs
const hasA11yProp = (props) => {
	if (props == null || typeof props !== "object") return false;
	for (const prop in props) if (Object.prototype.hasOwnProperty.call(props, prop) && (prop.startsWith("aria-") || prop === "role" || prop === "title") && props[prop] != null) return true;
	return false;
};
// pi-web/web/node_modules/lucide-react/dist/esm/context.mjs
const LucideContext = createContext({});
const useLucideContext = () => useContext(LucideContext);
// pi-web/web/node_modules/lucide-react/dist/esm/Icon.mjs
/**
* @license lucide-react v1.97.0 - ISC
*
* This source code is licensed under the ISC license.
* See the LICENSE file in the root directory of this source tree.
*/
const Icon = forwardRef(({ color, size, width, height, strokeWidth, absoluteStrokeWidth, nonScalingStroke, className = "", children, iconNode = [], icon = {
	node: iconNode,
	aliases: [],
	size: 24
}, ...rest }, ref) => {
	const { size: contextSize = 24, strokeWidth: contextStrokeWidth = 2, absoluteStrokeWidth: contextAbsoluteStrokeWidth = false, nonScalingStroke: contextNonScalingStroke = false, color: contextColor = "currentColor", className: contextClass = "" } = useLucideContext() ?? {};
	const hasAccessibleProp = hasA11yProp(rest);
	const [name, svgAttributes, builtIconNode = []] = buildLucideIconForReact(icon, {
		color: color ?? contextColor,
		width: width ?? size ?? contextSize,
		height: height ?? size ?? contextSize,
		strokeWidth: strokeWidth ?? contextStrokeWidth,
		absoluteStrokeWidth: absoluteStrokeWidth ?? contextAbsoluteStrokeWidth,
		nonScalingStroke: nonScalingStroke ?? contextNonScalingStroke,
		className: mergeClasses(contextClass, className),
		hasA11yProp: hasAccessibleProp,
		attributes: rest
	});
	return createElement(name, {
		ref,
		...svgAttributes
	}, [...builtIconNode.map(([tag, attrs]) => createElement(tag, attrs)), ...Array.isArray(children) ? children : [children]]);
});
// pi-web/web/node_modules/lucide-react/dist/esm/createLucideIcon.mjs
function createLucideIcon(iconDataOrName, iconNode = [], aliases = []) {
	const iconData = typeof iconDataOrName === "string" ? toLucideIconData(iconDataOrName, iconNode, aliases) : iconDataOrName;
	const Component = forwardRef(({ className, ...props }, ref) => createElement(Icon, {
		ref,
		icon: iconData,
		className,
		...props
	}));
	if (iconData.name) Component.displayName = toPascalCase(iconData.name);
	return Component;
}
// pi-web/web/node_modules/lucide-react/dist/esm/icons/arrow-down.mjs
const __iconData$12 = {
	name: "arrow-down",
	size: 24,
	node: [["path", {
		d: "M12 5v14",
		key: "s699le"
	}], ["path", {
		d: "m19 12-7 7-7-7",
		key: "1idqje"
	}]]
};
__iconData$12.node;
const ArrowDown = createLucideIcon(__iconData$12);
// pi-web/web/node_modules/lucide-react/dist/esm/icons/arrow-up.mjs
const __iconData$11 = {
	name: "arrow-up",
	size: 24,
	node: [["path", {
		d: "m5 12 7-7 7 7",
		key: "hav0vg"
	}], ["path", {
		d: "M12 19V5",
		key: "x0mq9r"
	}]]
};
__iconData$11.node;
const ArrowUp = createLucideIcon(__iconData$11);
// pi-web/web/node_modules/lucide-react/dist/esm/icons/calendar.mjs
const __iconData$10 = {
	name: "calendar",
	size: 24,
	node: [
		["path", {
			d: "M8 2v3",
			key: "1ioesn"
		}],
		["path", {
			d: "M16 2v3",
			key: "otl347"
		}],
		["rect", {
			x: "3",
			y: "3",
			width: "18",
			height: "18",
			rx: "2",
			key: "h1oib"
		}],
		["path", {
			d: "M3 9h18",
			key: "1pudct"
		}]
	]
};
__iconData$10.node;
const Calendar = createLucideIcon(__iconData$10);
// pi-web/web/node_modules/lucide-react/dist/esm/icons/chevron-right.mjs
const __iconData$9 = {
	name: "chevron-right",
	size: 24,
	node: [["path", {
		d: "m9 18 6-6-6-6",
		key: "mthhwq"
	}]]
};
__iconData$9.node;
const ChevronRight = createLucideIcon(__iconData$9);
// pi-web/web/node_modules/lucide-react/dist/esm/icons/circle-dollar-sign.mjs
const __iconData$8 = {
	name: "circle-dollar-sign",
	size: 24,
	node: [
		["circle", {
			cx: "12",
			cy: "12",
			r: "10",
			key: "1mglay"
		}],
		["path", {
			d: "M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8",
			key: "1h4pet"
		}],
		["path", {
			d: "M12 18V6",
			key: "zqpxq5"
		}]
	]
};
__iconData$8.node;
const CircleDollarSign = createLucideIcon(__iconData$8);
// pi-web/web/node_modules/lucide-react/dist/esm/icons/clock.mjs
const __iconData$7 = {
	name: "clock",
	size: 24,
	node: [["circle", {
		cx: "12",
		cy: "12",
		r: "10",
		key: "1mglay"
	}], ["path", {
		d: "M12 6v6l4 2",
		key: "mmk7yg"
	}]]
};
__iconData$7.node;
const Clock = createLucideIcon(__iconData$7);
// pi-web/web/node_modules/lucide-react/dist/esm/icons/database.mjs
const __iconData$6 = {
	name: "database",
	size: 24,
	node: [
		["ellipse", {
			cx: "12",
			cy: "5",
			rx: "9",
			ry: "3",
			key: "msslwz"
		}],
		["path", {
			d: "M3 5v14a9 3 0 0 0 18 0V5",
			key: "aqi0yr"
		}],
		["path", {
			d: "M3 12a9 3 0 0 0 18 0",
			key: "115u2b"
		}]
	]
};
__iconData$6.node;
const Database = createLucideIcon(__iconData$6);
// pi-web/web/node_modules/lucide-react/dist/esm/icons/gauge.mjs
const __iconData$5 = {
	name: "gauge",
	size: 24,
	node: [["path", {
		d: "m12 14 4-4",
		key: "9kzdfg"
	}], ["path", {
		d: "M3.34 19a10 10 0 1 1 17.32 0",
		key: "19p75a"
	}]]
};
__iconData$5.node;
const Gauge = createLucideIcon(__iconData$5);
// pi-web/web/node_modules/lucide-react/dist/esm/icons/git-branch.mjs
const __iconData$4 = {
	name: "git-branch",
	size: 24,
	node: [
		["path", {
			d: "M15 6a9 9 0 0 0-9 9V3",
			key: "1cii5b"
		}],
		["circle", {
			cx: "18",
			cy: "6",
			r: "3",
			key: "1h7g24"
		}],
		["circle", {
			cx: "6",
			cy: "18",
			r: "3",
			key: "fqmcym"
		}]
	]
};
__iconData$4.node;
const GitBranch = createLucideIcon(__iconData$4);
// pi-web/web/node_modules/lucide-react/dist/esm/icons/import.mjs
const __iconData$3 = {
	name: "import",
	size: 24,
	node: [
		["path", {
			d: "M12 3v12",
			key: "1x0j5s"
		}],
		["path", {
			d: "m8 11 4 4 4-4",
			key: "1dohi6"
		}],
		["path", {
			d: "M8 5H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-4",
			key: "1ywtjm"
		}]
	]
};
__iconData$3.node;
const Import = createLucideIcon(__iconData$3);
// pi-web/web/node_modules/lucide-react/dist/esm/icons/terminal.mjs
const __iconData$2 = {
	name: "terminal",
	size: 24,
	node: [["path", {
		d: "M12 19h8",
		key: "baeox8"
	}], ["path", {
		d: "m4 17 6-6-6-6",
		key: "1yngyt"
	}]]
};
__iconData$2.node;
const Terminal = createLucideIcon(__iconData$2);
// pi-web/web/node_modules/lucide-react/dist/esm/icons/workflow.mjs
const __iconData$1 = {
	name: "workflow",
	size: 24,
	node: [
		["rect", {
			width: "8",
			height: "8",
			x: "3",
			y: "3",
			rx: "2",
			key: "by2w9f"
		}],
		["path", {
			d: "M7 11v4a2 2 0 0 0 2 2h4",
			key: "xkn7yn"
		}],
		["rect", {
			width: "8",
			height: "8",
			x: "13",
			y: "13",
			rx: "2",
			key: "1cgmvn"
		}]
	]
};
__iconData$1.node;
const Workflow = createLucideIcon(__iconData$1);
// pi-web/web/node_modules/lucide-react/dist/esm/icons/zap.mjs
const __iconData = {
	name: "zap",
	size: 24,
	node: [["path", {
		d: "M15.914 4a1.5 1.5 0 0 0-2.474-1.561l-9 9A1.5 1.5 0 0 0 5.5 14h4.002a.5.5 0 0 1 .471.666L8.086 20a1.5 1.5 0 0 0 2.475 1.56l9-9A1.5 1.5 0 0 0 18.5 10h-3.997a.5.5 0 0 1-.472-.667z",
		key: "1ozidm"
	}]]
};
__iconData.node;
const Zap = createLucideIcon(__iconData);
// pi-web/web/node_modules/clsx/dist/clsx.mjs
function r(e) {
	var t, f, n = "";
	if ("string" == typeof e || "number" == typeof e) n += e;
	else if ("object" == typeof e) if (Array.isArray(e)) {
		var o = e.length;
		for (t = 0; t < o; t++) e[t] && (f = r(e[t])) && (n && (n += " "), n += f);
	} else for (f in e) e[f] && (n && (n += " "), n += f);
	return n;
}
function clsx() {
	for (var e, t, f = 0, n = "", o = arguments.length; f < o; f++) (e = arguments[f]) && (t = r(e)) && (n && (n += " "), n += t);
	return n;
}
// pi-web/web/node_modules/class-variance-authority/dist/index.mjs
/**
* Copyright 2022 Joe Bell. All rights reserved.
*
* This file is licensed to you under the Apache License, Version 2.0
* (the "License"); you may not use this file except in compliance with the
* License. You may obtain a copy of the License at
*
*   http://www.apache.org/licenses/LICENSE-2.0
*
* Unless required by applicable law or agreed to in writing, software
* distributed under the License is distributed on an "AS IS" BASIS, WITHOUT
* WARRANTIES OR REPRESENTATIONS OF ANY KIND, either express or implied. See the
* License for the specific language governing permissions and limitations under
* the License.
*/ const falsyToString = (value) => typeof value === "boolean" ? `${value}` : value === 0 ? "0" : value;
const cx = clsx;
const cva = (base, config) => (props) => {
	var _config_compoundVariants;
	if ((config === null || config === void 0 ? void 0 : config.variants) == null) return cx(base, props === null || props === void 0 ? void 0 : props.class, props === null || props === void 0 ? void 0 : props.className);
	const { variants, defaultVariants } = config;
	const getVariantClassNames = Object.keys(variants).map((variant) => {
		const variantProp = props === null || props === void 0 ? void 0 : props[variant];
		const defaultVariantProp = defaultVariants === null || defaultVariants === void 0 ? void 0 : defaultVariants[variant];
		if (variantProp === null) return null;
		const variantKey = falsyToString(variantProp) || falsyToString(defaultVariantProp);
		return variants[variant][variantKey];
	});
	const propsWithoutUndefined = props && Object.entries(props).reduce((acc, param) => {
		let [key, value] = param;
		if (value === void 0) return acc;
		acc[key] = value;
		return acc;
	}, {});
	const getCompoundVariantClassNames = config === null || config === void 0 ? void 0 : (_config_compoundVariants = config.compoundVariants) === null || _config_compoundVariants === void 0 ? void 0 : _config_compoundVariants.reduce((acc, param) => {
		let { class: cvClass, className: cvClassName, ...compoundVariantOptions } = param;
		return Object.entries(compoundVariantOptions).every((param) => {
			let [key, value] = param;
			return Array.isArray(value) ? value.includes({
				...defaultVariants,
				...propsWithoutUndefined
			}[key]) : {
				...defaultVariants,
				...propsWithoutUndefined
			}[key] === value;
		}) ? [
			...acc,
			cvClass,
			cvClassName
		] : acc;
	}, []);
	return cx(base, getVariantClassNames, getCompoundVariantClassNames, props === null || props === void 0 ? void 0 : props.class, props === null || props === void 0 ? void 0 : props.className);
};
// pi-web/web/node_modules/@radix-ui/react-compose-refs/dist/index.mjs
var __defProp$14 = Object.defineProperty;
var __name$14 = (target, value) => __defProp$14(target, "name", {
	value,
	configurable: true
});
function setRef$1(ref, value) {
	if (typeof ref === "function") return ref(value);
	else if (ref !== null && ref !== void 0) ref.current = value;
}
__name$14(setRef$1, "setRef");
function composeRefs(...refs) {
	return (node) => {
		let hasCleanup = false;
		const cleanups = refs.map((ref) => {
			const cleanup = setRef$1(ref, node);
			if (!hasCleanup && typeof cleanup == "function") hasCleanup = true;
			return cleanup;
		});
		if (hasCleanup) return () => {
			for (let i = 0; i < cleanups.length; i++) {
				const cleanup = cleanups[i];
				if (typeof cleanup == "function") cleanup();
				else setRef$1(refs[i], null);
			}
		};
	};
}
__name$14(composeRefs, "composeRefs");
function useComposedRefs(...refs) {
	return React.useCallback(composeRefs(...refs), refs);
}
__name$14(useComposedRefs, "useComposedRefs");
// pi-web/web/node_modules/@radix-ui/utils/dist/aria.mjs
var __defProp$13 = Object.defineProperty;
var __name$13 = (target, value) => __defProp$13(target, "name", {
	value,
	configurable: true
});
function concatAriaDescribedby(...values) {
	const ids = /* @__PURE__ */ new Set();
	for (const value of values) {
		if (typeof value !== "string") continue;
		for (const id of value.trim().split(/\s+/)) if (id) ids.add(id);
	}
	return ids.size > 0 ? Array.from(ids).join(" ") : void 0;
}
__name$13(concatAriaDescribedby, "concatAriaDescribedby");
// pi-web/web/node_modules/@radix-ui/utils/dist/type-checking.mjs
var __defProp$12 = Object.defineProperty;
var __name$12 = (target, value) => __defProp$12(target, "name", {
	value,
	configurable: true
});
function isFunction$1(value) {
	return !(!value || "[object Function]" !== {}.toString.call(value));
}
__name$12(isFunction$1, "isFunction");
function isPromiseLike(value) {
	return typeof value === "object" && value !== null && "then" in value;
}
__name$12(isPromiseLike, "isPromiseLike");
// pi-web/web/node_modules/@radix-ui/utils/dist/react.mjs
var __defProp$11 = Object.defineProperty;
var __name$11 = (target, value) => __defProp$11(target, "name", {
	value,
	configurable: true
});
var use$1 = React[" use ".trim().toString()];
var REACT_LAZY_TYPE = Symbol.for("react.lazy");
function isLazyComponent(element) {
	return element != null && typeof element === "object" && "$$typeof" in element && element.$$typeof === REACT_LAZY_TYPE && "_payload" in element && isPromiseLike(element._payload);
}
__name$11(isLazyComponent, "isLazyComponent");
function whenMouse(handler) {
	return (event) => event.pointerType === "mouse" ? handler(event) : void 0;
}
__name$11(whenMouse, "whenMouse");
function useUnwrappedLazy(value) {
	let unwrapped = value;
	while (isLazyComponent(unwrapped) && typeof use$1 === "function") unwrapped = use$1(unwrapped._payload);
	return unwrapped;
}
__name$11(useUnwrappedLazy, "useUnwrappedLazy");
// pi-web/web/node_modules/@radix-ui/react-slot/dist/index.mjs
var __defProp$10 = Object.defineProperty;
var __name$10 = (target, value) => __defProp$10(target, "name", {
	value,
	configurable: true
});
var use = React[" use ".trim().toString()];
// @__NO_SIDE_EFFECTS__
function createSlot(ownerName) {
	const Slot2 = React.forwardRef((props, forwardedRef) => {
		let { children, ...slotProps } = props;
		let slottableElement = null;
		let hasSlottable = false;
		const newChildren = [];
		children = useUnwrappedLazy(children);
		React.Children.forEach(children, (maybeSlottable) => {
			if (isSlottable(maybeSlottable)) {
				hasSlottable = true;
				const slottable = maybeSlottable;
				let child = "child" in slottable.props ? slottable.props.child : slottable.props.children;
				while (isLazyComponent(child) && typeof use === "function") child = use(child._payload);
				slottableElement = getSlottableElementFromSlottable(slottable, child);
				newChildren.push(slottableElement?.props?.children);
			} else newChildren.push(maybeSlottable);
		});
		if (slottableElement) slottableElement = React.cloneElement(slottableElement, void 0, newChildren);
		else if (!hasSlottable && React.Children.count(children) === 1 && React.isValidElement(children)) slottableElement = children;
		const slottableElementRef = slottableElement ? getElementRef$1(slottableElement) : void 0;
		const composedRef = useComposedRefs(forwardedRef, slottableElementRef);
		if (!slottableElement) {
			if (children || children === 0) throw new Error(hasSlottable ? createSlottableError(ownerName) : createSlotError(ownerName));
			return children;
		}
		const mergedProps = mergeProps(slotProps, slottableElement.props ?? {});
		if (slottableElement.type !== React.Fragment) mergedProps.ref = forwardedRef ? composedRef : slottableElementRef;
		return React.cloneElement(slottableElement, mergedProps);
	});
	Slot2.displayName = `${ownerName}.Slot`;
	return Slot2;
}
__name$10(createSlot, "createSlot");
var Slot = /* @__PURE__ */ createSlot("Slot");
var SLOTTABLE_IDENTIFIER = Symbol.for("radix.slottable");
// @__NO_SIDE_EFFECTS__
function createSlottable(ownerName) {
	const Slottable2 = /* @__PURE__ */ __name$10((props) => "child" in props ? props.children(props.child) : props.children, "Slottable");
	Slottable2.displayName = `${ownerName}.Slottable`;
	Slottable2.__radixId = SLOTTABLE_IDENTIFIER;
	return Slottable2;
}
__name$10(createSlottable, "createSlottable");
var getSlottableElementFromSlottable = /* @__PURE__ */ __name$10((slottable, child) => {
	if ("child" in slottable.props) {
		if (!React.isValidElement(child)) return null;
		return React.cloneElement(child, void 0, slottable.props.children(child.props.children));
	}
	return React.isValidElement(child) ? child : null;
}, "getSlottableElementFromSlottable");
function mergeProps(slotProps, childProps) {
	const overrideProps = { ...childProps };
	for (const propName in childProps) {
		const slotPropValue = slotProps[propName];
		const childPropValue = childProps[propName];
		if (/^on[A-Z]/.test(propName)) {
			if (slotPropValue && childPropValue) overrideProps[propName] = (...args) => {
				const result = childPropValue(...args);
				slotPropValue(...args);
				return result;
			};
			else if (slotPropValue) overrideProps[propName] = slotPropValue;
		} else if (propName === "style") overrideProps[propName] = {
			...slotPropValue,
			...childPropValue
		};
		else if (propName === "className") overrideProps[propName] = [slotPropValue, childPropValue].filter(Boolean).join(" ");
		else if (propName === "aria-describedby") overrideProps[propName] = concatAriaDescribedby(childPropValue, slotPropValue);
	}
	return {
		...slotProps,
		...overrideProps
	};
}
__name$10(mergeProps, "mergeProps");
function getElementRef$1(element) {
	let getter = Object.getOwnPropertyDescriptor(element.props, "ref")?.get;
	let mayWarn = getter && "isReactWarning" in getter && getter.isReactWarning;
	if (mayWarn) return element.ref;
	getter = Object.getOwnPropertyDescriptor(element, "ref")?.get;
	mayWarn = getter && "isReactWarning" in getter && getter.isReactWarning;
	if (mayWarn) return element.props.ref;
	return element.props.ref || element.ref;
}
__name$10(getElementRef$1, "getElementRef");
function isSlottable(child) {
	return React.isValidElement(child) && typeof child.type === "function" && "__radixId" in child.type && child.type.__radixId === SLOTTABLE_IDENTIFIER;
}
__name$10(isSlottable, "isSlottable");
var createSlotError = /* @__PURE__ */ __name$10((ownerName) => {
	return `${ownerName} failed to slot onto its children. Expected a single React element child or \`Slottable\`.`;
}, "createSlotError");
var createSlottableError = /* @__PURE__ */ __name$10((ownerName) => {
	return `${ownerName} failed to slot onto its \`Slottable\`. Expected \`Slottable\` to receive a single React element child.`;
}, "createSlottableError");
// pi-web/web/node_modules/@radix-ui/react-primitive/dist/index.mjs
var __defProp$9 = Object.defineProperty;
var __name$9 = (target, value) => __defProp$9(target, "name", {
	value,
	configurable: true
});
var Primitive = [
	"a",
	"button",
	"div",
	"form",
	"h2",
	"h3",
	"img",
	"input",
	"label",
	"li",
	"nav",
	"ol",
	"p",
	"select",
	"span",
	"svg",
	"ul"
].reduce((primitive, node) => {
	const Slot = /* @__PURE__ */ createSlot(`Primitive.${node}`);
	const Node = React.forwardRef((props, forwardedRef) => {
		const { asChild, ...primitiveProps } = props;
		const Comp = asChild ? Slot : node;
		if (typeof window !== "undefined") window[Symbol.for("radix-ui")] = true;
		return /* @__PURE__ */ jsx(Comp, {
			...primitiveProps,
			ref: forwardedRef
		});
	});
	Node.displayName = `Primitive.${node}`;
	return {
		...primitive,
		[node]: Node
	};
}, {});
function dispatchDiscreteCustomEvent(target, event) {
	if (target) ReactDOM.flushSync(() => target.dispatchEvent(event));
}
__name$9(dispatchDiscreteCustomEvent, "dispatchDiscreteCustomEvent");
// pi-web/web/node_modules/@radix-ui/react-context/dist/index.mjs
var __defProp$8 = Object.defineProperty;
var __name$8 = (target, value) => __defProp$8(target, "name", {
	value,
	configurable: true
});
// @__NO_SIDE_EFFECTS__
function createContext2(rootComponentName, defaultContext) {
	const Context = React.createContext(defaultContext);
	Context.displayName = rootComponentName + "Context";
	const Provider = /* @__PURE__ */ __name$8((props) => {
		const { children, ...context } = props;
		const value = React.useMemo(() => context, Object.values(context));
		return /* @__PURE__ */ jsx(Context.Provider, {
			value,
			children
		});
	}, "Provider");
	Provider.displayName = rootComponentName + "Provider";
	function useContext2(consumerName, options = {}) {
		const { optional = false } = options;
		const context = React.useContext(Context);
		if (context) return context;
		if (defaultContext !== void 0) return defaultContext;
		if (optional) return void 0;
		throw new Error(`\`${consumerName}\` must be used within \`${rootComponentName}\``);
	}
	__name$8(useContext2, "useContext");
	return [Provider, useContext2];
}
__name$8(createContext2, "createContext");
// @__NO_SIDE_EFFECTS__
function createContextScope(scopeName, createContextScopeDeps = []) {
	let defaultContexts = [];
	function createContext3(rootComponentName, defaultContext) {
		const BaseContext = React.createContext(defaultContext);
		BaseContext.displayName = rootComponentName + "Context";
		const index = defaultContexts.length;
		defaultContexts = [...defaultContexts, defaultContext];
		const Provider = /* @__PURE__ */ __name$8((props) => {
			const { scope, children, ...context } = props;
			const Context = scope?.[scopeName]?.[index] || BaseContext;
			const value = React.useMemo(() => context, Object.values(context));
			return /* @__PURE__ */ jsx(Context.Provider, {
				value,
				children
			});
		}, "Provider");
		Provider.displayName = rootComponentName + "Provider";
		function useContext2(consumerName, scope, options = {}) {
			const { optional = false } = options;
			const Context = scope?.[scopeName]?.[index] || BaseContext;
			const context = React.useContext(Context);
			if (context) return context;
			if (defaultContext !== void 0) return defaultContext;
			if (optional) return void 0;
			throw new Error(`\`${consumerName}\` must be used within \`${rootComponentName}\``);
		}
		__name$8(useContext2, "useContext");
		return [Provider, useContext2];
	}
	__name$8(createContext3, "createContext");
	const createScope = /* @__PURE__ */ __name$8(() => {
		const scopeContexts = defaultContexts.map((defaultContext) => {
			return React.createContext(defaultContext);
		});
		return /* @__PURE__ */ __name$8(function useScope(scope) {
			const contexts = scope?.[scopeName] || scopeContexts;
			return React.useMemo(() => ({ [`__scope${scopeName}`]: {
				...scope,
				[scopeName]: contexts
			} }), [scope, contexts]);
		}, "useScope");
	}, "createScope");
	createScope.scopeName = scopeName;
	return [createContext3, composeContextScopes(createScope, ...createContextScopeDeps)];
}
__name$8(createContextScope, "createContextScope");
function composeContextScopes(...scopes) {
	const baseScope = scopes[0];
	if (scopes.length === 1) return baseScope;
	const createScope = /* @__PURE__ */ __name$8(() => {
		const scopeHooks = scopes.map((createScope2) => ({
			useScope: createScope2(),
			scopeName: createScope2.scopeName
		}));
		return /* @__PURE__ */ __name$8(function useComposedScopes(overrideScopes) {
			const nextScopes = scopeHooks.reduce((nextScopes2, { useScope, scopeName }) => {
				const currentScope = useScope(overrideScopes)[`__scope${scopeName}`];
				return {
					...nextScopes2,
					...currentScope
				};
			}, {});
			return React.useMemo(() => ({ [`__scope${baseScope.scopeName}`]: nextScopes }), [nextScopes]);
		}, "useComposedScopes");
	}, "createScope");
	createScope.scopeName = baseScope.scopeName;
	return createScope;
}
__name$8(composeContextScopes, "composeContextScopes");
// pi-web/web/node_modules/@radix-ui/utils/dist/can-use-dom.mjs
var canUseDOM = !!(typeof window !== "undefined" && window.document && window.document.createElement);
// pi-web/web/node_modules/@radix-ui/react-use-layout-effect/dist/index.mjs
var useLayoutEffect2 = canUseDOM ? React.useLayoutEffect : () => {};
// pi-web/web/node_modules/@radix-ui/utils/dist/dom.mjs
var __defProp$7 = Object.defineProperty;
var __name$7 = (target, value) => __defProp$7(target, "name", {
	value,
	configurable: true
});
function composeEventHandlers(originalEventHandler, ourEventHandler, { checkForDefaultPrevented = true } = {}) {
	return /* @__PURE__ */ __name$7(function handleEvent(event) {
		originalEventHandler?.(event);
		if (checkForDefaultPrevented === false || !event || !event.defaultPrevented) return ourEventHandler?.(event);
	}, "handleEvent");
}
__name$7(composeEventHandlers, "composeEventHandlers");
function isDocument(node) {
	return node.nodeType === Node.DOCUMENT_NODE;
}
__name$7(isDocument, "isDocument");
function getOwnerWindow(element) {
	if (!canUseDOM) throw new Error("Cannot access window outside of the DOM");
	return getOwnerDocument(element).defaultView ?? window;
}
__name$7(getOwnerWindow, "getOwnerWindow");
function getOwnerDocument(element) {
	if (!canUseDOM) throw new Error("Cannot access document outside of the DOM");
	if (element && isDocument(element)) return element;
	return element?.ownerDocument ?? document;
}
__name$7(getOwnerDocument, "getOwnerDocument");
function getActiveElement(node, activeDescendant = false) {
	const { activeElement } = getOwnerDocument(node);
	if (!activeElement?.nodeName) return null;
	if (isFrame(activeElement) && activeElement.contentDocument) return getActiveElement(activeElement.contentDocument.body, activeDescendant);
	if (activeDescendant) {
		const id = activeElement.getAttribute("aria-activedescendant");
		if (id) {
			const element = getOwnerDocument(activeElement).getElementById(id);
			if (element) return element;
		}
	}
	return activeElement;
}
__name$7(getActiveElement, "getActiveElement");
function isDocumentOrShadowRoot(node) {
	return node.nodeType === Node.DOCUMENT_NODE || node.nodeType === Node.DOCUMENT_FRAGMENT_NODE && "activeElement" in node;
}
__name$7(isDocumentOrShadowRoot, "isDocumentOrShadowRoot");
function getRootActiveElement(node) {
	const ownerDocument = getOwnerDocument(node);
	const rootNode = node.getRootNode();
	if (isDocumentOrShadowRoot(rootNode)) return rootNode.activeElement ?? ownerDocument.activeElement;
	return ownerDocument.activeElement;
}
__name$7(getRootActiveElement, "getRootActiveElement");
function isFrame(element) {
	return element.tagName === "IFRAME";
}
__name$7(isFrame, "isFrame");
function getTabbableCandidates(container, { acceptNode, position } = {}) {
	const nodes = [];
	const document2 = getOwnerDocument(container);
	const isUntabbableRadio = createUntabbableRadioCheck();
	const walker = document2.createTreeWalker(container, NodeFilter.SHOW_ELEMENT, { acceptNode: /* @__PURE__ */ __name$7((node) => {
		if (node === position) return NodeFilter.FILTER_ACCEPT;
		return acceptNode ? acceptNode(node) : isTabbableCandidate(node) && !isUntabbableRadio(node) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
	}, "acceptNode") });
	while (walker.nextNode()) nodes.push(walker.currentNode);
	return nodes;
}
__name$7(getTabbableCandidates, "getTabbableCandidates");
function getNextTabbableCandidates(candidates, element) {
	const nextCandidates = candidates.slice(candidates.findIndex((candidate) => candidate === element) + 1);
	if (!element || !isRadioInputElement(element)) return nextCandidates;
	return nextCandidates.filter((candidate) => !isRadioInputElement(candidate) || candidate.checked || !isInSameRadioGroup(candidate, element));
}
__name$7(getNextTabbableCandidates, "getNextTabbableCandidates");
function createUntabbableRadioCheck() {
	const skippedRadios = /* @__PURE__ */ new Set();
	const visitedRadios = /* @__PURE__ */ new Set();
	return /* @__PURE__ */ __name$7(function isUntabbableRadio(element) {
		if (isRadioInputElement(element) && !visitedRadios.has(element)) {
			const radioGroup = getRadioGroup(element);
			const checkedRadio = radioGroup.find((radio) => radio.checked && isTabbableCandidate(radio) && isVisible(radio) && !radio.closest("[inert]"));
			for (const radio of radioGroup) {
				visitedRadios.add(radio);
				if (checkedRadio && radio !== checkedRadio) skippedRadios.add(radio);
			}
		}
		return skippedRadios.has(element);
	}, "isUntabbableRadio");
}
__name$7(createUntabbableRadioCheck, "createUntabbableRadioCheck");
function isInSameRadioGroup(element, otherElement) {
	if (!isRadioInputElement(element) || !isRadioInputElement(otherElement)) return false;
	if (element === otherElement) return true;
	return element.name !== "" && element.name === otherElement.name && element.form === otherElement.form && element.getRootNode() === otherElement.getRootNode();
}
__name$7(isInSameRadioGroup, "isInSameRadioGroup");
function getRadioGroup(radio) {
	if (!radio.name) return [radio];
	const rootNode = radio.getRootNode();
	return Array.from(rootNode.querySelectorAll("input[type=\"radio\"]")).filter((otherRadio) => isInSameRadioGroup(otherRadio, radio));
}
__name$7(getRadioGroup, "getRadioGroup");
function isNode(target) {
	return target != null && typeof target.nodeType === "number";
}
__name$7(isNode, "isNode");
function isShadowRoot(node) {
	return node.nodeType === Node.DOCUMENT_FRAGMENT_NODE && "host" in node;
}
__name$7(isShadowRoot, "isShadowRoot");
function isDOMElement(node) {
	return node.nodeType === Node.ELEMENT_NODE;
}
__name$7(isDOMElement, "isDOMElement");
function isHTMLElement(element) {
	return "offsetParent" in element;
}
__name$7(isHTMLElement, "isHTMLElement");
function isSVGElement(element) {
	return "ownerSVGElement" in element;
}
__name$7(isSVGElement, "isSVGElement");
function isHTMLOrSVGElement(element) {
	return "offsetParent" in element || "ownerSVGElement" in element;
}
__name$7(isHTMLOrSVGElement, "isHTMLOrSVGElement");
function isFormElement(element) {
	return element?.tagName === "FORM";
}
__name$7(isFormElement, "isFormElement");
function addFormResetListener(form, onReset) {
	const ownerWindow = getOwnerWindow(form);
	let pendingReset = null;
	const handleReset = /* @__PURE__ */ __name$7((event) => {
		pendingReset?.settle();
		const eventPath = event.composedPath();
		const lastTarget = eventPath[eventPath.length - 1];
		const discard = /* @__PURE__ */ __name$7(() => {
			pendingReset = null;
			lastTarget?.removeEventListener("reset", handlePathEnd);
			ownerWindow.clearTimeout(timerId);
		}, "discard");
		const settle = /* @__PURE__ */ __name$7(() => {
			discard();
			if (!event.defaultPrevented) onReset(event);
		}, "settle");
		const handlePathEnd = /* @__PURE__ */ __name$7((endEvent) => {
			if (endEvent === event) settle();
		}, "handlePathEnd");
		lastTarget?.addEventListener("reset", handlePathEnd);
		const timerId = ownerWindow.setTimeout(settle);
		pendingReset = {
			settle,
			discard
		};
	}, "handleReset");
	form.addEventListener("reset", handleReset);
	return () => {
		form.removeEventListener("reset", handleReset);
		pendingReset?.discard();
	};
}
__name$7(addFormResetListener, "addFormResetListener");
function isInputElement(element) {
	return element.tagName === "INPUT";
}
__name$7(isInputElement, "isInputElement");
function isRadioInputElement(element) {
	return element.tagName === "INPUT" && element.type === "radio";
}
__name$7(isRadioInputElement, "isRadioInputElement");
function isFieldsetDisabled(element) {
	return getFieldsets(element).some((fieldset) => fieldset.disabled);
}
__name$7(isFieldsetDisabled, "isFieldsetDisabled");
function getFieldsets(element) {
	const fieldsets = [];
	let fieldset = element?.closest("fieldset");
	while (fieldset) {
		if (!Array.from(fieldset.children).find((child) => child.tagName === "LEGEND")?.contains(element)) fieldsets.push(fieldset);
		fieldset = fieldset.parentElement?.closest("fieldset");
	}
	return fieldsets;
}
__name$7(getFieldsets, "getFieldsets");
function isTabbableCandidate(element) {
	const isHiddenInput = isInputElement(element) && element.type === "hidden";
	if (element.disabled || element.matches(":disabled") || element.hidden || isHiddenInput) return false;
	return element.tabIndex >= 0;
}
__name$7(isTabbableCandidate, "isTabbableCandidate");
function getTabbableEdges(container) {
	const candidates = getTabbableCandidates(container);
	return [findVisible(candidates, container), findVisible(candidates.reverse(), container)];
}
__name$7(getTabbableEdges, "getTabbableEdges");
function findVisible(elements, container) {
	const canUseCheckVisibility = typeof container.checkVisibility === "function" && container.checkVisibility({ checkVisibilityCSS: true });
	for (const element of elements) if (!(canUseCheckVisibility ? !element.checkVisibility({ checkVisibilityCSS: true }) : isHidden(element, { upTo: container }))) return element;
}
__name$7(findVisible, "findVisible");
function isVisible(element) {
	return element.checkVisibility?.({ checkVisibilityCSS: true }) ?? !isHidden(element, {});
}
__name$7(isVisible, "isVisible");
function isHidden(node, { upTo }) {
	const ownerWindow = getOwnerWindow(node);
	if (ownerWindow.getComputedStyle(node).visibility === "hidden") return true;
	while (node) {
		if (upTo !== void 0 && node === upTo) return false;
		if (ownerWindow.getComputedStyle(node).display === "none") return true;
		node = node.parentElement;
	}
	return false;
}
__name$7(isHidden, "isHidden");
function getRadixDataAttributes(component, part) {
	return { [`data-radix-${component + "-" + part}`]: "" };
}
__name$7(getRadixDataAttributes, "getRadixDataAttributes");
function queryRadixElement(component, part, element) {
	if (!element) return null;
	return element.querySelector(`[data-radix-${component}-${part}]`);
}
__name$7(queryRadixElement, "queryRadixElement");
function closestRadixElement(component, part, element) {
	if (!element) return null;
	return element.closest(`[data-radix-${component}-${part}]`);
}
__name$7(closestRadixElement, "closestRadixElement");
// pi-web/web/node_modules/@radix-ui/react-use-effect-event/dist/index.mjs
var __defProp$6 = Object.defineProperty;
var __name$6 = (target, value) => __defProp$6(target, "name", {
	value,
	configurable: true
});
var useReactEffectEvent = React[" useEffectEvent ".trim().toString()];
var useReactInsertionEffect = React[" useInsertionEffect ".trim().toString()];
function useEffectEvent(callback) {
	if (typeof useReactEffectEvent === "function") return useReactEffectEvent(callback);
	const ref = React.useRef(() => {
		throw new Error("Cannot call an event handler while rendering.");
	});
	if (typeof useReactInsertionEffect === "function") useReactInsertionEffect(() => {
		ref.current = callback;
	});
	else useLayoutEffect2(() => {
		ref.current = callback;
	});
	return React.useMemo(() => ((...args) => ref.current?.(...args)), []);
}
__name$6(useEffectEvent, "useEffectEvent");
// pi-web/web/node_modules/@radix-ui/react-use-controllable-state/dist/index.mjs
var __defProp$5 = Object.defineProperty;
var __name$5 = (target, value) => __defProp$5(target, "name", {
	value,
	configurable: true
});
var useInsertionEffect = React[" useInsertionEffect ".trim().toString()] || useLayoutEffect2;
function useControllableState({ prop, defaultProp, onChange = /* @__PURE__ */ __name$5(() => {}, "onChange"), caller }) {
	const [uncontrolledProp, setUncontrolledProp, onChangeRef] = useUncontrolledState({
		defaultProp,
		onChange
	});
	const isControlled = prop !== void 0;
	return [isControlled ? prop : uncontrolledProp, React.useCallback((nextValue) => {
		if (isControlled) {
			const value2 = isFunction(nextValue) ? nextValue(prop) : nextValue;
			if (value2 !== prop) onChangeRef.current?.(value2);
		} else setUncontrolledProp(nextValue);
	}, [
		isControlled,
		prop,
		setUncontrolledProp,
		onChangeRef
	])];
}
__name$5(useControllableState, "useControllableState");
function useUncontrolledState({ defaultProp, onChange }) {
	const [value, setValue] = React.useState(defaultProp);
	const prevValueRef = React.useRef(value);
	const onChangeRef = React.useRef(onChange);
	useInsertionEffect(() => {
		onChangeRef.current = onChange;
	}, [onChange]);
	React.useEffect(() => {
		if (prevValueRef.current !== value) {
			onChangeRef.current?.(value);
			prevValueRef.current = value;
		}
	}, [value, prevValueRef]);
	return [
		value,
		setValue,
		onChangeRef
	];
}
__name$5(useUncontrolledState, "useUncontrolledState");
function isFunction(value) {
	return typeof value === "function";
}
__name$5(isFunction, "isFunction");
var SYNC_STATE = Symbol("RADIX:SYNC_STATE");
function useControllableStateReducer(reducer, userArgs, initialArg, init) {
	const { prop: controlledState, defaultProp, onChange: onChangeProp, caller } = userArgs;
	const isControlled = controlledState !== void 0;
	const onChange = useEffectEvent(onChangeProp);
	const args = [{
		...initialArg,
		state: defaultProp
	}];
	if (init) args.push(init);
	const [internalState, dispatch] = React.useReducer((state2, action) => {
		if (action.type === SYNC_STATE) return {
			...state2,
			state: action.state
		};
		const next = reducer(state2, action);
		if (isControlled && !Object.is(next.state, state2.state)) onChange(next.state);
		return next;
	}, ...args);
	const uncontrolledState = internalState.state;
	const prevValueRef = React.useRef(uncontrolledState);
	React.useEffect(() => {
		if (prevValueRef.current !== uncontrolledState) {
			prevValueRef.current = uncontrolledState;
			if (!isControlled) onChange(uncontrolledState);
		}
	}, [
		uncontrolledState,
		prevValueRef,
		isControlled
	]);
	const state = React.useMemo(() => {
		if (controlledState !== void 0) return {
			...internalState,
			state: controlledState
		};
		return internalState;
	}, [internalState, controlledState]);
	React.useEffect(() => {
		if (isControlled && !Object.is(controlledState, internalState.state)) dispatch({
			type: SYNC_STATE,
			state: controlledState
		});
	}, [
		controlledState,
		internalState.state,
		isControlled
	]);
	return [state, dispatch];
}
__name$5(useControllableStateReducer, "useControllableStateReducer");
// pi-web/web/node_modules/@radix-ui/react-presence/dist/index.mjs
var __defProp$4 = Object.defineProperty;
var __name$4 = (target, value) => __defProp$4(target, "name", {
	value,
	configurable: true
});
function useStateMachine(initialState, machine) {
	const [state, setState] = React.useState(initialState);
	const stateRef = React.useRef(state);
	return [state, React.useCallback((event) => {
		const nextState = machine[stateRef.current][event];
		if (nextState !== void 0) {
			stateRef.current = nextState;
			setState(nextState);
		}
	}, [machine])];
}
__name$4(useStateMachine, "useStateMachine");
var Presence = /* @__PURE__ */ __name$4((props) => {
	const { present, children } = props;
	const presence = usePresence(present);
	const child = typeof children === "function" ? children({ present: presence.isPresent }) : React.Children.only(children);
	const ref = useStableComposedRefs(presence.ref, getElementRef(child));
	return typeof children === "function" || presence.isPresent ? React.cloneElement(child, { ref }) : null;
}, "Presence");
var PRESENCE_MACHINE = {
	mounted: {
		UNMOUNT: "unmounted",
		ANIMATION_OUT: "unmountSuspended"
	},
	unmountSuspended: {
		MOUNT: "mounted",
		ANIMATION_END: "unmounted"
	},
	unmounted: { MOUNT: "mounted" }
};
function usePresence(present) {
	const mountedRef = React.useRef(false);
	const animationCleanupRef = React.useRef(void 0);
	const stylesRef = React.useRef(null);
	const prevPresentRef = React.useRef(present);
	const prevAnimationNameRef = React.useRef("none");
	const mountAnimationNameRef = React.useRef(void 0);
	const [state, send] = useStateMachine(present ? "mounted" : "unmounted", PRESENCE_MACHINE);
	useLayoutEffect2(() => {
		mountedRef.current = true;
		if (!animationCleanupRef.current) send("ANIMATION_END");
		return () => {
			mountedRef.current = false;
		};
	}, [send]);
	React.useEffect(() => {
		if (state === "mounted") {
			prevAnimationNameRef.current = mountAnimationNameRef.current ?? getAnimationName(stylesRef.current);
			mountAnimationNameRef.current = void 0;
		} else prevAnimationNameRef.current = "none";
	}, [state]);
	useLayoutEffect2(() => {
		const styles = stylesRef.current;
		const wasPresent = prevPresentRef.current;
		if (wasPresent !== present) {
			const prevAnimationName = prevAnimationNameRef.current;
			const currentAnimationName = getAnimationName(styles);
			if (present) {
				mountAnimationNameRef.current = currentAnimationName;
				send("MOUNT");
			} else if (currentAnimationName === "none" || styles?.display === "none") send("UNMOUNT");
			else if (wasPresent && prevAnimationName !== currentAnimationName) send("ANIMATION_OUT");
			else send("UNMOUNT");
			prevPresentRef.current = present;
		}
	}, [present, send]);
	const subscribeToAnimation = React.useCallback((node) => {
		let timeoutId;
		let restoreFillMode;
		const ownerWindow = getOwnerWindow(node);
		const handleAnimationEnd = /* @__PURE__ */ __name$4((event) => {
			const isCurrentAnimation = getAnimationName(stylesRef.current).includes(CSS.escape(event.animationName));
			if (event.target === node && isCurrentAnimation) {
				send("ANIMATION_END");
				if (!prevPresentRef.current) {
					if (!restoreFillMode) {
						const originalFillMode = node.style.animationFillMode;
						restoreFillMode = /* @__PURE__ */ __name$4(() => {
							if (node.style.animationFillMode === "forwards") node.style.animationFillMode = originalFillMode;
						}, "restoreFillMode");
					}
					node.style.animationFillMode = "forwards";
					ownerWindow.clearTimeout(timeoutId);
					timeoutId = ownerWindow.setTimeout(() => {
						restoreFillMode?.();
						restoreFillMode = void 0;
					});
				}
			}
		}, "handleAnimationEnd");
		const handleAnimationStart = /* @__PURE__ */ __name$4((event) => {
			if (event.target === node) prevAnimationNameRef.current = getAnimationName(stylesRef.current);
		}, "handleAnimationStart");
		node.addEventListener("animationstart", handleAnimationStart);
		node.addEventListener("animationcancel", handleAnimationEnd);
		node.addEventListener("animationend", handleAnimationEnd);
		return () => {
			ownerWindow.clearTimeout(timeoutId);
			restoreFillMode?.();
			node.removeEventListener("animationstart", handleAnimationStart);
			node.removeEventListener("animationcancel", handleAnimationEnd);
			node.removeEventListener("animationend", handleAnimationEnd);
		};
	}, [send]);
	return {
		isPresent: ["mounted", "unmountSuspended"].includes(state),
		ref: React.useCallback((node) => {
			animationCleanupRef.current?.();
			animationCleanupRef.current = void 0;
			if (node) {
				const styles = getOwnerWindow(node).getComputedStyle(node);
				stylesRef.current = styles;
				mountAnimationNameRef.current = getAnimationName(styles);
				animationCleanupRef.current = subscribeToAnimation(node);
			} else {
				stylesRef.current = null;
				queueMicrotask(() => {
					if (mountedRef.current && !animationCleanupRef.current) send("ANIMATION_END");
				});
			}
		}, [send, subscribeToAnimation])
	};
}
__name$4(usePresence, "usePresence");
function setRef(ref, value) {
	if (typeof ref === "function") return ref(value);
	else if (ref !== null && ref !== void 0) ref.current = value;
}
__name$4(setRef, "setRef");
function useStableComposedRefs(...refs) {
	const refsRef = React.useRef(refs);
	refsRef.current = refs;
	const attachedRefsRef = React.useRef([]);
	return React.useCallback((node) => {
		if (node === null) {
			const attachedRefs = attachedRefsRef.current;
			attachedRefsRef.current = [];
			for (const ref of attachedRefs) setRef(ref, null);
			return;
		}
		const currentRefs = refsRef.current;
		attachedRefsRef.current = currentRefs;
		let hasCleanup = false;
		const cleanups = currentRefs.map((ref) => {
			const cleanup = setRef(ref, node);
			if (!hasCleanup && typeof cleanup === "function") hasCleanup = true;
			return cleanup;
		});
		if (hasCleanup) return () => {
			attachedRefsRef.current = [];
			for (let i = 0; i < cleanups.length; i++) {
				const cleanup = cleanups[i];
				if (typeof cleanup === "function") cleanup();
				else setRef(currentRefs[i], null);
			}
		};
	}, []);
}
__name$4(useStableComposedRefs, "useStableComposedRefs");
function getAnimationName(styles) {
	return styles?.animationName || "none";
}
__name$4(getAnimationName, "getAnimationName");
function getElementRef(element) {
	let getter = Object.getOwnPropertyDescriptor(element.props, "ref")?.get;
	let mayWarn = getter && "isReactWarning" in getter && getter.isReactWarning;
	if (mayWarn) return element.ref;
	getter = Object.getOwnPropertyDescriptor(element, "ref")?.get;
	mayWarn = getter && "isReactWarning" in getter && getter.isReactWarning;
	if (mayWarn) return element.props.ref;
	return element.props.ref || element.ref;
}
__name$4(getElementRef, "getElementRef");
// pi-web/web/node_modules/@radix-ui/react-id/dist/index.mjs
var __defProp$3 = Object.defineProperty;
var __name$3 = (target, value) => __defProp$3(target, "name", {
	value,
	configurable: true
});
var useReactId = React[" useId ".trim().toString()];
var count = 0;
function useIdModern(deterministicId) {
	const id = useReactId();
	return deterministicId || `radix-${id}`;
}
__name$3(useIdModern, "useIdModern");
function useIdLegacy(deterministicId) {
	const [id, setId] = React.useState(void 0);
	useLayoutEffect2(() => {
		if (!deterministicId) setId((reactId) => reactId ?? String(count++));
	}, [deterministicId]);
	return deterministicId || (id ? `radix-${id}` : "");
}
__name$3(useIdLegacy, "useIdLegacy");
var useId = typeof useReactId === "function" ? useIdModern : useIdLegacy;
// pi-web/web/node_modules/@radix-ui/react-collapsible/dist/index.mjs
var __defProp$2 = Object.defineProperty;
var __name$2 = (target, value) => __defProp$2(target, "name", {
	value,
	configurable: true
});
var COLLAPSIBLE_NAME = "Collapsible";
var [createCollapsibleContext, createCollapsibleScope] = /* @__PURE__ */ createContextScope(COLLAPSIBLE_NAME);
var [CollapsibleProvider, useCollapsibleContext] = createCollapsibleContext(COLLAPSIBLE_NAME);
var Collapsible$1 = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$2(function Collapsible2(props, forwardedRef) {
	const { __scopeCollapsible, open: openProp, defaultOpen, disabled, onOpenChange, ...collapsibleProps } = props;
	const [open, setOpen] = useControllableState({
		prop: openProp,
		defaultProp: defaultOpen ?? false,
		onChange: onOpenChange,
		caller: COLLAPSIBLE_NAME
	});
	return /* @__PURE__ */ jsx(CollapsibleProvider, {
		scope: __scopeCollapsible,
		disabled,
		contentId: useId(),
		open,
		onOpenToggle: React.useCallback(() => setOpen((prevOpen) => !prevOpen), [setOpen]),
		children: /* @__PURE__ */ jsx(Primitive.div, {
			"data-state": getState(open),
			"data-disabled": disabled ? "" : void 0,
			...collapsibleProps,
			ref: forwardedRef
		})
	});
}, "Collapsible"));
var TRIGGER_NAME = "CollapsibleTrigger";
var CollapsibleTrigger$1 = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$2(function CollapsibleTrigger2(props, forwardedRef) {
	const { __scopeCollapsible, ...triggerProps } = props;
	const context = useCollapsibleContext(TRIGGER_NAME, __scopeCollapsible);
	return /* @__PURE__ */ jsx(Primitive.button, {
		type: "button",
		"aria-controls": context.open ? context.contentId : void 0,
		"aria-expanded": context.open || false,
		"data-state": getState(context.open),
		"data-disabled": context.disabled ? "" : void 0,
		disabled: context.disabled,
		...triggerProps,
		ref: forwardedRef,
		onClick: composeEventHandlers(props.onClick, context.onOpenToggle)
	});
}, "CollapsibleTrigger"));
var CONTENT_NAME = "CollapsibleContent";
var contentDimensions = {
	"--radix-collapsible-content-height": "var(--radix-collapsible-measured-height)",
	"--radix-collapsible-content-width": "var(--radix-collapsible-measured-width)"
};
var CollapsibleContent$1 = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$2(function CollapsibleContent2(props, forwardedRef) {
	const { forceMount, ...contentProps } = props;
	const context = useCollapsibleContext(CONTENT_NAME, props.__scopeCollapsible);
	return /* @__PURE__ */ jsx(Presence, {
		present: forceMount || context.open,
		children: ({ present }) => /* @__PURE__ */ jsx(CollapsibleContentImpl, {
			...contentProps,
			ref: forwardedRef,
			present
		})
	});
}, "CollapsibleContent"));
var CollapsibleContentImpl = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$2(function CollapsibleContentImpl2(props, forwardedRef) {
	const { __scopeCollapsible, present, children, ...contentProps } = props;
	const context = useCollapsibleContext(CONTENT_NAME, __scopeCollapsible);
	const [isPresent, setIsPresent] = React.useState(present);
	const ref = React.useRef(null);
	const composedRefs = useComposedRefs(forwardedRef, ref);
	const heightRef = React.useRef(void 0);
	const height = heightRef.current;
	const widthRef = React.useRef(void 0);
	const width = widthRef.current;
	const isOpen = context.open || isPresent;
	const isMountAnimationPreventedRef = React.useRef(isOpen);
	const originalStylesRef = React.useRef(void 0);
	const hasExitPlayedRef = React.useRef(false);
	React.useEffect(() => {
		const rAF = requestAnimationFrame(() => isMountAnimationPreventedRef.current = false);
		return () => {
			cancelAnimationFrame(rAF);
			isMountAnimationPreventedRef.current = true;
		};
	}, []);
	useLayoutEffect2(() => {
		const node = ref.current;
		if (node) {
			hasExitPlayedRef.current = !present && heightRef.current !== void 0 && getRunningAnimations(node).every((animation) => animation.currentTime);
			originalStylesRef.current = originalStylesRef.current || {
				transitionDuration: node.style.transitionDuration,
				animationName: node.style.animationName
			};
			node.style.transitionDuration = "0s";
			node.style.animationName = "none";
			const { style } = node;
			const defaults = heightRef.current === void 0 ? Object.entries(contentDimensions).filter(([property, value]) => style.getPropertyValue(property) === value) : [];
			for (const [property] of defaults) style.removeProperty(property);
			const rect = node.getBoundingClientRect();
			heightRef.current = rect.height;
			widthRef.current = rect.width;
			style.setProperty("--radix-collapsible-measured-height", `${rect.height}px`);
			style.setProperty("--radix-collapsible-measured-width", `${rect.width}px`);
			for (const [property, value] of defaults) style.setProperty(property, value);
			if (!isMountAnimationPreventedRef.current) {
				node.style.transitionDuration = originalStylesRef.current.transitionDuration;
				node.style.animationName = originalStylesRef.current.animationName;
			}
		}
	}, [context.open, present]);
	useLayoutEffect2(() => {
		if (ref.current && isPresent !== present) setIsPresent(present);
	}, [isPresent, present]);
	useLayoutEffect2(() => {
		if (!isOpen && hasExitPlayedRef.current) {
			for (const animation of getRunningAnimations(ref.current)) if (Number.isFinite(animation.effect?.getComputedTiming().endTime)) animation.finish();
		}
	}, [isOpen]);
	return /* @__PURE__ */ jsx(Primitive.div, {
		"data-state": getState(context.open),
		"data-disabled": context.disabled ? "" : void 0,
		id: context.contentId,
		hidden: !isOpen,
		...contentProps,
		ref: composedRefs,
		style: {
			...contentDimensions,
			[`--radix-collapsible-measured-height`]: height !== void 0 ? `${height}px` : void 0,
			[`--radix-collapsible-measured-width`]: width !== void 0 ? `${width}px` : void 0,
			...props.style
		},
		children: isOpen && children
	});
}, "CollapsibleContentImpl"));
function getState(open) {
	return open ? "open" : "closed";
}
__name$2(getState, "getState");
function getRunningAnimations(node) {
	return (node?.getAnimations?.() ?? []).filter((animation) => "animationName" in animation && animation.playState === "running");
}
__name$2(getRunningAnimations, "getRunningAnimations");
// pi-web/web/node_modules/@radix-ui/react-progress/dist/index.mjs
var __defProp$1 = Object.defineProperty;
var __name$1 = (target, value) => __defProp$1(target, "name", {
	value,
	configurable: true
});
var PROGRESS_NAME = "Progress";
var DEFAULT_MAX = 100;
var [createProgressContext, createProgressScope] = /* @__PURE__ */ createContextScope(PROGRESS_NAME);
var [ProgressProvider, useProgressContext] = createProgressContext(PROGRESS_NAME);
var Progress$1 = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$1(function Progress2(props, forwardedRef) {
	const { __scopeProgress, value: valueProp = null, max: maxProp, getValueLabel = defaultGetValueLabel, ...progressProps } = props;
	if ((maxProp || maxProp === 0) && !isValidMaxNumber(maxProp)) console.error(getInvalidMaxError(`${maxProp}`, "Progress"));
	const max = isValidMaxNumber(maxProp) ? maxProp : DEFAULT_MAX;
	if (valueProp !== null && !isValidValueNumber(valueProp, max)) console.error(getInvalidValueError(`${valueProp}`, "Progress"));
	const value = isValidValueNumber(valueProp, max) ? valueProp : null;
	const valueLabel = isNumber(value) ? getValueLabel(value, max) : void 0;
	return /* @__PURE__ */ jsx(ProgressProvider, {
		scope: __scopeProgress,
		value,
		max,
		children: /* @__PURE__ */ jsx(Primitive.div, {
			"aria-valuemax": max,
			"aria-valuemin": 0,
			"aria-valuenow": isNumber(value) ? value : void 0,
			"aria-valuetext": valueLabel,
			role: "progressbar",
			"data-state": getProgressState(value, max),
			"data-value": value ?? void 0,
			"data-max": max,
			...progressProps,
			ref: forwardedRef
		})
	});
}, "Progress"));
var INDICATOR_NAME = "ProgressIndicator";
var ProgressIndicator = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$1(function ProgressIndicator2(props, forwardedRef) {
	const { __scopeProgress, ...indicatorProps } = props;
	const context = useProgressContext(INDICATOR_NAME, __scopeProgress);
	return /* @__PURE__ */ jsx(Primitive.div, {
		"data-state": getProgressState(context.value, context.max),
		"data-value": context.value ?? void 0,
		"data-max": context.max,
		...indicatorProps,
		ref: forwardedRef
	});
}, "ProgressIndicator"));
function defaultGetValueLabel(value, max) {
	return `${Math.round(value / max * 100)}%`;
}
__name$1(defaultGetValueLabel, "defaultGetValueLabel");
function getProgressState(value, maxValue) {
	return value == null ? "indeterminate" : value === maxValue ? "complete" : "loading";
}
__name$1(getProgressState, "getProgressState");
function isNumber(value) {
	return typeof value === "number";
}
__name$1(isNumber, "isNumber");
function isValidMaxNumber(max) {
	return isNumber(max) && !isNaN(max) && max > 0;
}
__name$1(isValidMaxNumber, "isValidMaxNumber");
function isValidValueNumber(value, max) {
	return isNumber(value) && !isNaN(value) && value <= max && value >= 0;
}
__name$1(isValidValueNumber, "isValidValueNumber");
function getInvalidMaxError(propValue, componentName) {
	return `Invalid prop \`max\` of value \`${propValue}\` supplied to \`${componentName}\`. Only numbers greater than 0 are valid max values. Defaulting to \`${DEFAULT_MAX}\`.`;
}
__name$1(getInvalidMaxError, "getInvalidMaxError");
function getInvalidValueError(propValue, componentName) {
	return `Invalid prop \`value\` of value \`${propValue}\` supplied to \`${componentName}\`. The \`value\` prop must be:
  - a positive number
  - less than the value passed to \`max\` (or ${DEFAULT_MAX} if no \`max\` prop is set)
  - \`null\` or \`undefined\` if the progress is indeterminate.

Defaulting to \`null\`.`;
}
__name$1(getInvalidValueError, "getInvalidValueError");
// pi-web/web/node_modules/@radix-ui/react-separator/dist/index.mjs
var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", {
	value,
	configurable: true
});
var Orientation = {
	Horizontal: "horizontal",
	Vertical: "vertical"
};
var DEFAULT_ORIENTATION = Orientation.Horizontal;
var ORIENTATIONS = Object.values(Orientation);
var Separator$1 = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name(function Separator2(props, forwardedRef) {
	const { decorative, orientation: orientationProp = DEFAULT_ORIENTATION, ...domProps } = props;
	const orientation = isValidOrientation(orientationProp) ? orientationProp : DEFAULT_ORIENTATION;
	const ariaOrientation = orientation === Orientation.Vertical ? orientation : void 0;
	const semanticProps = decorative ? { role: "none" } : {
		"aria-orientation": ariaOrientation,
		role: "separator"
	};
	return /* @__PURE__ */ jsx(Primitive.div, {
		"data-orientation": orientation,
		...semanticProps,
		...domProps,
		ref: forwardedRef
	});
}, "Separator"));
function isValidOrientation(orientation) {
	return ORIENTATIONS.includes(orientation);
}
__name(isValidOrientation, "isValidOrientation");
// pi-web/web/src/components/ui/badge.tsx
const badgeVariants = cva("group/badge inline-flex h-5 w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-full border border-transparent px-2 py-0.5 text-[0.625rem] font-medium whitespace-nowrap transition-all focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&>svg]:pointer-events-none [&>svg]:size-2.5!", {
	variants: { variant: {
		default: "bg-primary text-primary-foreground [a]:hover:bg-primary/80",
		secondary: "bg-secondary text-secondary-foreground [a]:hover:bg-secondary/80",
		destructive: "bg-destructive/10 text-destructive focus-visible:ring-destructive/20 dark:bg-destructive/20 dark:focus-visible:ring-destructive/40 [a]:hover:bg-destructive/20",
		outline: "border-border bg-input/20 text-foreground dark:bg-input/30 [a]:hover:bg-muted [a]:hover:text-muted-foreground",
		ghost: "hover:bg-muted hover:text-muted-foreground dark:hover:bg-muted/50",
		link: "text-primary underline-offset-4 hover:underline"
	} },
	defaultVariants: { variant: "default" }
});
function Badge({ className, variant = "default", asChild = false, ...props }) {
	return /* @__PURE__ */ jsx(asChild ? Slot : "span", {
		"data-slot": "badge",
		"data-variant": variant,
		className: cn(badgeVariants({ variant }), className),
		...props
	});
}
// pi-web/web/src/components/ui/button.tsx
const buttonVariants = cva("group/button inline-flex shrink-0 items-center justify-center rounded-md border border-transparent bg-clip-padding text-xs/relaxed font-medium whitespace-nowrap transition-all outline-none select-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 active:not-aria-[haspopup]:translate-y-px disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-2 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4", {
	variants: {
		variant: {
			default: "bg-primary text-primary-foreground hover:bg-primary/80",
			outline: "border-border hover:bg-input/50 hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:bg-input/30",
			secondary: "bg-secondary text-secondary-foreground hover:bg-[color-mix(in_oklch,var(--secondary),var(--foreground)_5%)] aria-expanded:bg-secondary aria-expanded:text-secondary-foreground",
			ghost: "hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:hover:bg-muted/50",
			destructive: "bg-destructive/10 text-destructive hover:bg-destructive/20 focus-visible:border-destructive/40 focus-visible:ring-destructive/20 dark:bg-destructive/20 dark:hover:bg-destructive/30 dark:focus-visible:ring-destructive/40",
			link: "text-primary underline-offset-4 hover:underline"
		},
		size: {
			default: "h-7 gap-1 px-2 text-xs/relaxed has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3.5",
			xs: "h-5 gap-1 rounded-sm px-2 text-[0.625rem] has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-2.5",
			sm: "h-6 gap-1 px-2 text-xs/relaxed has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3",
			lg: "h-8 gap-1 px-2.5 text-xs/relaxed has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2 [&_svg:not([class*='size-'])]:size-4",
			icon: "size-7 [&_svg:not([class*='size-'])]:size-3.5",
			"icon-xs": "size-5 rounded-sm [&_svg:not([class*='size-'])]:size-2.5",
			"icon-sm": "size-6 [&_svg:not([class*='size-'])]:size-3",
			"icon-lg": "size-8 [&_svg:not([class*='size-'])]:size-4"
		}
	},
	defaultVariants: {
		variant: "default",
		size: "default"
	}
});
function Button({ className, variant = "default", size = "default", asChild = false, ...props }) {
	return /* @__PURE__ */ jsx(asChild ? Slot : "button", {
		"data-slot": "button",
		"data-variant": variant,
		"data-size": size,
		className: cn(buttonVariants({
			variant,
			size,
			className
		})),
		...props
	});
}
// pi-web/web/src/components/ui/card.tsx
function Card({ className, size = "default", ...props }) {
	return /* @__PURE__ */ jsx("div", {
		"data-slot": "card",
		"data-size": size,
		className: cn("group/card flex flex-col gap-(--card-spacing) overflow-hidden rounded-lg bg-card py-(--card-spacing) text-xs/relaxed text-card-foreground ring-1 ring-foreground/10 [--card-spacing:--spacing(4)] has-[>img:first-child]:pt-0 data-[size=sm]:[--card-spacing:--spacing(3)] *:[img:first-child]:rounded-t-lg *:[img:last-child]:rounded-b-lg", className),
		...props
	});
}
// pi-web/web/src/components/ui/collapsible.tsx
function Collapsible({ ...props }) {
	return /* @__PURE__ */ jsx(Collapsible$1, {
		"data-slot": "collapsible",
		...props
	});
}
function CollapsibleTrigger({ ...props }) {
	return /* @__PURE__ */ jsx(CollapsibleTrigger$1, {
		"data-slot": "collapsible-trigger",
		...props
	});
}
function CollapsibleContent({ ...props }) {
	return /* @__PURE__ */ jsx(CollapsibleContent$1, {
		"data-slot": "collapsible-content",
		...props
	});
}
// pi-web/web/src/components/ui/empty.tsx
function Empty({ className, ...props }) {
	return /* @__PURE__ */ jsx("div", {
		"data-slot": "empty",
		className: cn("flex w-full min-w-0 flex-1 flex-col items-center justify-center gap-4 rounded-xl border-dashed p-6 text-center text-balance", className),
		...props
	});
}
function EmptyDescription({ className, ...props }) {
	return /* @__PURE__ */ jsx("div", {
		"data-slot": "empty-description",
		className: cn("text-xs/relaxed text-muted-foreground [&>a]:underline [&>a]:underline-offset-4 [&>a:hover]:text-primary", className),
		...props
	});
}
// pi-web/web/src/components/ui/progress.tsx
function Progress({ className, value, ...props }) {
	return /* @__PURE__ */ jsx(Progress$1, {
		"data-slot": "progress",
		className: cn("relative flex h-1 w-full items-center overflow-x-hidden rounded-md bg-muted", className),
		...props,
		children: /* @__PURE__ */ jsx(ProgressIndicator, {
			"data-slot": "progress-indicator",
			className: "size-full flex-1 bg-primary transition-all",
			style: { transform: `translateX(-${100 - (value || 0)}%)` }
		})
	});
}
// pi-web/web/src/components/ui/separator.tsx
function Separator({ className, orientation = "horizontal", decorative = true, ...props }) {
	return /* @__PURE__ */ jsx(Separator$1, {
		"data-slot": "separator",
		decorative,
		orientation,
		className: cn("shrink-0 bg-border data-horizontal:h-px data-horizontal:w-full data-vertical:w-px data-vertical:self-stretch", className),
		...props
	});
}
// \0pi-web-plugin-css:/home/sang/.pi/agent/extensions/pi-panel/pi-web/web.css?plugin-css
var web_default = "/*! tailwindcss v4.3.5 | MIT License | https://tailwindcss.com */\n@layer properties{@supports (((-webkit-hyphens:none)) and (not (margin-trim:block))) or ((-moz-orient:inline) and (not (color:rgb(from red r g b)))){:root,:host{--shimmer-angle:20deg}*,:before,:after,::backdrop{--tw-rotate-x:initial;--tw-rotate-y:initial;--tw-rotate-z:initial;--tw-skew-x:initial;--tw-skew-y:initial;--tw-border-style:solid;--tw-leading:initial;--tw-font-weight:initial;--tw-tracking:initial;--tw-ordinal:initial;--tw-slashed-zero:initial;--tw-numeric-figure:initial;--tw-numeric-spacing:initial;--tw-numeric-fraction:initial;--tw-shadow:0 0 #0000;--tw-shadow-color:initial;--tw-shadow-alpha:100%;--tw-inset-shadow:0 0 #0000;--tw-inset-shadow-color:initial;--tw-inset-shadow-alpha:100%;--tw-ring-color:initial;--tw-ring-shadow:0 0 #0000;--tw-inset-ring-color:initial;--tw-inset-ring-shadow:0 0 #0000;--tw-ring-inset:initial;--tw-ring-offset-width:0px;--tw-ring-offset-color:#fff;--tw-ring-offset-shadow:0 0 #0000;--tw-outline-style:solid;--tw-translate-x:0;--tw-translate-y:0;--tw-translate-z:0;--tw-animation-delay:0s;--tw-animation-direction:normal;--tw-animation-duration:initial;--tw-animation-fill-mode:none;--tw-animation-iteration-count:1;--tw-enter-blur:initial;--tw-enter-opacity:1;--tw-enter-rotate:0deg;--tw-enter-scale:1;--tw-enter-translate-x:0;--tw-enter-translate-y:0;--tw-exit-blur:initial;--tw-exit-opacity:1;--tw-exit-rotate:0deg;--tw-exit-scale:1;--tw-exit-translate-x:0;--tw-exit-translate-y:0;--scroll-fade-t:0px;--scroll-fade-b:0px;--scroll-fade-s:0px;--scroll-fade-e:0px;--scroll-fade-mask:initial;--shimmer-image:initial;--shimmer-text-fill:initial}}}@layer theme{:root,:host{--spacing:.25rem;--container-sm:24rem;--text-xs:.75rem;--text-xs--line-height:calc(1 / .75);--text-sm:.875rem;--text-sm--line-height:calc(1.25 / .875);--font-weight-normal:400;--font-weight-medium:500;--font-weight-semibold:600;--tracking-tight:-.025em;--leading-relaxed:1.625;--radius-sm:calc(var(--radius) * .6);--default-transition-duration:.15s;--default-transition-timing-function:cubic-bezier(.4, 0, .2, 1);--default-font-family:var(--sans);--default-mono-font-family:var(--mono)}}@layer base{*,:after,:before,::backdrop{box-sizing:border-box;border:0 solid;margin:0;padding:0}::file-selector-button{box-sizing:border-box;border:0 solid;margin:0;padding:0}html,:host{-webkit-text-size-adjust:100%;tab-size:4;line-height:1.5;font-family:var(--default-font-family,-apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, \"Helvetica Neue\", \"Noto Sans\", Arial, sans-serif, \"Apple Color Emoji\", \"Segoe UI Emoji\", \"Segoe UI Symbol\", \"Noto Color Emoji\");font-feature-settings:var(--default-font-feature-settings,normal);font-variation-settings:var(--default-font-variation-settings,normal);-webkit-tap-highlight-color:transparent}hr{height:0;color:inherit;border-top-width:1px}abbr:where([title]){-webkit-text-decoration:underline dotted;text-decoration:underline dotted}h1,h2,h3,h4,h5,h6{font-size:inherit;font-weight:inherit}a{color:inherit;-webkit-text-decoration:inherit;-webkit-text-decoration:inherit;-webkit-text-decoration:inherit;text-decoration:inherit}b,strong{font-weight:bolder}code,kbd,samp,pre{font-family:var(--default-mono-font-family,ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, \"Liberation Mono\", \"Courier New\", monospace);font-feature-settings:var(--default-mono-font-feature-settings,normal);font-variation-settings:var(--default-mono-font-variation-settings,normal);font-size:1em}small{font-size:80%}sub,sup{vertical-align:baseline;font-size:75%;line-height:0;position:relative}sub{bottom:-.25em}sup{top:-.5em}table{text-indent:0;border-color:inherit;border-collapse:collapse}:-moz-focusring:where(:not(iframe)){outline:auto}progress{vertical-align:baseline}summary{display:list-item}ol,ul,menu{list-style:none}img,svg,video,canvas,audio,iframe,embed,object{vertical-align:middle;display:block}img,video{max-width:100%;height:auto}button,input,select,optgroup,textarea{font:inherit;font-feature-settings:inherit;font-variation-settings:inherit;letter-spacing:inherit;color:inherit;opacity:1;background-color:#0000;border-radius:0}::file-selector-button{font:inherit;font-feature-settings:inherit;font-variation-settings:inherit;letter-spacing:inherit;color:inherit;opacity:1;background-color:#0000;border-radius:0}:where(select:is([multiple],[size])) optgroup{font-weight:bolder}:where(select:is([multiple],[size])) optgroup option{padding-inline-start:20px}::file-selector-button{margin-inline-end:4px}::placeholder{opacity:1}@supports (not ((-webkit-appearance:-apple-pay-button))) or (contain-intrinsic-size:1px){::placeholder{color:currentColor}@supports (color:color-mix(in lab, red, red)){::placeholder{color:color-mix(in oklab, currentcolor 50%, transparent)}}}textarea{resize:vertical}::-webkit-search-decoration{-webkit-appearance:none}::-webkit-date-and-time-value{min-height:1lh;text-align:inherit}::-webkit-datetime-edit{display:inline-flex}::-webkit-datetime-edit-fields-wrapper{padding:0}::-webkit-datetime-edit{padding-block:0}::-webkit-datetime-edit-year-field{padding-block:0}::-webkit-datetime-edit-month-field{padding-block:0}::-webkit-datetime-edit-day-field{padding-block:0}::-webkit-datetime-edit-hour-field{padding-block:0}::-webkit-datetime-edit-minute-field{padding-block:0}::-webkit-datetime-edit-second-field{padding-block:0}::-webkit-datetime-edit-millisecond-field{padding-block:0}::-webkit-datetime-edit-meridiem-field{padding-block:0}::-webkit-calendar-picker-indicator{line-height:1}:-moz-ui-invalid{box-shadow:none}button,input:where([type=button],[type=reset],[type=submit]){appearance:button}::file-selector-button{appearance:button}::-webkit-inner-spin-button{height:auto}::-webkit-outer-spin-button{height:auto}[hidden]:where(:not([hidden=until-found])){display:none!important}}@layer components;@layer utilities{.\\@container\\/card-header{container:card-header/inline-size}.visible{visibility:visible}.sr-only{clip-path:inset(50%);white-space:nowrap;border-width:0;width:1px;height:1px;margin:-1px;padding:0;position:absolute;overflow:hidden}.relative{position:relative}.col-start-2{grid-column-start:2}.row-span-2{grid-row:span 2/span 2}.row-start-1{grid-row-start:1}.mx-0\\.5{margin-inline:calc(var(--spacing) * .5)}.my-\\[3px\\]{margin-block:3px}.mt-0\\.5{margin-top:calc(var(--spacing) * .5)}.mt-\\[3px\\]{margin-top:3px}.mr-px{margin-right:1px}.mb-2{margin-bottom:calc(var(--spacing) * 2)}.ml-1{margin-left:var(--spacing)}.ml-auto{margin-left:auto}.block{display:block}.flex{display:flex}.grid{display:grid}.inline{display:inline}.inline-flex{display:inline-flex}.size-1\\.5{width:calc(var(--spacing) * 1.5);height:calc(var(--spacing) * 1.5)}.size-3{width:calc(var(--spacing) * 3);height:calc(var(--spacing) * 3)}.size-5{width:calc(var(--spacing) * 5);height:calc(var(--spacing) * 5)}.size-6{width:calc(var(--spacing) * 6);height:calc(var(--spacing) * 6)}.size-7{width:calc(var(--spacing) * 7);height:calc(var(--spacing) * 7)}.size-8{width:calc(var(--spacing) * 8);height:calc(var(--spacing) * 8)}.size-\\[5px\\]{width:5px;height:5px}.size-\\[7px\\]{width:7px;height:7px}.size-\\[9px\\]{width:9px;height:9px}.size-\\[11px\\]{width:11px;height:11px}.size-\\[18px\\]{width:18px;height:18px}.size-full{width:100%;height:100%}.h-1{height:var(--spacing)}.h-5{height:calc(var(--spacing) * 5)}.h-6{height:calc(var(--spacing) * 6)}.h-7{height:calc(var(--spacing) * 7)}.h-8{height:calc(var(--spacing) * 8)}.h-\\[5px\\]{height:5px}.h-\\[18px\\]{height:18px}.h-auto{height:auto}.min-h-0{min-height:0}.min-h-5{min-height:calc(var(--spacing) * 5)}.w-\\[52px\\]{width:52px}.w-fit{width:fit-content}.w-full{width:100%}.max-w-full{max-width:100%}.max-w-sm{max-width:var(--container-sm)}.min-w-0{min-width:0}.min-w-11{min-width:calc(var(--spacing) * 11)}.min-w-\\[18px\\]{min-width:18px}.flex-1{flex:1}.flex-\\[0_1_auto\\]{flex:0 auto}.flex-none{flex:none}.shrink{flex-shrink:1}.shrink-0{flex-shrink:0}.basis-0{flex-basis:0}.rotate-90{rotate:90deg}.transform{transform:var(--tw-rotate-x, ) var(--tw-rotate-y, ) var(--tw-rotate-z, ) var(--tw-skew-x, ) var(--tw-skew-y, )}.animate-\\[pi-panel-pulse_1\\.2s_ease-in-out_infinite\\]{animation:1.2s ease-in-out infinite pi-panel-pulse}.animate-\\[pi-panel-spin_0\\.8s_linear_infinite\\]{animation:.8s linear infinite pi-panel-spin}.animate-\\[pi-panel-spin_1\\.2s_linear_infinite\\]{animation:1.2s linear infinite pi-panel-spin}.cursor-pointer{cursor:pointer}.auto-rows-min{grid-auto-rows:min-content}.flex-col{flex-direction:column}.flex-nowrap{flex-wrap:nowrap}.items-center{align-items:center}.items-start{align-items:flex-start}.justify-center{justify-content:center}.justify-end{justify-content:flex-end}.justify-start{justify-content:flex-start}.gap-\\(--card-spacing\\){gap:var(--card-spacing)}.gap-0{gap:0}.gap-0\\.5{gap:calc(var(--spacing) * .5)}.gap-1{gap:var(--spacing)}.gap-1\\.5{gap:calc(var(--spacing) * 1.5)}.gap-2{gap:calc(var(--spacing) * 2)}.gap-4{gap:calc(var(--spacing) * 4)}.gap-\\[3px\\]{gap:3px}.gap-\\[5px\\]{gap:5px}.gap-px{gap:1px}.gap-x-\\[3px\\]{column-gap:3px}.gap-y-px{row-gap:1px}.self-start{align-self:flex-start}.justify-self-end{justify-self:flex-end}.truncate{text-overflow:ellipsis;white-space:nowrap;overflow:hidden}.overflow-hidden{overflow:hidden}.overflow-visible{overflow:visible}.overflow-x-hidden{overflow-x:hidden}.overflow-y-auto{overflow-y:auto}.rounded{border-radius:.25rem}.rounded-\\[4px\\]{border-radius:4px}.rounded-full{border-radius:2147483647px}.rounded-lg{border-radius:var(--radius)}.rounded-md{border-radius:calc(var(--radius) * .8)}.rounded-sm{border-radius:calc(var(--radius) * .6)}.rounded-xl{border-radius:calc(var(--radius) * 1.4)}.rounded-t-lg{border-top-left-radius:var(--radius);border-top-right-radius:var(--radius)}.rounded-b-lg{border-bottom-right-radius:var(--radius);border-bottom-left-radius:var(--radius)}.border{border-style:var(--tw-border-style);border-width:1px}.border-0{border-style:var(--tw-border-style);border-width:0}.border-\\[1\\.5px\\]{border-style:var(--tw-border-style);border-width:1.5px}.border-t{border-top-style:var(--tw-border-style);border-top-width:1px}.border-b{border-bottom-style:var(--tw-border-style);border-bottom-width:1px}.border-l{border-left-style:var(--tw-border-style);border-left-width:1px}.border-dashed{--tw-border-style:dashed;border-style:dashed}.border-solid{--tw-border-style:solid;border-style:solid}.border-\\[var\\(--blue\\)\\]{border-color:var(--blue)}.border-\\[var\\(--purple\\)\\]{border-color:var(--purple)}.border-border{border-color:var(--border)}.border-transparent{border-color:#0000}.border-t-transparent{border-top-color:#0000}.bg-\\[color-mix\\(in_srgb\\,currentColor_13\\%\\,transparent\\)\\]{background-color:currentColor}@supports (color:color-mix(in lab, red, red)){.bg-\\[color-mix\\(in_srgb\\,currentColor_13\\%\\,transparent\\)\\]{background-color:color-mix(in srgb,currentColor 13%,transparent)}}.bg-\\[color-mix\\(in_srgb\\,var\\(--bg-active\\)_65\\%\\,transparent\\)\\]{background-color:var(--bg-active)}@supports (color:color-mix(in lab, red, red)){.bg-\\[color-mix\\(in_srgb\\,var\\(--bg-active\\)_65\\%\\,transparent\\)\\]{background-color:color-mix(in srgb,var(--bg-active) 65%,transparent)}}.bg-\\[var\\(--bg-active\\)\\]{background-color:var(--bg-active)}.bg-\\[var\\(--blue\\)\\]{background-color:var(--blue)}.bg-border{background-color:var(--border)}.bg-card{background-color:var(--bg-elev)}.bg-current{background-color:currentColor}.bg-destructive,.bg-destructive\\/10{background-color:var(--red)}@supports (color:color-mix(in lab, red, red)){.bg-destructive\\/10{background-color:color-mix(in oklab, var(--red) 10%, transparent)}}.bg-faint{background-color:var(--text-faint)}.bg-input\\/20{background-color:var(--border-strong)}@supports (color:color-mix(in lab, red, red)){.bg-input\\/20{background-color:color-mix(in oklab, var(--border-strong) 20%, transparent)}}.bg-muted{background-color:var(--bg-elev-2)}.bg-primary{background-color:var(--accent)}.bg-primary-soft{background-color:var(--accent-soft)}.bg-secondary{background-color:var(--bg-elev-2)}.bg-transparent{background-color:#0000}.bg-warning{background-color:var(--amber)}.bg-clip-padding{background-clip:padding-box}.p-3{padding:calc(var(--spacing) * 3)}.p-6{padding:calc(var(--spacing) * 6)}.px-\\(--card-spacing\\){padding-inline:var(--card-spacing)}.px-0\\.5{padding-inline:calc(var(--spacing) * .5)}.px-1\\.5{padding-inline:calc(var(--spacing) * 1.5)}.px-2{padding-inline:calc(var(--spacing) * 2)}.px-2\\.5{padding-inline:calc(var(--spacing) * 2.5)}.px-\\[3px\\]{padding-inline:3px}.px-\\[5px\\]{padding-inline:5px}.px-px{padding-inline:1px}.py-\\(--card-spacing\\){padding-block:var(--card-spacing)}.py-0{padding-block:0}.py-0\\.5{padding-block:calc(var(--spacing) * .5)}.py-\\[7px\\]{padding-block:7px}.py-px{padding-block:1px}.pt-0\\.5{padding-top:calc(var(--spacing) * .5)}.pt-1{padding-top:var(--spacing)}.pt-1\\!{padding-top:var(--spacing)!important}.pb-\\[5px\\]\\!{padding-bottom:5px!important}.pb-\\[7px\\]{padding-bottom:7px}.pl-1\\.5{padding-left:calc(var(--spacing) * 1.5)}.pl-\\[11px\\]{padding-left:11px}.text-center{text-align:center}.text-left{text-align:left}.font-heading{font-family:var(--sans)}.font-mono{font-family:var(--mono)}.font-sans{font-family:var(--sans)}.text-sm{font-size:var(--text-sm);line-height:var(--tw-leading,var(--text-sm--line-height))}.text-xs{font-size:var(--text-xs);line-height:var(--tw-leading,var(--text-xs--line-height))}.text-xs\\/relaxed{font-size:var(--text-xs);line-height:var(--leading-relaxed)}.text-\\[0\\.625rem\\]{font-size:.625rem}.text-\\[9\\.5px\\]{font-size:9.5px}.text-\\[10\\.5px\\]{font-size:10.5px}.text-\\[10px\\]{font-size:10px}.text-\\[11\\.5px\\]{font-size:11.5px}.text-\\[11px\\]{font-size:11px}.leading-\\[1\\.5\\]{--tw-leading:1.5;line-height:1.5}.leading-\\[1\\.45\\]{--tw-leading:1.45;line-height:1.45}.leading-\\[1\\.55\\]{--tw-leading:1.55;line-height:1.55}.font-medium{--tw-font-weight:var(--font-weight-medium);font-weight:var(--font-weight-medium)}.font-normal{--tw-font-weight:var(--font-weight-normal);font-weight:var(--font-weight-normal)}.font-semibold{--tw-font-weight:var(--font-weight-semibold);font-weight:var(--font-weight-semibold)}.tracking-\\[-0\\.02em\\]{--tw-tracking:-.02em;letter-spacing:-.02em}.tracking-\\[0\\.01em\\]{--tw-tracking:.01em;letter-spacing:.01em}.tracking-\\[0\\.02em\\]{--tw-tracking:.02em;letter-spacing:.02em}.tracking-\\[0\\.03em\\]{--tw-tracking:.03em;letter-spacing:.03em}.tracking-\\[0\\.04em\\]{--tw-tracking:.04em;letter-spacing:.04em}.tracking-tight{--tw-tracking:var(--tracking-tight);letter-spacing:var(--tracking-tight)}.text-balance{text-wrap:balance}.text-ellipsis{text-overflow:ellipsis}.whitespace-nowrap{white-space:nowrap}.text-\\[var\\(--purple\\)\\]{color:var(--purple)}.text-card-foreground{color:var(--text)}.text-current{color:currentColor}.text-destructive{color:var(--red)}.text-faint{color:var(--text-faint)}.text-foreground{color:var(--text)}.text-muted-foreground{color:var(--text-dim)}.text-primary{color:var(--accent)}.text-primary-foreground{color:var(--accent-contrast)}.text-secondary-foreground{color:var(--text)}.text-warning{color:var(--amber)}.uppercase{text-transform:uppercase}.italic{font-style:italic}.tabular-nums{--tw-numeric-spacing:tabular-nums;font-variant-numeric:var(--tw-ordinal, ) var(--tw-slashed-zero, ) var(--tw-numeric-figure, ) var(--tw-numeric-spacing, ) var(--tw-numeric-fraction, )}.underline-offset-4{text-underline-offset:4px}.opacity-55{opacity:.55}.opacity-65{opacity:.65}.opacity-72{opacity:.72}.shadow{--tw-shadow:0 1px 3px 0 var(--tw-shadow-color,#0000001a), 0 1px 2px -1px var(--tw-shadow-color,#0000001a);box-shadow:var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)}.ring{--tw-ring-shadow:var(--tw-ring-inset, ) 0 0 0 calc(1px + var(--tw-ring-offset-width)) var(--tw-ring-color,currentcolor);box-shadow:var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)}.ring-0{--tw-ring-shadow:var(--tw-ring-inset, ) 0 0 0 calc(0px + var(--tw-ring-offset-width)) var(--tw-ring-color,currentcolor);box-shadow:var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)}.ring-1{--tw-ring-shadow:var(--tw-ring-inset, ) 0 0 0 calc(1px + var(--tw-ring-offset-width)) var(--tw-ring-color,currentcolor);box-shadow:var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)}.ring-foreground\\/10{--tw-ring-color:var(--text)}@supports (color:color-mix(in lab, red, red)){.ring-foreground\\/10{--tw-ring-color:color-mix(in oklab, var(--text) 10%, transparent)}}.ring-primary-border{--tw-ring-color:var(--accent-border)}.outline{outline-style:var(--tw-outline-style);outline-width:1px}.transition{transition-property:color,background-color,border-color,outline-color,text-decoration-color,fill,stroke,--tw-gradient-from,--tw-gradient-via,--tw-gradient-to,opacity,box-shadow,transform,translate,scale,rotate,filter,-webkit-backdrop-filter,backdrop-filter,display,content-visibility,overlay,pointer-events;transition-timing-function:var(--tw-ease,var(--default-transition-timing-function));transition-duration:var(--tw-duration,var(--default-transition-duration))}.transition-all{transition-property:all;transition-timing-function:var(--tw-ease,var(--default-transition-timing-function));transition-duration:var(--tw-duration,var(--default-transition-duration))}.transition-colors{transition-property:color,background-color,border-color,outline-color,text-decoration-color,fill,stroke,--tw-gradient-from,--tw-gradient-via,--tw-gradient-to;transition-timing-function:var(--tw-ease,var(--default-transition-timing-function));transition-duration:var(--tw-duration,var(--default-transition-duration))}.transition-transform{transition-property:transform,translate,scale,rotate;transition-timing-function:var(--tw-ease,var(--default-transition-timing-function));transition-duration:var(--tw-duration,var(--default-transition-duration))}.outline-none{--tw-outline-style:none;outline-style:none}.select-none{-webkit-user-select:none;user-select:none}.\\[--card-spacing\\:--spacing\\(4\\)\\]{--card-spacing:calc(var(--spacing) * 4)}.\\[direction\\:ltr\\]{direction:ltr}.\\[direction\\:rtl\\]{direction:rtl}.\\[unicode-bidi\\:isolate\\]{unicode-bidi:isolate}.running{animation-play-state:running}@media (hover:hover){.hover\\:bg-\\[color-mix\\(in_oklch\\,var\\(--secondary\\)\\,var\\(--foreground\\)_5\\%\\)\\]:hover{background-color:var(--secondary)}@supports (color:color-mix(in lab, red, red)){.hover\\:bg-\\[color-mix\\(in_oklch\\,var\\(--secondary\\)\\,var\\(--foreground\\)_5\\%\\)\\]:hover{background-color:color-mix(in oklch,var(--secondary),var(--foreground) 5%)}}.hover\\:bg-accent:hover{background-color:var(--bg-hover)}.hover\\:bg-destructive\\/20:hover{background-color:var(--red)}@supports (color:color-mix(in lab, red, red)){.hover\\:bg-destructive\\/20:hover{background-color:color-mix(in oklab, var(--red) 20%, transparent)}}.hover\\:bg-input\\/50:hover{background-color:var(--border-strong)}@supports (color:color-mix(in lab, red, red)){.hover\\:bg-input\\/50:hover{background-color:color-mix(in oklab, var(--border-strong) 50%, transparent)}}.hover\\:bg-muted:hover{background-color:var(--bg-elev-2)}.hover\\:bg-primary\\/80:hover{background-color:var(--accent)}@supports (color:color-mix(in lab, red, red)){.hover\\:bg-primary\\/80:hover{background-color:color-mix(in oklab, var(--accent) 80%, transparent)}}.hover\\:text-foreground:hover{color:var(--text)}.hover\\:text-muted-foreground:hover{color:var(--text-dim)}.hover\\:underline:hover{text-decoration-line:underline}}.focus-visible\\:border-destructive\\/40:focus-visible{border-color:var(--red)}@supports (color:color-mix(in lab, red, red)){.focus-visible\\:border-destructive\\/40:focus-visible{border-color:color-mix(in oklab, var(--red) 40%, transparent)}}.focus-visible\\:border-ring:focus-visible{border-color:var(--accent)}.focus-visible\\:ring:focus-visible{--tw-ring-shadow:var(--tw-ring-inset, ) 0 0 0 calc(1px + var(--tw-ring-offset-width)) var(--tw-ring-color,currentcolor);box-shadow:var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)}.focus-visible\\:ring-2:focus-visible{--tw-ring-shadow:var(--tw-ring-inset, ) 0 0 0 calc(2px + var(--tw-ring-offset-width)) var(--tw-ring-color,currentcolor);box-shadow:var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)}.focus-visible\\:ring-\\[3px\\]:focus-visible{--tw-ring-shadow:var(--tw-ring-inset, ) 0 0 0 calc(3px + var(--tw-ring-offset-width)) var(--tw-ring-color,currentcolor);box-shadow:var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)}.focus-visible\\:ring-destructive\\/20:focus-visible{--tw-ring-color:var(--red)}@supports (color:color-mix(in lab, red, red)){.focus-visible\\:ring-destructive\\/20:focus-visible{--tw-ring-color:color-mix(in oklab, var(--red) 20%, transparent)}}.focus-visible\\:ring-ring\\/30:focus-visible{--tw-ring-color:var(--accent)}@supports (color:color-mix(in lab, red, red)){.focus-visible\\:ring-ring\\/30:focus-visible{--tw-ring-color:color-mix(in oklab, var(--accent) 30%, transparent)}}.focus-visible\\:ring-ring\\/50:focus-visible{--tw-ring-color:var(--accent)}@supports (color:color-mix(in lab, red, red)){.focus-visible\\:ring-ring\\/50:focus-visible{--tw-ring-color:color-mix(in oklab, var(--accent) 50%, transparent)}}.focus-visible\\:outline-2:focus-visible{outline-style:var(--tw-outline-style);outline-width:2px}.focus-visible\\:outline-offset-1:focus-visible{outline-offset:1px}.focus-visible\\:outline-primary:focus-visible{outline-color:var(--accent)}.focus-visible\\:outline-solid:focus-visible{--tw-outline-style:solid;outline-style:solid}.active\\:not-aria-\\[haspopup\\]\\:translate-y-px:active:not([aria-haspopup]){--tw-translate-y:1px;translate:var(--tw-translate-x) var(--tw-translate-y)}.disabled\\:pointer-events-none:disabled{pointer-events:none}.disabled\\:opacity-50:disabled{opacity:.5}.has-data-\\[icon\\=inline-end\\]\\:pr-1\\.5:has([data-icon=inline-end]){padding-right:calc(var(--spacing) * 1.5)}.has-data-\\[icon\\=inline-end\\]\\:pr-2:has([data-icon=inline-end]){padding-right:calc(var(--spacing) * 2)}.has-data-\\[icon\\=inline-start\\]\\:pl-1\\.5:has([data-icon=inline-start]){padding-left:calc(var(--spacing) * 1.5)}.has-data-\\[icon\\=inline-start\\]\\:pl-2:has([data-icon=inline-start]){padding-left:calc(var(--spacing) * 2)}.has-data-\\[slot\\=card-action\\]\\:grid-cols-\\[1fr_auto\\]:has([data-slot=card-action]){grid-template-columns:1fr auto}.has-data-\\[slot\\=card-description\\]\\:grid-rows-\\[auto_auto\\]:has([data-slot=card-description]){grid-template-rows:auto auto}.has-\\[\\>img\\:first-child\\]\\:pt-0:has(>img:first-child){padding-top:0}.aria-expanded\\:bg-muted[aria-expanded=true],.aria-expanded\\:bg-secondary[aria-expanded=true]{background-color:var(--bg-elev-2)}.aria-expanded\\:bg-transparent[aria-expanded=true]{background-color:#0000}.aria-expanded\\:text-foreground[aria-expanded=true]{color:var(--text)}.aria-expanded\\:text-muted-foreground[aria-expanded=true]{color:var(--text-dim)}.aria-expanded\\:text-secondary-foreground[aria-expanded=true]{color:var(--text)}.aria-invalid\\:border-destructive[aria-invalid=true]{border-color:var(--red)}.aria-invalid\\:ring-2[aria-invalid=true]{--tw-ring-shadow:var(--tw-ring-inset, ) 0 0 0 calc(2px + var(--tw-ring-offset-width)) var(--tw-ring-color,currentcolor);box-shadow:var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)}.aria-invalid\\:ring-destructive\\/20[aria-invalid=true]{--tw-ring-color:var(--red)}@supports (color:color-mix(in lab, red, red)){.aria-invalid\\:ring-destructive\\/20[aria-invalid=true]{--tw-ring-color:color-mix(in oklab, var(--red) 20%, transparent)}}.data-\\[size\\=sm\\]\\:\\[--card-spacing\\:--spacing\\(3\\)\\][data-size=sm]{--card-spacing:calc(var(--spacing) * 3)}@media not all and (min-width:820px){.max-\\[820px\\]\\:size-10{width:calc(var(--spacing) * 10);height:calc(var(--spacing) * 10)}.max-\\[820px\\]\\:min-h-10{min-height:calc(var(--spacing) * 10)}.max-\\[820px\\]\\:min-h-11{min-height:calc(var(--spacing) * 11)}}.dark\\:bg-destructive\\/20:where([data-theme=dark] *,[data-theme=dark]){background-color:var(--red)}@supports (color:color-mix(in lab, red, red)){.dark\\:bg-destructive\\/20:where([data-theme=dark] *,[data-theme=dark]){background-color:color-mix(in oklab, var(--red) 20%, transparent)}}.dark\\:bg-input\\/30:where([data-theme=dark] *,[data-theme=dark]){background-color:var(--border-strong)}@supports (color:color-mix(in lab, red, red)){.dark\\:bg-input\\/30:where([data-theme=dark] *,[data-theme=dark]){background-color:color-mix(in oklab, var(--border-strong) 30%, transparent)}}@media (hover:hover){.dark\\:hover\\:bg-accent:where([data-theme=dark] *,[data-theme=dark]):hover{background-color:var(--bg-hover)}.dark\\:hover\\:bg-destructive\\/30:where([data-theme=dark] *,[data-theme=dark]):hover{background-color:var(--red)}@supports (color:color-mix(in lab, red, red)){.dark\\:hover\\:bg-destructive\\/30:where([data-theme=dark] *,[data-theme=dark]):hover{background-color:color-mix(in oklab, var(--red) 30%, transparent)}}.dark\\:hover\\:bg-muted\\/50:where([data-theme=dark] *,[data-theme=dark]):hover{background-color:var(--bg-elev-2)}@supports (color:color-mix(in lab, red, red)){.dark\\:hover\\:bg-muted\\/50:where([data-theme=dark] *,[data-theme=dark]):hover{background-color:color-mix(in oklab, var(--bg-elev-2) 50%, transparent)}}}.dark\\:focus-visible\\:ring-destructive\\/40:where([data-theme=dark] *,[data-theme=dark]):focus-visible{--tw-ring-color:var(--red)}@supports (color:color-mix(in lab, red, red)){.dark\\:focus-visible\\:ring-destructive\\/40:where([data-theme=dark] *,[data-theme=dark]):focus-visible{--tw-ring-color:color-mix(in oklab, var(--red) 40%, transparent)}}.dark\\:aria-invalid\\:border-destructive\\/50:where([data-theme=dark] *,[data-theme=dark])[aria-invalid=true]{border-color:var(--red)}@supports (color:color-mix(in lab, red, red)){.dark\\:aria-invalid\\:border-destructive\\/50:where([data-theme=dark] *,[data-theme=dark])[aria-invalid=true]{border-color:color-mix(in oklab, var(--red) 50%, transparent)}}.dark\\:aria-invalid\\:ring-destructive\\/40:where([data-theme=dark] *,[data-theme=dark])[aria-invalid=true]{--tw-ring-color:var(--red)}@supports (color:color-mix(in lab, red, red)){.dark\\:aria-invalid\\:ring-destructive\\/40:where([data-theme=dark] *,[data-theme=dark])[aria-invalid=true]{--tw-ring-color:color-mix(in oklab, var(--red) 40%, transparent)}}.data-horizontal\\:h-px:where([data-orientation=horizontal]){height:1px}.data-horizontal\\:w-full:where([data-orientation=horizontal]){width:100%}.data-vertical\\:w-px:where([data-orientation=vertical]){width:1px}.data-vertical\\:self-stretch:where([data-orientation=vertical]){align-self:stretch}.\\[\\&_\\[data-slot\\=progress-indicator\\]\\]\\:bg-\\[var\\(--ctxbar\\)\\] [data-slot=progress-indicator]{background-color:var(--ctxbar)}.\\[\\&_svg\\]\\:pointer-events-none svg{pointer-events:none}.\\[\\&_svg\\]\\:shrink-0 svg{flex-shrink:0}.\\[\\&_svg\\:not\\(\\[class\\*\\=\\'size-\\'\\]\\)\\]\\:size-2\\.5 svg:not([class*=size-]){width:calc(var(--spacing) * 2.5);height:calc(var(--spacing) * 2.5)}.\\[\\&_svg\\:not\\(\\[class\\*\\=\\'size-\\'\\]\\)\\]\\:size-3 svg:not([class*=size-]){width:calc(var(--spacing) * 3);height:calc(var(--spacing) * 3)}.\\[\\&_svg\\:not\\(\\[class\\*\\=\\'size-\\'\\]\\)\\]\\:size-3\\.5 svg:not([class*=size-]){width:calc(var(--spacing) * 3.5);height:calc(var(--spacing) * 3.5)}.\\[\\&_svg\\:not\\(\\[class\\*\\=\\'size-\\'\\]\\)\\]\\:size-4 svg:not([class*=size-]){width:calc(var(--spacing) * 4);height:calc(var(--spacing) * 4)}.\\[\\.border-b\\]\\:pb-\\(--card-spacing\\).border-b{padding-bottom:var(--card-spacing)}.\\[\\.border-t\\]\\:pt-\\(--card-spacing\\).border-t{padding-top:var(--card-spacing)}@media (hover:hover){.\\[a\\]\\:hover\\:bg-destructive\\/20:is(a):hover{background-color:var(--red)}@supports (color:color-mix(in lab, red, red)){.\\[a\\]\\:hover\\:bg-destructive\\/20:is(a):hover{background-color:color-mix(in oklab, var(--red) 20%, transparent)}}.\\[a\\]\\:hover\\:bg-muted:is(a):hover{background-color:var(--bg-elev-2)}.\\[a\\]\\:hover\\:bg-primary\\/80:is(a):hover{background-color:var(--accent)}@supports (color:color-mix(in lab, red, red)){.\\[a\\]\\:hover\\:bg-primary\\/80:is(a):hover{background-color:color-mix(in oklab, var(--accent) 80%, transparent)}}.\\[a\\]\\:hover\\:bg-secondary\\/80:is(a):hover{background-color:var(--bg-elev-2)}@supports (color:color-mix(in lab, red, red)){.\\[a\\]\\:hover\\:bg-secondary\\/80:is(a):hover{background-color:color-mix(in oklab, var(--bg-elev-2) 80%, transparent)}}.\\[a\\]\\:hover\\:text-muted-foreground:is(a):hover{color:var(--text-dim)}}:is(.\\*\\:\\[img\\:first-child\\]\\:rounded-t-lg>*):is(img:first-child){border-top-left-radius:var(--radius);border-top-right-radius:var(--radius)}:is(.\\*\\:\\[img\\:last-child\\]\\:rounded-b-lg>*):is(img:last-child){border-bottom-right-radius:var(--radius);border-bottom-left-radius:var(--radius)}.\\[\\&\\>a\\]\\:underline>a{text-decoration-line:underline}.\\[\\&\\>a\\]\\:underline-offset-4>a{text-underline-offset:4px}.\\[\\&\\>a\\:hover\\]\\:text-primary>a:hover{color:var(--accent)}.\\[\\&\\>svg\\]\\:pointer-events-none>svg{pointer-events:none}.\\[\\&\\>svg\\]\\:size-2\\.5\\!>svg{width:calc(var(--spacing) * 2.5)!important;height:calc(var(--spacing) * 2.5)!important}}@property --tw-animation-delay{syntax:\"*\";inherits:false;initial-value:0s}@property --tw-animation-direction{syntax:\"*\";inherits:false;initial-value:normal}@property --tw-animation-duration{syntax:\"*\";inherits:false}@property --tw-animation-fill-mode{syntax:\"*\";inherits:false;initial-value:none}@property --tw-animation-iteration-count{syntax:\"*\";inherits:false;initial-value:1}@property --tw-enter-blur{syntax:\"*\";inherits:false}@property --tw-enter-opacity{syntax:\"*\";inherits:false;initial-value:1}@property --tw-enter-rotate{syntax:\"<angle>\";inherits:false;initial-value:0deg}@property --tw-enter-scale{syntax:\"<number>|<percentage>\";inherits:false;initial-value:1}@property --tw-enter-translate-x{syntax:\"<length-percentage>\";inherits:false;initial-value:0}@property --tw-enter-translate-y{syntax:\"<length-percentage>\";inherits:false;initial-value:0}@property --tw-exit-blur{syntax:\"*\";inherits:false}@property --tw-exit-opacity{syntax:\"*\";inherits:false;initial-value:1}@property --tw-exit-rotate{syntax:\"<angle>\";inherits:false;initial-value:0deg}@property --tw-exit-scale{syntax:\"<number>|<percentage>\";inherits:false;initial-value:1}@property --tw-exit-translate-x{syntax:\"<length-percentage>\";inherits:false;initial-value:0}@property --tw-exit-translate-y{syntax:\"<length-percentage>\";inherits:false;initial-value:0}@property --scroll-fade-t{syntax:\"<length-percentage>\";inherits:false;initial-value:0}@property --scroll-fade-b{syntax:\"<length-percentage>\";inherits:false;initial-value:0}@property --scroll-fade-s{syntax:\"<length-percentage>\";inherits:false;initial-value:0}@property --scroll-fade-e{syntax:\"<length-percentage>\";inherits:false;initial-value:0}@property --scroll-fade-mask{syntax:\"*\";inherits:false}@property --shimmer-angle{syntax:\"<angle>\";inherits:true;initial-value:20deg}@property --shimmer-image{syntax:\"*\";inherits:false}@property --shimmer-text-fill{syntax:\"*\";inherits:false}@media (prefers-reduced-motion:reduce){.shimmer{-webkit-text-fill-color:currentColor;background-image:none;animation:none}}@property --tw-rotate-x{syntax:\"*\";inherits:false}@property --tw-rotate-y{syntax:\"*\";inherits:false}@property --tw-rotate-z{syntax:\"*\";inherits:false}@property --tw-skew-x{syntax:\"*\";inherits:false}@property --tw-skew-y{syntax:\"*\";inherits:false}@property --tw-border-style{syntax:\"*\";inherits:false;initial-value:solid}@property --tw-leading{syntax:\"*\";inherits:false}@property --tw-font-weight{syntax:\"*\";inherits:false}@property --tw-tracking{syntax:\"*\";inherits:false}@property --tw-ordinal{syntax:\"*\";inherits:false}@property --tw-slashed-zero{syntax:\"*\";inherits:false}@property --tw-numeric-figure{syntax:\"*\";inherits:false}@property --tw-numeric-spacing{syntax:\"*\";inherits:false}@property --tw-numeric-fraction{syntax:\"*\";inherits:false}@property --tw-shadow{syntax:\"*\";inherits:false;initial-value:0 0 #0000}@property --tw-shadow-color{syntax:\"*\";inherits:false}@property --tw-shadow-alpha{syntax:\"<percentage>\";inherits:false;initial-value:100%}@property --tw-inset-shadow{syntax:\"*\";inherits:false;initial-value:0 0 #0000}@property --tw-inset-shadow-color{syntax:\"*\";inherits:false}@property --tw-inset-shadow-alpha{syntax:\"<percentage>\";inherits:false;initial-value:100%}@property --tw-ring-color{syntax:\"*\";inherits:false}@property --tw-ring-shadow{syntax:\"*\";inherits:false;initial-value:0 0 #0000}@property --tw-inset-ring-color{syntax:\"*\";inherits:false}@property --tw-inset-ring-shadow{syntax:\"*\";inherits:false;initial-value:0 0 #0000}@property --tw-ring-inset{syntax:\"*\";inherits:false}@property --tw-ring-offset-width{syntax:\"<length>\";inherits:false;initial-value:0}@property --tw-ring-offset-color{syntax:\"*\";inherits:false;initial-value:#fff}@property --tw-ring-offset-shadow{syntax:\"*\";inherits:false;initial-value:0 0 #0000}@property --tw-outline-style{syntax:\"*\";inherits:false;initial-value:solid}@property --tw-translate-x{syntax:\"*\";inherits:false;initial-value:0}@property --tw-translate-y{syntax:\"*\";inherits:false;initial-value:0}@property --tw-translate-z{syntax:\"*\";inherits:false;initial-value:0}";
// pi-status/aggregate.ts
/**
* Display/aggregation rank of a rendered state (lower = more urgent): a real
* turn (`gen`) always outranks waiting, which outranks a finished or idle
* session. Shared by the pi-panel sidebar, the pi-web facet and the tree model
* so every surface orders and counts cards the same way.
*/
const RENDER_STATE_PRIORITY = {
	gen: 0,
	waiting: 1,
	done: 2,
	idle: 3
};
// pi-panel/lead.ts
/**
* Copy of the top group holding the entries whose card carries a `lead` mark,
* shared by both sidebars so the tmux pane and the web panel read alike. The
* group is derived from the generic flag only — never from a bot name.
*/
const LEAD_GROUP_LABEL = "Bots";
/** True when `item` is marked `lead` and actually shows text. */
function itemHasLeadMark(item) {
	if (item === void 0 || item === null || typeof item !== "object") return false;
	return item.lead === true && typeof item.text === "string" && item.text.length > 0;
}
/**
* True when any line of the structured card carries a `lead` item. Every line
* is scanned (not just the first): the flag is the render config's decision and
* a user may place the lead module on any configured line.
*/
function cardHasLeadItem(card) {
	const lines = card?.lines;
	if (!Array.isArray(lines)) return false;
	for (const line of lines) {
		if (line === void 0 || line === null || typeof line !== "object") continue;
		for (const side of [
			line.left,
			line.right,
			line.full
		]) {
			if (!Array.isArray(side)) continue;
			for (const item of side) if (itemHasLeadMark(item)) return true;
		}
	}
	return false;
}
// pi-panel/pi-web/tree.ts
/**
* Sidebar list model for the pi-web facet: the same shape the tmux sidebar
* (`sidebar.ts` `buildRows`) renders — one flat list of agent cards in the
* sidebar's own recency order, with the `lead`-flagged agents (the generic lead
* slot: a bot/identity mark) lifted into a labelled group of their own at the
* top and a full-width rule between the two parts.
*
* Agents are NOT grouped by working directory: two sessions in the same `cwd`
* stay wherever the recency order puts them, exactly like the terminal pane.
* Only the lead group has a (foldable) header; the ordinary agents are a plain,
* headerless flat list. The lead split is derived from the generic flag only
* (`lead.ts`) — never from a bot name or a directory.
*
* Only the lead group fold lives here: the subagent fold stays on the shared
* pi-panel `toggle` RPC (`collapsed` in the frame) so the browser and the tmux
* sidebar agree on it. The group fold is browser-only (`pi-web.sidebarTree`),
* keyed by group key, default expanded, and capped so the entry cannot grow
* without bound.
*
* Pure module (no DOM / React imports) so `node --test` can run it.
*/
const SIDEBAR_TREE_STORAGE_KEY = "pi-web.sidebarTree";
/**
* Key of the top group holding the agents whose card model carries a `lead` item
* (the generic lead slot: a session with a bot/identity mark).
*/
const LEAD_GROUP_KEY = "<lead>";
/**
* Key of the flat (headerless, unfolded) section holding every other agent. It
* is a render key only: the flat list has no header and is never stored in the
* fold state.
*/
const FLAT_LIST_KEY = "<agents>";
const EMPTY_TREE_STATE = { collapsedGroups: [] };
/** Same state ranking as the tmux sidebar's card ordering (`gen < waiting < done < idle`). */
const STATE_PRIORITY = RENDER_STATE_PRIORITY;
function finiteOr0(value) {
	return typeof value === "number" && Number.isFinite(value) ? value : 0;
}
/**
* Ordering timestamp of an agent — identical to `sidebar.ts`'s `cardSortTime`:
* `lastDoneAt` stays fixed while an agent is generating (its `updatedAt` keeps
* moving), so ordering is by the last completed turn and cards do not churn.
* Legacy agents without `lastDoneAt`: a running agent's `updatedAt` moves on
* every publish, so it is never used to order `gen` cards.
*/
function agentSortTime(agent) {
	if (typeof agent.lastDoneAt === "number" && Number.isFinite(agent.lastDoneAt)) return agent.lastDoneAt;
	return agent.state === "gen" ? 0 : finiteOr0(agent.updatedAt);
}
/**
* Sidebar order of two agents, most recent first — the same comparator as the
* tmux sidebar's `compareCardsByUpdatedAt` (recency, then state priority, then
* pid; never `updatedAt` as a tie-break, which would reintroduce running-order
* churn). An unknown state ranks like `idle`.
*/
function compareAgentsByRecency(a, b) {
	const byTime = agentSortTime(b) - agentSortTime(a);
	if (byTime !== 0) return byTime;
	const byState = (STATE_PRIORITY[agentRenderState(a)] ?? STATE_PRIORITY.idle) - (STATE_PRIORITY[agentRenderState(b)] ?? STATE_PRIORITY.idle);
	if (byState !== 0) return byState;
	return finiteOr0(a.pid) - finiteOr0(b.pid);
}
/**
* The state an agent is drawn/ranked as: a generating agent is always `gen`,
* otherwise the server-normalized `renderState` when it is waiting, else the
* primary `state`. Identical to `sidebar.ts`'s `effectiveRecordState`.
*/
function agentRenderState(agent) {
	if (agent.state === "gen") return "gen";
	if (agent.renderState === "waiting") return "waiting";
	return agent.state ?? "";
}
/** True when the agent's card model carries a `lead` item (a bot/identity mark). */
function agentIsLead(agent) {
	return cardHasLeadItem(agent?.card);
}
/** Split the agents into the lead-flagged ones and the ordinary ones, keeping order. */
function splitLeadAgents(agents) {
	const lead = [];
	const rest = [];
	for (const agent of agents) if (agentIsLead(agent)) lead.push(agent);
	else rest.push(agent);
	return {
		lead,
		rest
	};
}
function emptyGroup(key, label) {
	return {
		key,
		label,
		agents: [],
		running: 0,
		waiting: 0,
		subagents: 0
	};
}
function addToGroup(group, agent) {
	group.agents.push(agent);
	const renderState = agentRenderState(agent);
	if (renderState === "gen") group.running += 1;
	else if (renderState === "waiting") group.waiting += 1;
	if (Array.isArray(agent.subagents)) group.subagents += agent.subagents.length;
}
function fillGroup(group, agents) {
	for (const agent of agents) addToGroup(group, agent);
	return group;
}
/** The top group holding every lead-flagged agent (`undefined` when there is none). */
function leadAgentsGroup(agents) {
	if (agents.length === 0) return void 0;
	return fillGroup(emptyGroup(LEAD_GROUP_KEY, LEAD_GROUP_LABEL), agents);
}
/** The headerless flat list holding every ordinary agent (`undefined` when there is none). */
function flatAgentsGroup(agents) {
	if (agents.length === 0) return void 0;
	return fillGroup(emptyGroup(FLAT_LIST_KEY, ""), agents);
}
/**
* The whole sidebar as sections, in render order: the agents are sorted by
* `compareAgentsByRecency` (so the web list matches the tmux sidebar even if a
* frame arrives out of order), the lead-flagged ones become the top section
* (`LEAD_GROUP_KEY` / `LEAD_GROUP_LABEL`) and every other agent is the flat,
* headerless section below it (`FLAT_LIST_KEY`) — no directory grouping.
*
* `dividerBefore` is set on the flat list only when both sections exist (a rule
* separates them); with no lead agent, or no ordinary agent, nothing is flagged
* so no divider is drawn.
*/
function sidebarSections(agents) {
	const { lead, rest } = splitLeadAgents(agents.slice().sort(compareAgentsByRecency));
	const sections = [];
	const leadGroup = leadAgentsGroup(lead);
	if (leadGroup !== void 0) sections.push({
		...leadGroup,
		dividerBefore: false
	});
	const flat = flatAgentsGroup(rest);
	if (flat !== void 0) sections.push({
		...flat,
		dividerBefore: leadGroup !== void 0
	});
	return sections;
}
function cleanCollapsed(value) {
	if (!Array.isArray(value)) return [];
	const seen = /* @__PURE__ */ new Set();
	const kept = [];
	for (const entry of value) {
		if (typeof entry !== "string" || entry.length === 0 || seen.has(entry)) continue;
		seen.add(entry);
		kept.push(entry);
	}
	return kept.slice(Math.max(0, kept.length - 200));
}
/**
* Parse a stored `pi-web.sidebarTree` value; anything unusable reads as empty.
* Values written by the old directory-grouped tree (`collapsedProjects`) are
* ignored: there are no directory groups to fold anymore.
*/
function parseTreeState(raw) {
	if (typeof raw !== "string" || raw.trim() === "") return EMPTY_TREE_STATE;
	let parsed;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return EMPTY_TREE_STATE;
	}
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return EMPTY_TREE_STATE;
	const collapsed = cleanCollapsed(parsed.collapsedGroups);
	return collapsed.length > 0 ? { collapsedGroups: collapsed } : EMPTY_TREE_STATE;
}
function isGroupCollapsed(state, key) {
	return state.collapsedGroups.includes(key);
}
/** Flip one section's fold; the flipped key moves to the end (most recent). */
function toggleGroupCollapsed(state, key) {
	if (typeof key !== "string" || key.length === 0) return state;
	const open = state.collapsedGroups.includes(key);
	const rest = state.collapsedGroups.filter((entry) => entry !== key);
	return { collapsedGroups: open ? rest : [...rest, key] };
}
/** Read the stored tree state (empty when storage is missing / disabled). */
function readTreeState(storage) {
	if (!storage) return EMPTY_TREE_STATE;
	try {
		return parseTreeState(storage.getItem(SIDEBAR_TREE_STORAGE_KEY));
	} catch {
		return EMPTY_TREE_STATE;
	}
}
/** Persist the tree state; "nothing collapsed" removes the key again. */
function writeTreeState(state, storage) {
	if (!storage) return;
	const collapsed = cleanCollapsed(state.collapsedGroups);
	try {
		if (collapsed.length === 0) storage.removeItem(SIDEBAR_TREE_STORAGE_KEY);
		else storage.setItem(SIDEBAR_TREE_STORAGE_KEY, JSON.stringify({ collapsedGroups: collapsed }));
	} catch {}
}
/** 1-based nesting level of a subagent row (pi-status publishes 1 = direct child). */
function subagentDepth(depth) {
	return typeof depth === "number" && Number.isFinite(depth) && depth >= 1 ? Math.trunc(depth) : 1;
}
/** Left padding (px) of a subagent row at a given nesting level. */
function subagentRowIndent(depth) {
	return 3 + (subagentDepth(depth) - 1) * 10;
}
/**
* The title a sidebar card draws: the card's own `session.name` item first,
* then `record.title`, then `Session <agentId8>`.
*
* The card body is re-rendered every second from the live session (the same
* text the tmux sidebar shows), while `record.title` is written by pi-status —
* preferring the record is what kept the web sidebar on a session's startup
* name after a rename while tmux followed it.
*/
function cardTitle(input) {
	const fromCard = typeof input.titleFromCard === "string" ? input.titleFromCard : "";
	if (fromCard.length > 0) return fromCard;
	const fromRecord = typeof input.recordTitle === "string" ? input.recordTitle : "";
	if (fromRecord.length > 0) return fromRecord;
	return `Session ${input.agentId.slice(0, 8)}`;
}
/** Guarded `localStorage` accessor (`null` when storage is unavailable). */
function treeStorage() {
	try {
		const candidate = globalThis.localStorage;
		if (candidate && typeof candidate.getItem === "function") return candidate;
	} catch {}
	return null;
}
// pi-panel/pi-web/web.tsx
/**
* pi-panel.sidebar — pi-web plugin browser facet (React 19, built to web.js).
*
* Registers the `Agents` section into the host's `sidebar.left` slot. The
* server facet streams structured agent records + pi-status's ANSI-free web
* card model; this component renders them as native DOM (state dot/spinner,
* chips, context progress bar, native subagent rows) instead of terminal text.
* Collapse clicks map to the shared `toggle` RPC; opening an agent (or one of
* its subagents) delegates to the host session navigation.
*
* The chrome is Tailwind + the host's vendored shadcn/ui primitives (`Card`,
* `Button`, `Badge`, `Collapsible`, `Separator`, `Progress`, `Empty`) with
* lucide icons; only `react`, this directory's `./tree.ts`, the `cn` class
* merger and the host `@/components/ui/*` modules it renders are imported (the
* host provides React through its import map; the build helper externalizes
* it). `./web.css` is the plugin's Tailwind v4 sheet: the bundler compiles it
* with the host's Tailwind and inlines it as a string (see
* `pi-web/scripts/build-plugin-web.mjs`), so the sidebar renders its own
* styles into `<style data-plugin-css="pi-panel.sidebar">` and the host
* stylesheet is never touched.
*
* What stays hand-written (the "no shadcn equivalent" whitelist): the DOM-fit
* algorithm (`fitLineDom` / `fitHeadDom`: hide whole items lowest-priority-
* first until a line fits — its `data-fit-*` / `data-priority` markers and the
* `cwd` class are read by that code, not by CSS), the state-dot shapes/rhythm
* (gen solid ring, waiting dashed purple ring, subagent pulse — the keyframes
* live in `const CSS` below), and the self-scrolling agent column (an
* `overflow-y-auto` box, never a `ScrollArea`: the fit measurement reads
* `clientWidth` of boxes inside it).
*/
const MAX_SUBAGENTS = 8;
const METRIC_LABELS = {
	tokIn: "in",
	tokOut: "out",
	cacheR: "cache",
	cacheW: "cache w",
	cacheHit: "hit",
	cost: "cost",
	todayTok: "today",
	todayCost: "today",
	elapsed: "elapsed",
	elapsedBreakdown: "split",
	ttft: "ttft",
	ttftAvg: "ttft",
	tps: "speed",
	tpsAvg: "speed"
};
const SKIPPED_EXT_KEYS = /* @__PURE__ */ new Set(["pi-title"]);
/** Must match the `gap-[3px]` utility on `.pi-panel-line` and `.pi-panel-line-left/right`. */
const LINE_GAP_PX = 3;
/**
* What Tailwind utilities can not express: the two keyframes the state dots
* animate with, plus the reduced-motion switch that turns them off. Every
* colour, spacing, radius, border and layout rule of the facet is a utility in
* this file over the compiled sheet `web.css` ships (`<style
* data-plugin-css="pi-panel.sidebar">`); nothing here styles a component's
* appearance, so no unlayered rule can shadow a utility.
*/
const CSS$1 = `
@keyframes pi-panel-spin { to { transform: rotate(360deg); } }
@keyframes pi-panel-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.4; transform: scale(0.75); }
}
/* The shapes + rhythm of the state dots are the whitelisted hand-drawn bit
   (shape AND rhythm differ per state, not colour alone); reduced motion turns
   the three animations and the chevron rotation off. */
@media (prefers-reduced-motion: reduce) {
  .pi-panel-state-dot,
  .pi-panel-running-dot,
  .pi-panel-sub-dot,
  .pi-panel-chevron { animation: none; transition: none; }
}
`;
function describeError(error) {
	if (error instanceof Error && error.message.length > 0) return error.message;
	if (typeof error === "string" && error.length > 0) return error;
	return "Unknown error";
}
function cssColor(rgb) {
	return /^\d{1,3};\d{1,3};\d{1,3}$/.test(rgb) ? `rgb(${rgb.replaceAll(";", ",")})` : "currentColor";
}
function formatTokens(n) {
	if (!Number.isFinite(n) || n <= 0) return "0";
	if (n < 1e3) return String(Math.round(n));
	if (n < 1e6) {
		const thousands = (n / 1e3).toFixed(1);
		return thousands === "1000.0" ? "1M" : `${thousands.replace(/\.0$/, "")}k`;
	}
	return `${(n / 1e6).toFixed(1).replace(/\.0$/, "")}M`;
}
function formatDuration(ms) {
	if (!Number.isFinite(ms) || ms <= 0) return "0s";
	const totalSeconds = Math.floor(ms / 1e3);
	if (totalSeconds < 60) return `${totalSeconds}s`;
	const totalMinutes = Math.floor(totalSeconds / 60);
	if (totalMinutes < 60) return `${totalMinutes}m`;
	const hours = Math.floor(totalMinutes / 60);
	const minutes = totalMinutes % 60;
	return minutes === 0 ? `${hours}h` : `${hours}h${minutes}m`;
}
function subagentDuration(sub, now) {
	if (sub.status === "running" || sub.status === "queued") {
		const startedAt = Number.isFinite(sub.startedAt) ? sub.startedAt : 0;
		return formatDuration(Math.max(0, now - startedAt));
	}
	return formatDuration(Number.isFinite(sub.durationMs) ? Math.max(0, sub.durationMs ?? 0) : 0);
}
function compareSubagents(a, b) {
	const startA = Number.isFinite(a.startedAt) ? a.startedAt : 0;
	const startB = Number.isFinite(b.startedAt) ? b.startedAt : 0;
	if (startA !== startB) return startA - startB;
	return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
function itemIsBadge(item) {
	if (item.source === "model.id" || item.source === "thinking") return true;
	if (item.source === "ext-status" && (item.extKey === "service-tier" || item.extKey === "orchestrate")) return true;
	return false;
}
/**
* A chip its render-config module marks `lead` reads BEFORE the title, the way
* the terminal footer puts the leading segment ahead of the session name. It is
* hoisted like a badge, but into `CardView.lead` instead of `CardView.badges`
* (which render after the title). Which module is a lead chip is pi-status's
* decision (`render.modules.<name>.lead`), not this view's.
*/
function itemIsLeadBadge(item) {
	return item.lead === true;
}
function itemIsSkipped(item) {
	if (item.source === "state" || item.source === "session.name") return true;
	if (item.source === "ext-status" && item.extKey !== void 0 && SKIPPED_EXT_KEYS.has(item.extKey)) return true;
	return false;
}
function itemTitle(item) {
	if (item.source === "session.cwd") return item.text;
	if (item.source === "model.id") return `model: ${item.text}`;
	if (item.source === "thinking") return `thinking: ${item.text}`;
	if (item.source === "ext-status" && item.extKey !== void 0) return `${item.extKey}: ${item.text}`;
	return item.text;
}
/**
* The metric rows' icons. Lucide (the host's icon set) replaced the hand-written
* SVG glyphs this facet used to ship; the size/opacity wrappers around them are
* Tailwind utilities at the call site.
*/
function metricIcon(key) {
	switch (key) {
		case "tokIn": return /* @__PURE__ */ jsx(ArrowDown, { size: 11 });
		case "tokOut": return /* @__PURE__ */ jsx(ArrowUp, { size: 11 });
		case "cacheR":
		case "cacheW":
		case "cacheHit": return /* @__PURE__ */ jsx(Database, { size: 11 });
		case "cost":
		case "todayCost": return /* @__PURE__ */ jsx(CircleDollarSign, { size: 11 });
		case "todayTok": return /* @__PURE__ */ jsx(Calendar, { size: 11 });
		case "elapsed":
		case "elapsedBreakdown": return /* @__PURE__ */ jsx(Clock, { size: 11 });
		case "ttft":
		case "ttftAvg": return /* @__PURE__ */ jsx(Zap, { size: 11 });
		case "tps":
		case "tpsAvg": return /* @__PURE__ */ jsx(Gauge, { size: 11 });
		default: return null;
	}
}
/** The leading icon of a chip (branch row, orchestrate ext-status badge). */
function branchIcon() {
	return /* @__PURE__ */ jsx(GitBranch, { size: 10 });
}
function orchestrateIcon() {
	return /* @__PURE__ */ jsx(Workflow, { size: 10 });
}
function fitItemProps(item) {
	return {
		"data-fit-item": "1",
		"data-priority": item.priority
	};
}
/**
* A card row item (was the `.pi-panel-item` CSS family). `data-fit-item` /
* `data-priority` and the `cwd` class are the DOM-fit algorithm's markers
* (`fitLineDom` / `visibleWidthOf`), not styling hooks: they stay on the same
* elements while the look moves to utilities.
*/
function itemClasses(item) {
	if (item.source === "session.cwd") return [
		"pi-panel-item cwd",
		"block min-w-0 max-w-full flex-1 basis-0 overflow-hidden text-ellipsis whitespace-nowrap text-left",
		"font-mono text-[10.5px] text-muted-foreground [direction:rtl]"
	].join(" ");
	const parts = ["pi-panel-item", "inline-flex min-w-0 shrink-0 items-center gap-px whitespace-nowrap leading-[1.5] tabular-nums"];
	if (item.source === "literal") parts.push("literal text-[10px] font-normal uppercase tracking-[0.04em] opacity-65");
	else if (METRIC_LABELS[item.key] !== void 0 || item.source.startsWith("usage.")) parts.push("metric rounded-[4px] bg-[color-mix(in_srgb,var(--bg-active)_65%,transparent)] px-0.5 text-[11px]");
	else parts.push("text-[11px]");
	if (item.estimated) parts.push("estimated italic");
	return parts.join(" ");
}
/**
* A card chip: the shadcn `Badge` wearing the item's own palette colour (the
* pi-status card model gives every item an RGB; the fill is a 13% tint of it)
* and rounded to a pill. Height/leading/padding mirror the old chip rule so the
* DOM-fit width budget is unchanged.
*/
const CHIP_UTIL = "pi-panel-chip h-auto w-fit shrink-0 gap-px overflow-visible rounded-full border-0 bg-[color-mix(in_srgb,currentColor_13%,transparent)] px-[3px] py-0 leading-[1.55] font-medium text-current";
/** The chip's leading icon box (`[&>svg]` sizing next to the 10px glyph). */
const CHIP_ICON_UTIL = "pi-panel-chip-icon mr-px inline-flex shrink-0 items-center";
function renderItem(item, key) {
	const color = cssColor(item.color);
	const style = { color };
	if (item.bar !== void 0) {
		const pct = item.bar.percent;
		const clamped = pct === null || !Number.isFinite(pct) ? 0 : Math.max(0, Math.min(100, pct));
		return /* @__PURE__ */ jsx(Progress, {
			value: clamped,
			"aria-valuenow": Math.round(clamped),
			"aria-label": "context usage",
			title: pct === null ? "context usage: ?" : `context ${Math.round(clamped)}%${item.estimated ? " (estimated)" : ""}`,
			className: "pi-panel-ctxbar h-[5px] w-[52px] shrink-0 overflow-hidden rounded-full bg-[var(--bg-active)] [&_[data-slot=progress-indicator]]:bg-[var(--ctxbar)]",
			style: { "--ctxbar": color },
			...fitItemProps(item)
		}, key);
	}
	if (item.source === "session.cwd") return /* @__PURE__ */ jsx("span", {
		className: itemClasses(item),
		"data-source": item.source,
		title: itemTitle(item),
		...fitItemProps(item),
		children: /* @__PURE__ */ jsx("bdi", {
			dir: "ltr",
			className: "[direction:ltr] [unicode-bidi:isolate]",
			children: item.text
		})
	}, key);
	if (item.source === "footer.branch") return /* @__PURE__ */ jsxs(Badge, {
		className: cn(CHIP_UTIL, "branch"),
		style: { color },
		title: itemTitle(item),
		...fitItemProps(item),
		children: [/* @__PURE__ */ jsx("span", {
			className: CHIP_ICON_UTIL,
			"aria-hidden": "true",
			children: branchIcon()
		}), item.text]
	}, key);
	const label = METRIC_LABELS[item.key];
	if (label !== void 0) {
		const icon = metricIcon(item.key);
		return /* @__PURE__ */ jsxs("span", {
			className: itemClasses(item),
			"data-source": item.source,
			title: `${label}: ${item.text}`,
			style,
			...fitItemProps(item),
			children: [icon !== null ? /* @__PURE__ */ jsx("span", {
				className: "pi-panel-item-icon inline-flex size-[11px] shrink-0 items-center justify-center opacity-72",
				"aria-hidden": "true",
				children: icon
			}) : /* @__PURE__ */ jsx("span", {
				className: "pi-panel-item-label text-[9.5px] font-semibold uppercase tracking-[0.03em] opacity-55",
				children: label
			}), /* @__PURE__ */ jsx("span", { children: item.text })]
		}, key);
	}
	return /* @__PURE__ */ jsx("span", {
		className: itemClasses(item),
		"data-source": item.source,
		title: itemTitle(item),
		style,
		...fitItemProps(item),
		children: item.text
	}, key);
}
function renderBadge(item, key, placement = "header") {
	const color = cssColor(item.color);
	const icon = item.source === "ext-status" && item.extKey === "orchestrate" ? orchestrateIcon() : null;
	const fitProps = placement === "header" ? {
		"data-fit-badge": "1",
		"data-priority": item.priority
	} : {
		"data-fit-item": "1",
		"data-priority": item.priority
	};
	return /* @__PURE__ */ jsxs(Badge, {
		className: cn(CHIP_UTIL, item.source === "model.id" && "model font-mono font-normal tracking-[-0.02em]", item.source === "ext-status" && "ext"),
		style: { color },
		title: itemTitle(item),
		...fitProps,
		children: [icon !== null ? /* @__PURE__ */ jsx("span", {
			className: CHIP_ICON_UTIL,
			"aria-label": "orchestrate",
			children: icon
		}) : null, item.text]
	}, key);
}
function cardView(agent) {
	const lead = [];
	const badges = [];
	const lines = [];
	let titleFromCard = "";
	const web = agent.card;
	if (web !== void 0 && Array.isArray(web.lines)) for (let lineIndex = 0; lineIndex < web.lines.length; lineIndex += 1) {
		const line = web.lines[lineIndex];
		if (!line || typeof line !== "object") continue;
		const filterItems = (items) => {
			if (!Array.isArray(items)) return [];
			const kept = [];
			for (const item of items) {
				if (!item || typeof item !== "object") continue;
				if (item.source === "session.name" && item.text.length > 0 && titleFromCard.length === 0) titleFromCard = item.text;
				if (itemIsSkipped(item)) continue;
				if (lineIndex === 0 && itemIsLeadBadge(item)) {
					lead.push(item);
					continue;
				}
				if (lineIndex === 0 && itemIsBadge(item)) {
					badges.push(item);
					continue;
				}
				kept.push(item);
			}
			return kept;
		};
		const next = {};
		if (Array.isArray(line.full)) {
			const full = filterItems(line.full);
			if (full.length > 0) next.full = full;
		} else {
			const left = filterItems(line.left);
			const right = filterItems(line.right);
			if (left.length > 0) next.left = left;
			if (right.length > 0) next.right = right;
		}
		if (next.full !== void 0 || next.left !== void 0 || next.right !== void 0) lines.push(next);
	}
	return {
		title: cardTitle({
			titleFromCard,
			recordTitle: agent.title,
			agentId: agent.agentId
		}),
		lead,
		badges,
		lines
	};
}
const LINE_ITEM_SELECTOR = "[data-fit-item]";
const BADGE_SELECTOR = "[data-fit-badge]";
function visibleWidthOf(side) {
	let width = 0;
	let count = 0;
	for (const el of side.querySelectorAll(LINE_ITEM_SELECTOR)) {
		if (el.style.display === "none") continue;
		count += 1;
		if (el.classList.contains("cwd")) continue;
		width += el.getBoundingClientRect().width;
	}
	return {
		width,
		count
	};
}
function sideHasVisibleItems(side) {
	for (const el of side.querySelectorAll(LINE_ITEM_SELECTOR)) if (el.style.display !== "none") return true;
	return false;
}
/**
* Hide whole items lowest-priority-first until the rendered line fits; never
* shrink a non-path item. The cwd item is flexible and ellipsizes from the
* left, so it is excluded from the width budget.
*/
function fitLineDom(node) {
	const items = [...node.querySelectorAll(LINE_ITEM_SELECTOR)];
	for (const item of items) item.style.display = "";
	const sides = [...node.querySelectorAll("[data-fit-side]")];
	const refreshSides = () => {
		for (const side of sides) side.style.display = sideHasVisibleItems(side) ? "" : "none";
	};
	refreshSides();
	const overflow = () => {
		refreshSides();
		const present = sides.filter((side) => side.style.display !== "none");
		let total = 0;
		for (const side of present) {
			const { width, count } = visibleWidthOf(side);
			total += width + Math.max(0, count - 1) * LINE_GAP_PX;
		}
		if (present.length > 1) total += LINE_GAP_PX * (present.length - 1);
		return total - node.clientWidth;
	};
	if (overflow() <= .5) return;
	const candidates = items.filter((item) => !item.classList.contains("cwd")).sort((a, b) => Number(a.dataset.priority) - Number(b.dataset.priority));
	for (const item of candidates) {
		if (overflow() <= .5) break;
		item.style.display = "none";
	}
	refreshSides();
}
function fitHeadDom(node) {
	const badges = [...node.querySelectorAll(BADGE_SELECTOR)];
	for (const badge of badges) badge.style.display = "";
	let guard = 0;
	while (node.scrollWidth > node.clientWidth + .5 && guard < badges.length) {
		guard += 1;
		const visible = badges.filter((badge) => badge.style.display !== "none").sort((a, b) => Number(a.dataset.priority) - Number(b.dataset.priority));
		if (visible.length === 0) break;
		visible[0].style.display = "none";
	}
}
/**
* One card line: two nowrap flex sides whose `gap-[3px]` column gap is the
* `LINE_GAP_PX` the fit budget adds per item and per side (`fitLineDom`), so
* the measured widths and the CSS agree. `data-fit-side` marks a side and the
* `pi-panel-line*` classes stay as hooks.
*/
const LINE_UTIL = "pi-panel-line flex min-w-0 flex-nowrap items-center gap-[3px] overflow-hidden";
const LINE_SIDE_UTIL = "flex min-w-0 flex-nowrap items-center gap-x-[3px] gap-y-px overflow-hidden";
const LINE_SIDE_LEFT_UTIL = cn("pi-panel-line-left", LINE_SIDE_UTIL, "flex-1 basis-0");
const LINE_SIDE_RIGHT_UTIL = cn("pi-panel-line-right", LINE_SIDE_UTIL, "ml-auto flex-none justify-end");
function CardLine({ line, renderInline }) {
	const ref = useRef(null);
	useLayoutEffect(() => {
		const node = ref.current;
		if (node) fitLineDom(node);
	}, [line]);
	useEffect(() => {
		const node = ref.current;
		if (!node) return;
		const fit = () => fitLineDom(node);
		fit();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(fit);
		observer.observe(node);
		return () => observer.disconnect();
	}, [line]);
	if (line.full !== void 0) return /* @__PURE__ */ jsx("div", {
		className: LINE_UTIL,
		ref,
		children: /* @__PURE__ */ jsx("div", {
			className: LINE_SIDE_LEFT_UTIL,
			"data-fit-side": "1",
			children: line.full.map(renderInline)
		})
	});
	return /* @__PURE__ */ jsxs("div", {
		className: LINE_UTIL,
		ref,
		children: [line.left !== void 0 && line.left.length > 0 && /* @__PURE__ */ jsx("div", {
			className: LINE_SIDE_LEFT_UTIL,
			"data-fit-side": "1",
			children: line.left.map(renderInline)
		}), line.right !== void 0 && line.right.length > 0 && /* @__PURE__ */ jsx("div", {
			className: LINE_SIDE_RIGHT_UTIL,
			"data-fit-side": "1",
			children: line.right.map(renderInline)
		})]
	});
}
/** Screen-reader label per rendered state (the state dot itself is aria-hidden). */
const STATE_LABEL = {
	idle: "idle",
	gen: "running",
	waiting: "waiting for subagents",
	done: "done"
};
/**
* The state dot's shape + rhythm (the whitelisted hand-drawn bit): `idle` a
* faint filled dot, `gen` a solid 1.5px ring in `--blue` spinning at 0.8s,
* `waiting` a **dashed** 1.5px ring in `--purple` spinning at 1.2s (shape and
* rhythm differ from `gen`, not colour alone), `done` a filled `--accent` dot.
* The keyframes live in `const CSS` below; `prefers-reduced-motion` turns them
* off there.
*/
function stateDotClasses(state) {
	return cn("pi-panel-state-dot size-[7px] shrink-0 rounded-full", state === "idle" && "bg-faint", state === "done" && "bg-primary", state === "gen" && "size-[9px] border-[1.5px] border-solid border-[var(--blue)] border-t-transparent bg-transparent animate-[pi-panel-spin_0.8s_linear_infinite]", state === "waiting" && "size-[9px] border-[1.5px] border-dashed border-[var(--purple)] border-t-transparent bg-transparent animate-[pi-panel-spin_1.2s_linear_infinite]");
}
/**
* Subagent status dot tones (were the `.pi-panel-sub-row.status-*` rules):
* running = `--blue` pulsing, queued = `--amber`, completed = `--accent`,
* error/failed/aborted/stopped = `--red`; anything else stays the faint dot.
*/
const SUB_DOT_TONE = {
	running: "bg-[var(--blue)] animate-[pi-panel-pulse_1.2s_ease-in-out_infinite]",
	queued: "bg-warning",
	completed: "bg-primary",
	error: "bg-destructive",
	failed: "bg-destructive",
	aborted: "bg-destructive",
	stopped: "bg-destructive"
};
/** Card head: 6px gaps, 20px min height, clipped so `fitHeadDom` can measure. */
const CARD_HEAD_UTIL = "pi-panel-card-head flex min-h-5 min-w-0 items-center gap-1.5 overflow-hidden";
/** Wrapper around the hoisted chips (lead group before the title, badges after). */
const BADGES_UTIL = "pi-panel-badges inline-flex shrink-0 flex-nowrap items-center gap-px overflow-visible";
/** The card title: ellipsizes, never below 44px so a badge can not crowd it out. */
const AGENT_TITLE_UTIL = "pi-panel-agent-title min-w-11 flex-1 truncate text-xs font-medium";
/**
* A fold head inside a card (`Subagents · N · R running`): shadcn `Button`
* (`ghost`, `xs`) as the `CollapsibleTrigger` child, keeping the sidebar's
* 5px gap, 10.5px label and the ≤820px 40px touch target. `aria-expanded`
* comes from Radix — the ghost variant would tint an expanded head, so that
* state keeps the plain transparent look and only hover/focus fills it.
*/
const SUB_TOGGLE_UTIL = cn("border-0 pi-panel-sub-toggle h-auto min-h-0 w-full justify-start gap-[5px] rounded-[4px] px-px py-0.5 text-[10.5px] font-normal text-muted-foreground", "hover:bg-accent hover:text-foreground dark:hover:bg-accent", "aria-expanded:bg-transparent aria-expanded:text-muted-foreground", "max-[820px]:min-h-10");
/**
* A subagent row: shadcn `Button` (`ghost`, `xs`) — a real `<button>` now, so
* the row is reachable and activatable from the keyboard (the bare `onClick`
* row it replaced had no role and no tabIndex). `subagentRowIndent` still sets
* the depth-relative left padding inline; `status-*` stays as the tone hook.
*/
const SUB_ROW_UTIL = cn("border-0 pi-panel-sub-row h-auto min-h-0 w-full justify-start gap-[5px] rounded-[4px] px-[3px] py-px text-[10.5px] font-normal text-muted-foreground", "hover:bg-accent hover:text-foreground dark:hover:bg-accent", "max-[820px]:min-h-10");
/** The subagent list (`CollapsibleContent`): 11px indent, 1px rows. */
const SUB_LIST_UTIL = "pi-panel-sub-list flex flex-col gap-px py-px pl-[11px]";
function AgentCard({ agent, now, collapsed, selected, onToggle, onOpen }) {
	const view = useMemo(() => cardView(agent), [agent]);
	const cardState = agentRenderState(agent) || "idle";
	const headRef = useRef(null);
	useLayoutEffect(() => {
		const node = headRef.current;
		if (node) fitHeadDom(node);
	}, [view]);
	useEffect(() => {
		const node = headRef.current;
		if (!node) return;
		const fit = () => fitHeadDom(node);
		fit();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(fit);
		observer.observe(node);
		return () => observer.disconnect();
	}, [view]);
	const subagents = useMemo(() => Array.isArray(agent.subagents) ? agent.subagents.slice().sort(compareSubagents) : [], [agent.subagents]);
	const runningSubagents = subagents.filter((sub) => sub.status === "running" || sub.status === "queued").length;
	const hiddenSubagents = Math.max(0, subagents.length - MAX_SUBAGENTS);
	const shownSubagents = subagents.slice(0, MAX_SUBAGENTS);
	const renderInline = (item, itemIndex) => itemIsBadge(item) ? renderBadge(item, `i-${itemIndex}`, "item") : renderItem(item, `i-${itemIndex}`);
	return /* @__PURE__ */ jsxs(Card, {
		size: "sm",
		role: "button",
		tabIndex: 0,
		onClick: () => onOpen(agent.agentId),
		onKeyDown: (event) => {
			if (event.key === "Enter" || event.key === " ") {
				event.preventDefault();
				onOpen(agent.agentId);
			}
		},
		title: agent.cwd !== void 0 ? `${view.title}\n${agent.cwd}` : view.title,
		className: cn("pi-panel-card", `state-${cardState}`, "min-w-0 cursor-pointer gap-0 rounded-sm bg-card px-1.5 pt-1! pb-[5px]! text-xs leading-[1.45] outline-none ring-0 transition-colors", "max-[820px]:min-h-11", "hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-1 focus-visible:outline-primary", selected && "selected bg-primary-soft ring-1 ring-primary-border"),
		children: [
			/* @__PURE__ */ jsxs("div", {
				className: CARD_HEAD_UTIL,
				ref: headRef,
				children: [
					/* @__PURE__ */ jsx("span", {
						"aria-hidden": "true",
						className: stateDotClasses(cardState)
					}),
					/* @__PURE__ */ jsx("span", {
						className: "pi-panel-sr-only sr-only",
						children: STATE_LABEL[cardState]
					}),
					view.lead.length > 0 && /* @__PURE__ */ jsx("span", {
						className: BADGES_UTIL,
						children: view.lead.map((item, index) => renderBadge(item, `lead-${index}`, "header"))
					}),
					/* @__PURE__ */ jsx("span", {
						className: AGENT_TITLE_UTIL,
						children: view.title
					}),
					view.badges.length > 0 && /* @__PURE__ */ jsx("span", {
						className: BADGES_UTIL,
						children: view.badges.map((item, index) => renderBadge(item, `badge-${index}`, "header"))
					})
				]
			}),
			view.lines.length > 0 && /* @__PURE__ */ jsx("div", {
				className: "pi-panel-lines mt-0.5 flex min-w-0 flex-col gap-0.5",
				children: view.lines.map((line, index) => /* @__PURE__ */ jsx(CardLine, {
					line,
					renderInline
				}, index))
			}),
			subagents.length > 0 && /* @__PURE__ */ jsxs(Collapsible, {
				open: !collapsed,
				onOpenChange: () => onToggle(agent.agentId),
				className: "pi-panel-subagents mt-[3px] border-t border-dashed border-border pt-0.5",
				children: [/* @__PURE__ */ jsx(CollapsibleTrigger, {
					asChild: true,
					children: /* @__PURE__ */ jsxs(Button, {
						type: "button",
						variant: "ghost",
						size: "xs",
						className: SUB_TOGGLE_UTIL,
						onClick: (event) => event.stopPropagation(),
						children: [
							/* @__PURE__ */ jsx(ChevronRight, {
								"aria-hidden": "true",
								className: cn("pi-panel-chevron size-3 shrink-0 transition-transform", !collapsed && "rotate-90")
							}),
							/* @__PURE__ */ jsxs("span", { children: ["Subagents · ", subagents.length] }),
							runningSubagents > 0 && /* @__PURE__ */ jsxs("span", {
								className: "pi-panel-sub-running text-[10px] text-primary",
								children: [runningSubagents, " running"]
							})
						]
					})
				}), /* @__PURE__ */ jsxs(CollapsibleContent, {
					className: SUB_LIST_UTIL,
					children: [shownSubagents.map((sub) => /* @__PURE__ */ jsxs(Button, {
						type: "button",
						variant: "ghost",
						size: "xs",
						className: cn(SUB_ROW_UTIL, `status-${sub.status}`),
						title: sub.description ?? sub.type ?? sub.id,
						"data-subagent-session": sub.sessionId,
						style: { paddingLeft: `${subagentRowIndent(sub.depth)}px` },
						onClick: (event) => {
							event.stopPropagation();
							onOpen(sub.sessionId ?? agent.agentId);
						},
						children: [
							/* @__PURE__ */ jsx("span", {
								"aria-hidden": "true",
								className: cn("pi-panel-sub-dot size-[5px] shrink-0 rounded-full", SUB_DOT_TONE[sub.status] ?? "bg-faint")
							}),
							/* @__PURE__ */ jsx("span", {
								className: "pi-panel-sub-type text-[10px] font-medium text-warning",
								children: sub.type ?? "agent"
							}),
							/* @__PURE__ */ jsx("span", {
								className: "pi-panel-sub-desc min-w-0 flex-1 truncate text-foreground",
								children: sub.description ?? sub.id
							}),
							sub.tokens !== void 0 && sub.tokens > 0 && /* @__PURE__ */ jsx("span", {
								className: "pi-panel-sub-meta shrink-0 text-[10px] tabular-nums text-faint",
								children: formatTokens(sub.tokens)
							}),
							/* @__PURE__ */ jsx("span", {
								className: "pi-panel-sub-meta shrink-0 text-[10px] tabular-nums text-faint",
								children: subagentDuration(sub, now)
							})
						]
					}, sub.id)), hiddenSubagents > 0 && /* @__PURE__ */ jsxs("div", {
						className: "pi-panel-sub-more px-[3px] py-px text-[10px] italic text-faint",
						children: [
							"+",
							hiddenSubagents,
							" more"
						]
					})]
				})]
			})
		]
	});
}
/**
* The section root: the host's `sidebar.left` slot is a full-height flex
* column, so the facet fills it (`flex-1 min-h-0`) and the agent column scrolls
* instead of the page. `pi-panel-section` stays as the slot hook; the surface is
* `--bg-elev` (= shadcn `card`), `--sans` (the bridge's `font-sans`) and the
* sidebar's 12px/1.45 type.
*/
const SECTION_UTIL = cn("pi-panel-section flex min-h-0 flex-1 flex-col border-t border-border bg-card", "font-sans text-xs leading-[1.45] text-card-foreground");
/**
* The self-scrolling agent column. Not a shadcn `ScrollArea`: the DOM-fit
* measurement reads `clientWidth` / `getBoundingClientRect().width` of the
* boxes inside it, and a ScrollArea's viewport wrapper would add a layer the
* fit code does not expect (and changes the scrollbar behaviour the sidebar
* shares with the tmux pane's list).
*/
const AGENTS_UTIL = "pi-panel-agents flex min-h-0 flex-1 flex-col gap-0.5 overflow-x-hidden overflow-y-auto px-[5px] pt-1 pb-[7px]";
/** One list section: the collapsible lead group, or the flat list of the rest. */
const GROUP_UTIL = "pi-panel-group flex min-w-0 flex-col gap-px";
/** The lead group's cards behind their indent + guide rail. */
const GROUP_AGENTS_UTIL = "pi-panel-group-agents ml-1 flex min-w-0 flex-col gap-px border-l border-border pl-1.5";
/**
* The lead group's fold head: shadcn `Button` (`ghost`, `xs`) as the
* `CollapsibleTrigger` child. `aria-expanded` comes from Radix — the ghost
* variant would tint an expanded head, so that state keeps the plain look and
* only hover/focus fills it.
*/
const GROUP_TOGGLE_UTIL = cn("border-0 pi-panel-group-toggle h-auto min-h-0 w-full justify-start gap-[5px] rounded-[4px] px-[3px] py-0.5 text-[10.5px] font-semibold tracking-[0.02em] text-muted-foreground", "hover:bg-accent hover:text-foreground dark:hover:bg-accent", "aria-expanded:bg-transparent aria-expanded:text-muted-foreground", "max-[820px]:min-h-10");
/**
* The header's Import / Start CLI buttons: shadcn `Button` (`ghost`,
* `icon-xs`) trimmed to the header's 18px row (the badge's height) and a 40px
* square in the ≤820px drawer, where the sidebar is a touch drawer. The host's
* `IconButton` is not used: it brings a Radix `Tooltip` with it, which needs a
* provider of the plugin's own (the bundle ships its own radix copy) — these
* two are icon-only, so `aria-label` + `title` name them instead.
*/
const HEAD_ACTION_UTIL = cn("pi-panel-head-action size-[18px] rounded-full text-faint", "max-[820px]:size-10");
function Sidebar({ plugin, host }) {
	const [frame, setFrame] = useState(null);
	const [now, setNow] = useState(() => Date.now());
	const [tree, setTree] = useState(() => readTreeState(treeStorage()));
	const eventsRef = useRef(plugin.events);
	eventsRef.current = plugin.events;
	useEffect(() => {
		let active = true;
		setFrame(null);
		const conn = eventsRef.current.open("frames");
		const off = conn.on("frame", (data) => {
			if (!active) return;
			if (typeof data !== "object" || data === null) return;
			const next = data;
			if (!Array.isArray(next.agents)) return;
			setFrame(next);
		});
		return () => {
			active = false;
			try {
				off();
			} catch {}
			try {
				conn.close();
			} catch {}
		};
	}, []);
	const hasTimedSubagents = useMemo(() => {
		if (frame === null) return false;
		return frame.agents.some((agent) => (agent.subagents ?? []).some((sub) => sub.status === "running" || sub.status === "queued"));
	}, [frame]);
	useEffect(() => {
		if (!hasTimedSubagents) return;
		const timer = setInterval(() => setNow(Date.now()), 1e3);
		return () => clearInterval(timer);
	}, [hasTimedSubagents]);
	const collapsedSet = useMemo(() => {
		return new Set(frame?.collapsed ?? []);
	}, [frame]);
	const selectedKeys = useMemo(() => {
		const keys = /* @__PURE__ */ new Set();
		const selected = host.selectedSession;
		if (selected !== null && selected !== void 0) {
			if (typeof selected.id === "string" && selected.id.length > 0) keys.add(selected.id);
			if (selected.pid !== void 0 && selected.pid !== null) keys.add(String(selected.pid));
		}
		return keys;
	}, [host.selectedSession]);
	const handleToggle = (agentId) => {
		const rpc = plugin.rpc;
		Promise.resolve().then(() => rpc.call("toggle", { agentId })).catch((error) => {
			host.toast(`Toggle failed: ${describeError(error)}`, "error");
		});
	};
	const handleGroupToggle = (key) => {
		const next = toggleGroupCollapsed(tree, key);
		setTree(next);
		writeTreeState(next, treeStorage());
	};
	const handleOpen = (agentId) => {
		host.openSession(agentId);
	};
	const totalAgents = frame?.totalAgents ?? 0;
	const genCount = frame?.genCount ?? 0;
	const waitingCount = frame?.waitingCount ?? 0;
	let body;
	if (frame === null) body = /* @__PURE__ */ jsx(Empty, {
		className: "pi-panel-empty flex-none gap-1 p-3",
		children: /* @__PURE__ */ jsx(EmptyDescription, {
			className: "text-[11.5px]",
			children: "Loading agents…"
		})
	});
	else if (frame.agents.length === 0) body = /* @__PURE__ */ jsx(Empty, {
		className: "pi-panel-empty flex-none gap-1 p-3",
		children: /* @__PURE__ */ jsx(EmptyDescription, {
			className: "text-[11.5px]",
			children: "No active agents"
		})
	});
	else body = sidebarSections(frame.agents).map((section) => {
		const foldable = section.label.length > 0;
		const groupCollapsed = foldable && isGroupCollapsed(tree, section.key);
		const cards = section.agents.map((agent) => {
			const selected = selectedKeys.has(agent.agentId) || selectedKeys.has(String(agent.pid));
			return /* @__PURE__ */ jsx(AgentCard, {
				agent,
				now,
				collapsed: collapsedSet.has(agent.agentId),
				selected,
				onToggle: handleToggle,
				onOpen: handleOpen
			}, agent.agentId);
		});
		const divider = section.dividerBefore ? /* @__PURE__ */ jsx(Separator, {
			decorative: false,
			className: "pi-panel-divider mx-0.5 my-[3px]"
		}) : null;
		if (!foldable) return /* @__PURE__ */ jsxs(Fragment, { children: [divider, /* @__PURE__ */ jsx("div", {
			className: GROUP_UTIL,
			"data-group": section.key,
			children: cards
		})] }, section.key);
		return /* @__PURE__ */ jsxs(Fragment, { children: [divider, /* @__PURE__ */ jsxs(Collapsible, {
			open: !groupCollapsed,
			onOpenChange: () => handleGroupToggle(section.key),
			className: GROUP_UTIL,
			"data-group": section.key,
			children: [/* @__PURE__ */ jsx(CollapsibleTrigger, {
				asChild: true,
				children: /* @__PURE__ */ jsxs(Button, {
					type: "button",
					variant: "ghost",
					size: "xs",
					className: GROUP_TOGGLE_UTIL,
					title: section.label,
					children: [
						/* @__PURE__ */ jsx(ChevronRight, {
							"aria-hidden": "true",
							className: cn("pi-panel-chevron size-3 shrink-0 transition-transform", !groupCollapsed && "rotate-90")
						}),
						/* @__PURE__ */ jsx("span", {
							className: "pi-panel-group-name min-w-0 flex-[0_1_auto] truncate",
							children: section.label
						}),
						/* @__PURE__ */ jsx("span", {
							className: "pi-panel-group-count flex-none text-[10px] font-medium tabular-nums text-faint",
							children: section.agents.length
						}),
						section.running > 0 && /* @__PURE__ */ jsxs("span", {
							className: "pi-panel-sub-running text-[10px] text-primary",
							children: [section.running, " running"]
						}),
						section.waiting > 0 && /* @__PURE__ */ jsxs("span", {
							className: "pi-panel-sub-waiting text-[10px] text-[var(--purple)]",
							children: [section.waiting, " waiting"]
						})
					]
				})
			}), /* @__PURE__ */ jsx(CollapsibleContent, {
				className: GROUP_AGENTS_UTIL,
				children: cards
			})]
		})] }, section.key);
	});
	return /* @__PURE__ */ jsxs("div", {
		className: SECTION_UTIL,
		children: [
			/* @__PURE__ */ jsx("style", {
				"data-plugin-css": "pi-panel.sidebar",
				children: web_default
			}),
			/* @__PURE__ */ jsx("style", { children: CSS$1 }),
			/* @__PURE__ */ jsxs("div", {
				className: "pi-panel-head flex min-w-0 shrink-0 items-center gap-1.5 border-b border-border px-2.5 py-[7px]",
				children: [
					/* @__PURE__ */ jsx("span", {
						className: "pi-panel-title text-xs font-semibold tracking-[0.01em] whitespace-nowrap",
						children: "Pi agents"
					}),
					/* @__PURE__ */ jsx(Badge, {
						variant: "secondary",
						className: "pi-panel-count h-[18px] min-w-[18px] justify-center bg-[var(--bg-active)] px-[5px] py-0 text-[10.5px] font-semibold tabular-nums text-muted-foreground",
						children: totalAgents
					}),
					genCount > 0 && /* @__PURE__ */ jsxs("span", {
						className: "pi-panel-running inline-flex items-center gap-1 text-[10.5px] font-medium whitespace-nowrap text-primary",
						children: [
							/* @__PURE__ */ jsx("span", {
								"aria-hidden": "true",
								className: "pi-panel-running-dot size-1.5 shrink-0 rounded-full bg-current animate-[pi-panel-pulse_1.2s_ease-in-out_infinite]"
							}),
							genCount,
							" running"
						]
					}),
					waitingCount > 0 && /* @__PURE__ */ jsxs("span", {
						className: "pi-panel-running pi-panel-running-waiting inline-flex items-center gap-1 text-[10.5px] font-medium whitespace-nowrap text-[var(--purple)]",
						children: [
							/* @__PURE__ */ jsx("span", {
								"aria-hidden": "true",
								className: "pi-panel-running-dot size-1.5 shrink-0 rounded-full bg-current animate-[pi-panel-pulse_1.2s_ease-in-out_infinite]"
							}),
							waitingCount,
							" waiting"
						]
					}),
					/* @__PURE__ */ jsx("span", { className: "pi-panel-head-spacer flex-1" }),
					/* @__PURE__ */ jsx(Button, {
						type: "button",
						variant: "ghost",
						size: "icon-xs",
						className: HEAD_ACTION_UTIL,
						title: "Import session",
						"aria-label": "Import session",
						onClick: () => host.openImport(),
						children: /* @__PURE__ */ jsx(Import, {
							"aria-hidden": "true",
							className: "size-3 shrink-0"
						})
					}),
					/* @__PURE__ */ jsx(Button, {
						type: "button",
						variant: "ghost",
						size: "icon-xs",
						className: HEAD_ACTION_UTIL,
						title: "Start CLI",
						"aria-label": "Start CLI",
						onClick: () => host.openStartCli(),
						children: /* @__PURE__ */ jsx(Terminal, {
							"aria-hidden": "true",
							className: "size-3 shrink-0"
						})
					})
				]
			}),
			/* @__PURE__ */ jsx("div", {
				className: AGENTS_UTIL,
				children: body
			})
		]
	});
}
async function activate(ctx) {
	const dispose = ctx.slots.register("sidebar.left", {
		id: "pi-panel.sidebar",
		order: 50
	}, Sidebar);
	return () => {
		if (typeof dispose === "function") dispose();
	};
}
export { Sidebar, activate };
