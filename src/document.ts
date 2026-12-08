/**
 * SVG document simplification (`svgd/document`). Works on any DOM `Document`. Parsing and
 * serialization use the platform's DOMParser/XMLSerializer; in Node.js pass an implementation such as
 * `@xmldom/xmldom`.
 */
import UnifiedTransform from 'unifiedtransform';
import { encodePathData, roundTo } from './format.js';
import { optimizePathData, precisionForSize } from './optimize.js';
import { parsePathData, PathDataError } from './parse.js';
import { shapeToPathSegments } from './shapes.js';
import { applyMatrixToSegments } from './transform.js';
import { parseViewBox } from './viewbox.js';
import type {
  OptimizeOptions,
  PathSegment,
  SVGDocumentWarning,
  SVGPathErrorOptions,
  ShapeInput,
  SVGDocumentTransformOptions,
  SVGPathAttributes,
  SVGSimplifyOptions,
  SVGViewBoxFitOptions,
  ViewBox
} from './types.js';

export { PathDataError } from './parse.js';
export type {
  SVGDocumentWarning,
  SVGDocumentTransformOptions,
  SVGPathErrorOptions,
  SVGPathAttributes,
  SVGSimplifyOptions,
  SVGViewBoxFitOptions
} from './types.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';
const SHAPE_ATTRIBUTES: Record<string, readonly string[]> = {
  rect: ['x', 'y', 'width', 'height', 'rx', 'ry'],
  circle: ['cx', 'cy', 'r'],
  ellipse: ['cx', 'cy', 'rx', 'ry'],
  line: ['x1', 'y1', 'x2', 'y2'],
  polyline: ['points'],
  polygon: ['points']
};
/** Group attributes that act on the group as a whole and cannot be pushed down to its children. */
const GROUP_EFFECTS = ['opacity', 'filter', 'mask', 'clip-path', 'style', 'class', 'id'];
/** Effects whose coordinates live in the user space of the element: its transform must stay. */
const SPACE_EFFECTS = ['clip-path', 'mask', 'filter'];
/** Containers whose content lives in another coordinate system (or is not rendered in place). */
const OPAQUE = new Set([
  'defs',
  'clippath',
  'mask',
  'pattern',
  'marker',
  'symbol',
  'lineargradient',
  'radialgradient',
  'filter'
]);
/** Top-level elements that draw nothing themselves, so a viewBox fit leaves them alone. */
const NOT_RENDERED = new Set([...OPAQUE, 'style', 'title', 'desc', 'metadata', 'script']);
/** Inherited presentation properties (the ones baking and flattening care about). */
const INHERITED = new Set([
  'fill',
  'stroke',
  'stroke-width',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-dasharray',
  'stroke-dashoffset',
  'stroke-miterlimit',
  'marker',
  'marker-start',
  'marker-mid',
  'marker-end',
  'fill-rule',
  'fill-opacity',
  'stroke-opacity',
  'visibility',
  'color'
]);
/** Marker properties: a path carrying any of them draws more than its outline. */
const MARKERS = ['marker', 'marker-start', 'marker-mid', 'marker-end'];

const tag = (e: Element): string => e.tagName.toLowerCase();

function elementChildren(node: Node): Element[] {
  const out: Element[] = [];

  for (let i = 0; i < node.childNodes.length; i++) {
    const child = node.childNodes.item(i);

    if (child?.nodeType === 1) {
      out.push(child as Element);
    }
  }
  return out;
}

function attributeList(element: Element): Attr[] {
  return Array.from({ length: element.attributes.length }, (_, i) => element.attributes.item(i)!);
}

const parentElement = (element: Element): Element | null => {
  const parent = element.parentNode;

  return parent && parent.nodeType === 1 ? (parent as Element) : null;
};

/** All `path` elements below `root`, as a static array (the live collection changes while paths go). */
function pathElements(root: Element): Element[] {
  const paths = root.getElementsByTagName('path');

  return Array.from({ length: paths.length }, (_, i) => paths.item(i)!);
}

// ----------------------------------------------------------------------------- styles

/** Declarations of the `style` attribute. */
function styleDeclarations(element: Element): Map<string, string> {
  const out = new Map<string, string>();

  for (const part of (element.getAttribute('style') ?? '').split(';')) {
    const colon = part.indexOf(':');
    if (colon < 0) continue;

    const name = part.slice(0, colon).trim().toLowerCase();
    const value = part.slice(colon + 1).replace(/!important/i, '').trim();

    if (name) {
      out.set(name, value);
    }
  }
  return out;
}

/** The element's own value of a property: style declaration first, then the presentation attribute. */
function ownProperty(element: Element, name: string): string | null {
  const styled = styleDeclarations(element).get(name);
  if (styled !== undefined) return styled;

  const value = element.getAttribute(name);

  return value === null ? null : value.trim();
}

/** Effective value of a property (inherited ones are looked up along the ancestors); null if unset. */
function property(element: Element, name: string): string | null {
  for (let e: Element | null = element; e; e = parentElement(e)) {
    const value = ownProperty(e, name);
    if (value !== null && value !== 'inherit') return value;
    if (!INHERITED.has(name)) return null;
  }
  return null;
}

/** Sets a property where the element defines it (its style declaration wins over the attribute). */
function setProperty(element: Element, name: string, value: string): void {
  const declarations = styleDeclarations(element);

  if (declarations.has(name)) {
    declarations.set(name, value);
    element.setAttribute('style', [...declarations].map(([k, v]) => `${k}:${v}`).join(';'));
  } else {
    element.setAttribute(name, value);
  }
}

/** Removes a property from the style declaration and the presentation attribute. */
function removeProperty(element: Element, name: string): void {
  const declarations = styleDeclarations(element);

  if (declarations.delete(name)) {
    if (declarations.size === 0) {
      element.removeAttribute('style');
    } else {
      element.setAttribute('style', [...declarations].map(([k, v]) => `${k}:${v}`).join(';'));
    }
  }
  element.removeAttribute(name);
}

/** A plain user-unit length (`2`, `2px`), or null for units, percentages and keywords. */
function userLength(raw: string): number | null {
  const text = raw.trim();
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)(px)?$/.exec(text);

  return match ? Number(match[1]) : null;
}

const isNone = (value: string | null): boolean => value === null || value === 'none';
const usesUrl = (value: string | null): boolean => value !== null && /url\(/i.test(value);

/** A number for documents: full precision unless `precision` is given, without floating-point noise. */
function formatValue(value: number, precision: number | undefined): string {
  return precision === undefined
    ? String(Number(value.toPrecision(15)))
    : String(roundTo(value, precision));
}

// ----------------------------------------------------------------------------- stylesheets

const hasStyleSheet = (document: Document): boolean =>
  document.documentElement.getElementsByTagName('style').length > 0;

/**
 * Whether a structural step must leave the document alone: with a `<style>` element, CSS selectors
 * (`rect`, `g > path`, `#id path`) decide the styles, and moving or renaming elements would change them.
 */
function blockedByStyleSheet(document: Document, options: SVGPathErrorOptions, step: string): boolean {
  if (!hasStyleSheet(document)) {
    return false;
  }

  options.onWarning?.({
    code: 'stylesheet',
    message: `The document has a <style> element: ${step} is skipped`,
    element: document.documentElement
  });
  return true;
}

// ----------------------------------------------------------------------------- transform origins

/**
 * Folds a `transform-origin` in user units into the element's transform (`translate(o) T translate(-o)`)
 * and removes it. Returns false for origins that depend on layout (keywords, percentages, single values):
 * such an element keeps its transform as it is.
 */
function resolveTransformOrigin(element: Element): boolean {
  const origin = ownProperty(element, 'transform-origin');

  if (origin === null) {
    return true;
  }

  // Only `x y` (and `x y z`, whose z does not matter in 2D) has a fixed position in user units.
  const parts = origin.trim().split(/[\s,]+/);
  const x = parts.length === 2 || parts.length === 3 ? userLength(parts[0]!) : null;
  const y = parts.length === 2 || parts.length === 3 ? userLength(parts[1]!) : null;

  if (x === null || y === null) {
    return false;
  }

  const transform = element.getAttribute('transform');

  if (transform && (x !== 0 || y !== 0)) {
    element.setAttribute('transform', `translate(${x} ${y}) ${transform} translate(${-x} ${-y})`);
  }

  removeProperty(element, 'transform-origin');
  return true;
}

/** Resolves every transform origin it can; see `resolveTransformOrigin`. */
function resolveTransformOrigins(document: Document): void {
  for (const element of descendants(document.documentElement)) {
    resolveTransformOrigin(element);
  }
}

/** A transform origin that could not be resolved: the element's transform must stay where it is. */
const hasTransformOrigin = (element: Element): boolean =>
  ownProperty(element, 'transform-origin') !== null;

// ----------------------------------------------------------------------------- shapes

type Issue = (
  code: SVGDocumentWarning['code'],
  message: string,
  element: Element,
  error?: PathDataError
) => void;

const issue = (options: SVGPathErrorOptions): Issue => (code, message, element, error) =>
  options.onWarning?.({ code, message, element, ...(error ? { error } : {}) });

/** A shape attribute in user units (absent = 0), or null for units and percentages. */
function shapeNumber(element: Element, name: string): number | null {
  const raw = element.getAttribute(name);
  if (raw === null || raw.trim() === '') return 0;

  return userLength(raw);
}

/**
 * Points of a polyline or polygon, read with the path data grammar (compact numbers such as `1e1-1e1`
 * or `.5.5`, comma-wsp). As in browsers, an odd coordinate count drops the last number and an error
 * keeps the points before it.
 */
function parsePoints(value: string, onError: (error: PathDataError) => void): Array<[number, number]> {
  // Letters other than exponents end the list; the scanner would read them as commands.
  const invalid = /[^0-9eE.+\-,\s]/.exec(value);
  const text = invalid ? value.slice(0, invalid.index) : value;
  let reported = false;

  // The points are parsed as the arguments of a moveto; errors are shifted back by the added `M`.
  const segments = parsePathData(`M${text}`, {
    recover: true,
    onError: (error) => {
      reported = true;
      onError(new PathDataError(
        error.message.replace(/ at position \d+$/, ''),
        Math.max(0, error.position - 1)
      ));
    }
  });

  if (invalid && !reported) {
    onError(new PathDataError(`Unexpected character "${invalid[0]}"`, invalid.index));
  }
  return segments.map((s) => [(s as { x: number }).x, (s as { y: number }).y]);
}

function elementToShape(element: Element, report: Issue): ShapeInput | null {
  const name = tag(element);

  if (name === 'polyline' || name === 'polygon') {
    const points = parsePoints(element.getAttribute('points') ?? '', (error) =>
      report('invalid-points', `Invalid points on <${element.tagName}>: ${error.message}`, element, error));

    return { type: name, points };
  }

  const own = SHAPE_ATTRIBUTES[name];
  if (!own) return null;

  const values: Record<string, number> = {};

  for (const key of own) {
    const value = shapeNumber(element, key);

    if (value === null) {
      report(
        'unsupported-value',
        `<${element.tagName}> keeps its ${key}="${element.getAttribute(key)}": only user units are converted`,
        element
      );
      return null;
    }
    values[key] = value;
  }

  const v = (key: string): number => values[key]!;

  switch (name) {
    case 'rect':
      return {
        type: 'rect',
        x: v('x'),
        y: v('y'),
        width: v('width'),
        height: v('height'),
        ...(element.hasAttribute('rx') ? { rx: v('rx') } : {}),
        ...(element.hasAttribute('ry') ? { ry: v('ry') } : {})
      };
    case 'circle':
      return { type: 'circle', cx: v('cx'), cy: v('cy'), r: v('r') };
    case 'ellipse': {
      // An unset (or negative) radius is `auto`: it takes the other one, as in SVG 2.
      const rx = element.hasAttribute('rx') && v('rx') >= 0 ? v('rx') : undefined;
      const ry = element.hasAttribute('ry') && v('ry') >= 0 ? v('ry') : undefined;

      return { type: 'ellipse', cx: v('cx'), cy: v('cy'), rx: rx ?? ry ?? 0, ry: ry ?? rx ?? 0 };
    }
    default:
      return { type: 'line', x1: v('x1'), y1: v('y1'), x2: v('x2'), y2: v('y2') };
  }
}

function create(document: Document, name: string): Element {
  return document.createElementNS
    ? document.createElementNS(SVG_NS, name)
    : document.createElement(name);
}

function matrixOf(transform: string): number[] {
  const m = new UnifiedTransform();

  m.transform(transform);
  return [...m.matrix];
}

const joinTransforms = (...parts: Array<string | null>): string => parts.filter(Boolean).join(' ');

function setPath(element: Element, segments: PathSegment[], precision: number | undefined): void {
  element.setAttribute('d', encodePathData(segments, precision ?? null));
}

/** A DOMParser/XMLSerializer pair, e.g. `import { DOMParser, XMLSerializer } from '@xmldom/xmldom'`. */
export type DOMImplementation = {
  DOMParser?: new () => { parseFromString(source: string, type: string): unknown };
  XMLSerializer?: new () => { serializeToString(node: never): string };
};

/** The implementation given in `dom`, else the global one (browsers). */
function platform<K extends keyof DOMImplementation>(
  dom: DOMImplementation,
  key: K
): NonNullable<DOMImplementation[K]> {
  const impl = dom[key] ?? (globalThis as unknown as DOMImplementation)[key];
  if (!impl) throw new Error(`No ${key} available: pass one, e.g. from @xmldom/xmldom`);

  return impl as NonNullable<DOMImplementation[K]>;
}

/** Parses SVG source with the platform DOMParser or the one given in `dom`. */
export function parseSVG(source: string, dom: DOMImplementation = {}): Document {
  const Parser = platform(dom, 'DOMParser');
  const document = new Parser().parseFromString(source, 'image/svg+xml') as Document;

  if (!document?.documentElement || tag(document.documentElement) !== 'svg') {
    throw new Error('Input is not an SVG document');
  }
  return document;
}

export function serializeSVG(document: Document, dom: DOMImplementation = {}): string {
  const Serializer = platform(dom, 'XMLSerializer');

  return new Serializer().serializeToString(document as never);
}

/**
 * Replaces rect, circle, ellipse, line, polyline and polygon elements by equivalent paths. Shapes with
 * units other than px or percentages stay as they are (reported as `unsupported-value` warnings).
 * Takes the options or, as before, the precision alone (default: full precision).
 */
export function convertShapesToPaths(
  document: Document,
  options: number | (SVGPathErrorOptions & { precision?: number }) = {}
): Document {
  const settings = typeof options === 'number' ? { precision: options } : options;

  if (blockedByStyleSheet(document, settings, 'shape conversion')) {
    return document;
  }

  const report = issue(settings);

  // Children first, so a replaced element is never visited again.
  const visit = (element: Element): void => {
    elementChildren(element).forEach(visit);

    const shape = elementToShape(element, report);
    if (!shape) return;

    const path = create(document, 'path');
    const own = SHAPE_ATTRIBUTES[tag(element)]!;

    // Everything but the geometry attributes carries over to the path.
    for (const a of attributeList(element)) {
      if (!own.includes(a.name)) {
        path.setAttribute(a.name, a.value);
      }
    }

    setPath(path, shapeToPathSegments(shape), settings.precision);
    element.parentNode?.replaceChild(path, element);
  };

  visit(document.documentElement);
  return document;
}

// ----------------------------------------------------------------------------- <use>

const hrefOf = (element: Element): string | null =>
  element.getAttribute('href')
  ?? element.getAttribute('xlink:href')
  ?? element.getAttributeNS?.(XLINK_NS, 'href')
  ?? null;

/** Ids an attribute value refers to: `#id` (href) and `url(#id)`. */
function referencedIds(name: string, value: string): string[] {
  const out: string[] = [];

  if ((name === 'href' || name === 'xlink:href') && value.startsWith('#')) {
    out.push(value.slice(1));
  }

  for (const match of value.matchAll(/url\(\s*['"]?#([^'")\s]+)['"]?\s*\)/g)) {
    out.push(match[1]!);
  }
  return out;
}

/** The element and everything below it, in breadth-first order. */
function descendants(element: Element): Element[] {
  const out: Element[] = [element];

  // The array grows while it is walked: each element appends its children.
  for (let i = 0; i < out.length; i++) {
    out.push(...elementChildren(out[i]!));
  }
  return out;
}

/** Gives every id in a cloned subtree a fresh suffix and updates references inside the clone. */
function renameIds(document: Document, clone: Element, counter: { value: number }): void {
  const renamed = new Map<string, string>();
  const elements = descendants(clone);

  for (const e of elements) {
    const id = e.getAttribute('id');
    if (!id) continue;

    // Count up until the suffixed id is free in the document.
    let next: string;

    do {
      next = `${id}-${++counter.value}`;
    } while (document.getElementById(next));

    renamed.set(id, next);
    e.setAttribute('id', next);
  }

  if (renamed.size === 0) return;

  for (const e of elements) {
    for (const a of attributeList(e)) {
      const value = renameReferences(a.name, a.value, renamed);

      if (value !== a.value) {
        e.setAttribute(a.name, value);
      }
    }
  }
}

/** Rewrites `#id` (href) and `url(#id)` references; whole ids only, so `#ab` is not touched by `a`. */
function renameReferences(name: string, value: string, renamed: Map<string, string>): string {
  if ((name === 'href' || name === 'xlink:href') && value.startsWith('#')) {
    const next = renamed.get(value.slice(1));

    return next === undefined ? value : `#${next}`;
  }

  return value.replace(/url\(\s*(['"]?)#([^'")\s]+)\1\s*\)/g, (match: string, quote: string, id: string) => {
    const next = renamed.get(id);

    return next === undefined ? match : `url(${quote}#${next}${quote})`;
  });
}

/** Ids that something in the document refers to (href or url()). */
function referencedIdSet(document: Document): Set<string> {
  const out = new Set<string>();

  for (const element of descendants(document.documentElement)) {
    for (const a of attributeList(element)) {
      for (const id of referencedIds(a.name, a.value)) {
        out.add(id);
      }
    }
  }
  return out;
}

/** Whether a `<use>`, textPath, mpath or url() refers to the element. */
function isReferenced(element: Element, referenced: Set<string>): boolean {
  const id = element.getAttribute('id');

  return id !== null && referenced.has(id);
}

/** Symbol attributes that define its viewport rather than presentation. */
const SYMBOL_STRUCTURE = [
  'id',
  'transform',
  'viewbox',
  'preserveaspectratio',
  'x',
  'y',
  'width',
  'height',
  'refx',
  'refy'
];

/** Attributes of a `<use>` that the expanded group does not take over. */
const USE_STRUCTURE = ['id', 'href', 'xlink:href', 'x', 'y', 'width', 'height'];

/**
 * Inlines local `<use>` references. A symbol becomes a nested `<svg>` with its viewBox,
 * preserveAspectRatio, presentation attributes and the use's width and height (as the SVG rendering
 * model defines it); ids in the copies get a unique suffix. The referenced element is removed from
 * `<defs>` only when nothing else refers to it any more.
 */
export function expandUseElements(document: Document, options: SVGPathErrorOptions = {}): Document {
  if (blockedByStyleSheet(document, options, '<use> expansion')) {
    return document;
  }

  const report = issue(options);
  const active = new Set<string>(); // ids being expanded right now (to detect cycles)
  const expanded = new Set<string>();
  const counter = { value: 0 };

  const visit = (element: Element): void => {
    elementChildren(element).forEach(visit);

    if (tag(element) !== 'use') return;

    const href = hrefOf(element);
    if (!href?.startsWith('#')) return;

    const id = href.slice(1);

    if (active.has(id)) {
      // Browsers do not render circular references; the use stays and draws nothing.
      report('unresolved-use', `<use> refers to #${id} circularly`, element);
      return;
    }

    const referenced = document.getElementById(id);

    if (!referenced) {
      report('unresolved-use', `<use> refers to the missing element #${id}`, element);
      return;
    }

    const x = shapeNumber(element, 'x');
    const y = shapeNumber(element, 'y');

    if (x === null || y === null) {
      report('unresolved-use', `<use> keeps its x/y: only user units are expanded`, element);
      return;
    }

    active.add(id);
    expanded.add(id);

    // The use becomes a group with its presentation attributes and x/y as a translation.
    const group = create(document, 'g');

    for (const a of attributeList(element)) {
      if (!USE_STRUCTURE.includes(a.name)) {
        group.setAttribute(a.name, a.value);
      }
    }

    const transform = joinTransforms(element.getAttribute('transform'), x || y ? `translate(${x} ${y})` : '');

    if (transform) {
      group.setAttribute('transform', transform);
    }

    if (tag(referenced) === 'symbol') {
      const viewport = create(document, 'svg');

      for (const a of attributeList(referenced)) {
        if (!SYMBOL_STRUCTURE.includes(a.name.toLowerCase())) {
          viewport.setAttribute(a.name, a.value);
        }
      }

      for (const name of ['viewBox', 'preserveAspectRatio']) {
        const value = referenced.getAttribute(name);

        if (value !== null) {
          viewport.setAttribute(name, value);
        }
      }

      // The use's width and height override the symbol's.
      for (const name of ['width', 'height']) {
        const value = element.getAttribute(name) ?? referenced.getAttribute(name);

        if (value !== null) {
          viewport.setAttribute(name, value);
        }
      }

      for (const child of elementChildren(referenced)) {
        viewport.appendChild(child.cloneNode(true));
      }
      group.appendChild(viewport);
    } else {
      const copy = referenced.cloneNode(true) as Element;

      copy.removeAttribute('id');
      group.appendChild(copy);
    }

    renameIds(document, group, counter);

    // The use's own id stays as it is: other uses may refer to it.
    const ownId = element.getAttribute('id');

    if (ownId !== null) {
      group.setAttribute('id', ownId);
    }

    element.parentNode?.replaceChild(group, element);

    // The copy may contain uses itself.
    visit(group);
    active.delete(id);
  };

  visit(document.documentElement);

  // Drop the expanded sources from <defs> (and symbols) unless something else still refers to them.
  for (const id of expanded) {
    const source = document.getElementById(id);
    if (!source) continue;

    const inDefs = source.parentNode && tag(source.parentNode as Element) === 'defs';
    if (!(tag(source) === 'symbol' || inDefs)) continue;

    const inside = new Set(descendants(source));
    const ids = new Set([...inside].map((e) => e.getAttribute('id')).filter((v): v is string => !!v));
    const used = descendants(document.documentElement).some((e) =>
      !inside.has(e)
      && attributeList(e).some((a) => referencedIds(a.name, a.value).some((ref) => ids.has(ref))));

    if (!used) {
      source.parentNode?.removeChild(source);
    }
  }
  return document;
}

// ----------------------------------------------------------------------------- groups

/**
 * Dissolves `<g>` elements where that does not grow the file: a group with a single child, or one that
 * carries nothing but a transform. Its transform is prepended to the children's and inheritable
 * attributes move down unless a child overrides them. Groups with effects on the group as a whole
 * (opacity, filter, mask, clip-path, style, class, id) are kept.
 */
export function flattenGroups(document: Document, options: SVGPathErrorOptions = {}): Document {
  if (blockedByStyleSheet(document, options, 'group flattening')) {
    return document;
  }

  resolveTransformOrigins(document);

  const referenced = referencedIdSet(document);

  const visit = (element: Element): void => {
    for (const child of elementChildren(element)) {
      if (OPAQUE.has(tag(child))) continue;

      visit(child);

      if (tag(child) !== 'g' || GROUP_EFFECTS.some((name) => child.hasAttribute(name))) continue;
      if (hasTransformOrigin(child)) continue;

      const attributes = attributeList(child);
      const children = elementChildren(child);

      // A referenced element is drawn by a <use> without its ancestors: nothing may move onto it.
      const pinned = children.some((c) => isReferenced(c, referenced) || hasTransformOrigin(c));

      if (attributes.length > 0 && pinned) {
        continue;
      }

      if (children.length > 1) {
        // Only a bare transform may move down, and only where every child can absorb it.
        if (attributes.some((a) => a.name !== 'transform')) continue;

        const transform = child.getAttribute('transform');

        if (transform && !children.every((c) => absorbs(c, matrixOf(transform), true, referenced))) {
          continue;
        }
      }

      for (const grandchild of children) {
        for (const a of attributes) {
          if (a.name === 'transform') {
            const combined = joinTransforms(a.value, grandchild.getAttribute('transform'));

            grandchild.setAttribute('transform', combined);
          } else if (ownProperty(grandchild, a.name) === 'inherit') {
            // `inherit` took the group's value; now that the group goes, the value itself moves down.
            setProperty(grandchild, a.name, a.value);
          } else if (!grandchild.hasAttribute(a.name)) {
            grandchild.setAttribute(a.name, a.value);
          }
        }
      }

      while (child.firstChild) {
        element.insertBefore(child.firstChild, child);
      }
      element.removeChild(child);
    }
  };

  visit(document.documentElement);
  return document;
}

// ----------------------------------------------------------------------------- transforms

/**
 * Whether a transform can be baked into everything below `element`: paths that pass `bakePlan`, and
 * plain groups of them. Anything else (text, images, switch, …) would need its own copy of the transform.
 */
function absorbs(element: Element, m: number[], scaleStroke: boolean, referenced: Set<string>): boolean {
  // A referenced element is drawn elsewhere without this transform; it must not take it.
  if (isReferenced(element, referenced) || hasTransformOrigin(element)) return false;

  const name = tag(element);

  if (name === 'path') {
    return bakePlan(element, m, scaleStroke) !== null;
  }

  if (name in SHAPE_ATTRIBUTES) {
    return true; // converted to a path later or kept as is with its transform
  }

  if (name === 'g' || name === 'a') {
    return !SPACE_EFFECTS.some((effect) => !isNone(ownProperty(element, effect)))
      && elementChildren(element).every((child) => absorbs(child, m, scaleStroke, referenced));
  }
  return false;
}

/**
 * Whether a transform can be baked into the path data of `element` without changing its rendering, and
 * the stroke properties to rewrite then. Never with paint servers, clip paths, masks, filters, markers or
 * non-scaling strokes; stroked elements need a similarity transform (strokes scale uniformly) and plain
 * stroke widths and dashes.
 */
function bakePlan(element: Element, m: number[], scaleStroke: boolean): Array<[string, number[]]> | null {
  if (usesUrl(property(element, 'fill')) || usesUrl(property(element, 'stroke'))) return null;
  if (SPACE_EFFECTS.some((name) => !isNone(ownProperty(element, name)))) return null;
  if (MARKERS.some((name) => !isNone(property(element, name)))) return null;
  if (ownProperty(element, 'vector-effect') === 'non-scaling-stroke') return null;
  if (hasTransformOrigin(element)) return null;

  const stroked = !isNone(property(element, 'stroke'));

  if (!scaleStroke) {
    return [];
  }

  // A similarity transform has orthogonal columns of equal length (s1 = s2 is its scale factor).
  const [a, b, c, d] = m as [number, number, number, number];
  const s1 = Math.hypot(a, b);
  const s2 = Math.hypot(c, d);
  const similar = Math.abs(s1 - s2) <= 1e-12 * s1 && Math.abs(a * c + b * d) <= 1e-12 * s1 * s2;

  // Unstroked elements take any transform; their stroke properties are scaled where that is meaningful.
  if (!similar) {
    return stroked ? null : [];
  }

  if (s1 === 1) {
    return [];
  }

  const plan: Array<[string, number[]]> = [];
  const width = property(element, 'stroke-width');
  const w = width === null ? (stroked ? 1 : null) : userLength(width);

  if (w === null) {
    return stroked && width !== null ? null : [];
  }

  plan.push(['stroke-width', [w * s1]]);

  const dashes = property(element, 'stroke-dasharray');

  // With pathLength, dashes are measured in pathLength units and keep their values.
  if (!isNone(dashes) && !element.hasAttribute('pathLength')) {
    const values = dashes!.split(/[\s,]+/).filter(Boolean).map(userLength);

    if (values.some((v) => v === null)) {
      return stroked ? null : [];
    }

    plan.push(['stroke-dasharray', values.map((v) => v! * s1)]);

    const offset = property(element, 'stroke-dashoffset');

    if (offset !== null) {
      const o = userLength(offset);

      if (o === null) {
        return stroked ? null : [];
      }

      plan.push(['stroke-dashoffset', [o * s1]]);
    }
  }
  return plan;
}

/**
 * Bakes inherited and own transforms into path data where that leaves the rendering unchanged (see
 * README); elsewhere the combined transform stays as an attribute. Groups with clip paths, masks or
 * filters keep their transform, nested `<svg>` viewports are wrapped instead of entered, and the
 * content of defs, clip paths, masks, patterns and markers is left alone. Documents with a `<style>`
 * element are left unchanged (a `stylesheet` warning): their effective styles are unknown.
 */
export function applyDocumentTransforms(
  document: Document,
  options: SVGDocumentTransformOptions = {}
): Document {
  if (blockedByStyleSheet(document, options, 'transform baking')) {
    return document;
  }

  bakeTransforms(document, options);
  return document;
}

function bakeTransforms(document: Document, options: SVGDocumentTransformOptions): void {
  const { precision, scaleStrokeWidth: scaleStroke = true } = options;

  resolveTransformOrigins(document);

  const referenced = referencedIdSet(document);

  /** Leaves `transform` on the element (or removes the attribute when it is empty). */
  const keep = (element: Element, transform: string): void => {
    if (transform) {
      element.setAttribute('transform', transform);
    } else {
      element.removeAttribute('transform');
    }
  };

  /** `inherited` is the transform collected from the ancestors that gave theirs up. */
  const visit = (element: Element, inherited: string): void => {
    const name = tag(element);
    const transform = joinTransforms(inherited, element.getAttribute('transform'));

    if (OPAQUE.has(name)) {
      if (inherited) {
        keep(element, transform);
      }
      return;
    }

    if (name === 'path') {
      const d = element.getAttribute('d');

      if (!d) {
        element.parentNode?.removeChild(element);
        return;
      }

      if (!transform) return;

      const m = matrixOf(transform);
      const plan = bakePlan(element, m, scaleStroke);

      if (!plan) {
        keep(element, transform);
        return;
      }

      element.removeAttribute('transform');
      setPath(element, applyMatrixToSegments(readPathData(element, d, options), m), precision);

      for (const [key, values] of plan) {
        setProperty(element, key, values.map((v) => formatValue(v, precision)).join(' '));
      }
      return;
    }

    if (name === 'svg' && element !== document.documentElement) {
      // A nested viewport: its x/y/width/height cannot absorb a transform, so wrap it.
      if (transform) {
        const wrapper = create(document, 'g');

        wrapper.setAttribute('transform', transform);
        element.parentNode?.insertBefore(wrapper, element);
        wrapper.appendChild(element);
        element.removeAttribute('transform');
      }
      return;
    }

    if (name === 'g' || name === 'a' || name === 'svg') {
      const m = transform ? matrixOf(transform) : null;
      const keepsTransform = name !== 'svg' && (
        SPACE_EFFECTS.some((effect) => !isNone(ownProperty(element, effect)))
        || hasTransformOrigin(element)
        || (m && !elementChildren(element).every((child) => absorbs(child, m, scaleStroke, referenced)))
      );

      if (keepsTransform) {
        // Clip paths, masks and filters are defined in the group's own user space; and a transform
        // that some child cannot absorb stays on the group instead of being copied to every child.
        keep(element, transform);
        elementChildren(element).forEach((child) => visit(child, ''));
        return;
      }

      if (name !== 'svg') {
        element.removeAttribute('transform');
      }

      // The root <svg> passes nothing down: its own transform (if any) is not touched here.
      elementChildren(element).forEach((child) => visit(child, name === 'svg' ? '' : transform));
      return;
    }

    keep(element, transform);
  };

  for (const child of elementChildren(document.documentElement)) {
    visit(child, '');
  }
}

function targetViewBox(input: SVGViewBoxFitOptions['target']): ViewBox {
  return typeof input === 'number'
    ? { x: 0, y: 0, width: input, height: input }
    : parseViewBox(input);
}

/** Rescales the document into a new viewBox (uniform scale, aligned per `align`). */
export function fitDocumentViewBox(document: Document, options: SVGViewBoxFitOptions): Document {
  const { align = 'mid' } = options;
  const root = document.documentElement;
  const raw = root.getAttribute('viewBox') ?? root.getAttribute('viewbox');
  const width = userLength(root.getAttribute('width') ?? '');
  const height = userLength(root.getAttribute('height') ?? '');

  // Without a viewBox, user units are the viewport's pixels.
  if (!raw && (width === null || height === null)) {
    throw new Error('SVG document has neither a viewBox nor a numeric width and height');
  }

  const source = raw ? parseViewBox(raw) : { x: 0, y: 0, width: width!, height: height! };
  const target = targetViewBox(options.target);

  if (source.width <= 0 || source.height <= 0 || target.width <= 0 || target.height <= 0) {
    throw new Error('viewBox dimensions must be positive');
  }

  const scale = Math.min(target.width / source.width, target.height / source.height);
  const factor = align === 'min' ? 0 : align === 'max' ? 1 : 0.5;
  const tx = target.x + (target.width - source.width * scale) * factor - source.x * scale;
  const ty = target.y + (target.height - source.height * scale) * factor - source.y * scale;

  // Prepend the fit transform to every drawn top-level element, then bake it like any other transform.
  // Clip paths, masks, markers and the like are used from the referencing element's space and stay.
  const fit = `matrix(${scale} 0 0 ${scale} ${tx} ${ty})`;

  resolveTransformOrigins(document);

  for (const child of elementChildren(root)) {
    if (NOT_RENDERED.has(tag(child))) continue;

    if (hasTransformOrigin(child)) {
      const wrapper = create(document, 'g');

      wrapper.setAttribute('transform', fit);
      root.insertBefore(wrapper, child);
      wrapper.appendChild(child);
    } else {
      child.setAttribute('transform', joinTransforms(fit, child.getAttribute('transform')));
    }
  }

  if (!hasStyleSheet(document)) {
    bakeTransforms(document, options);
  }

  root.removeAttribute('viewbox');
  root.setAttribute('viewBox', `${target.x} ${target.y} ${target.width} ${target.height}`);
  return document;
}

/** Attributes of every path element (names lower-cased). */
export function getPathAttributes(document: Document): SVGPathAttributes[] {
  const out: SVGPathAttributes[] = [];
  const paths = document.documentElement.getElementsByTagName('path');

  for (let i = 0; i < paths.length; i++) {
    const entry: Record<string, string> = {};

    for (const a of attributeList(paths.item(i)!)) {
      entry[a.name.toLowerCase()] = a.value;
    }

    if (entry.d !== undefined) {
      out.push(entry as SVGPathAttributes);
    }
  }
  return out;
}

/**
 * Parses a `d` attribute with document error handling: by default a broken attribute yields its valid
 * prefix (reported through `onPathError`), with `recover: false` the error is thrown.
 */
function readPathData(element: Element, d: string, options: SVGPathErrorOptions): PathSegment[] {
  return parsePathData(d, {
    recover: options.recover ?? true,
    onError: (error) => options.onPathError?.(error, element)
  });
}

/** Whether removing an empty path could change the rendering (markers on a lone moveto). */
const hasMarkers = (element: Element): boolean =>
  MARKERS.some((name) => !isNone(property(element, name)));

/** Size of the document's coordinate system: the viewBox, else numeric width/height. */
function documentSize(document: Document): number | null {
  const root = document.documentElement;
  const raw = root.getAttribute('viewBox') ?? root.getAttribute('viewbox');

  if (raw) {
    try {
      const v = parseViewBox(raw);

      if (v.width > 0 || v.height > 0) {
        return Math.max(v.width, v.height);
      }
    } catch {
      // fall through to width/height
    }
  }

  const w = userLength(root.getAttribute('width') ?? '');
  const h = userLength(root.getAttribute('height') ?? '');

  return w !== null || h !== null ? Math.max(w ?? 0, h ?? 0) : null;
}

/** Largest singular value of the linear part of a matrix. */
function largestStretch(m: number[]): number {
  const [a, b, c, d] = m as [number, number, number, number];
  const sum = a * a + b * b + c * c + d * d;
  const det = a * d - b * c;

  return Math.sqrt((sum + Math.sqrt(Math.max(0, sum * sum - 4 * det * det))) / 2);
}

/** Content of clip paths, masks and patterns in objectBoundingBox units: its size is unknown here. */
function inBoundingBoxUnits(element: Element): boolean {
  for (let e: Element | null = parentElement(element); e; e = parentElement(e)) {
    const name = tag(e);

    if (name === 'clippath') return e.getAttribute('clipPathUnits') === 'objectBoundingBox';
    if (name === 'mask') return e.getAttribute('maskContentUnits') === 'objectBoundingBox';
    if (name === 'pattern') return e.getAttribute('patternContentUnits') === 'objectBoundingBox';
  }
  return false;
}

/** Scale from an element's user space to the document's: transforms and nested viewBoxes above it. */
function userScale(element: Element, root: Element): number {
  let scale = 1;

  for (let e: Element | null = element; e && e !== root; e = parentElement(e)) {
    const transform = e.getAttribute('transform');

    if (transform) {
      // The largest stretch: rounding errors must stay small in every direction.
      scale *= largestStretch(matrixOf(transform)) || 1;
    }

    if (tag(e) === 'svg' && e !== element) {
      const raw = e.getAttribute('viewBox');
      const w = userLength(e.getAttribute('width') ?? '');

      if (raw && w !== null) {
        try {
          const v = parseViewBox(raw);

          if (v.width > 0) {
            scale *= w / v.width;
          }
        } catch {
          // keep the scale
        }
      }
    }
  }
  return scale;
}

/**
 * Optimizes the `d` attribute of every path (broken data keeps its valid prefix, see
 * `SVGPathErrorOptions`). Precision `'auto'` (the default) is derived once from the document size, so
 * all paths share it, and converted into each path's own user space where transforms remain. Paths that
 * end up empty are removed (unless they carry markers).
 */
export function optimizeDocumentPaths(
  document: Document,
  options: OptimizeOptions & SVGPathErrorOptions = {}
): Document {
  const root = document.documentElement;
  const auto = options.precision === undefined || options.precision === 'auto';
  const size = auto ? documentSize(document) : null;
  const paths = pathElements(root);

  for (const path of paths) {
    const d = path.getAttribute('d');
    if (d === null) continue;

    const segments = readPathData(path, d, options);

    // objectBoundingBox content gets the path's own 'auto' precision: the box it scales to is unknown.
    const precision = size === null
      ? options.precision
      : inBoundingBoxUnits(path)
        ? 'auto'
        : precisionForSize(size / userScale(path, root));
    const optimized = optimizePathData(segments, {
      ...options,
      ...(precision === undefined ? {} : { precision })
    });

    if (optimized !== '') {
      path.setAttribute('d', optimized);
    } else if (hasMarkers(path)) {
      // A lone moveto draws nothing but its markers.
      path.setAttribute('d', encodePathData(segments, null));
    } else {
      path.parentNode?.removeChild(path);
    }
  }
  return document;
}

/** Replaces every broken `d` attribute by its valid prefix, reporting each error once. */
function repairPathData(document: Document, options: SVGPathErrorOptions): void {
  const paths = pathElements(document.documentElement);

  for (const path of paths) {
    const d = path.getAttribute('d');
    if (!d) continue;

    let broken = false;
    const segments = parsePathData(d, {
      recover: options.recover ?? true,
      onError: (error) => {
        broken = true;
        options.onPathError?.(error, path);
      }
    });

    if (!broken) continue;

    if (segments.length === 0 && !hasMarkers(path)) {
      path.parentNode?.removeChild(path);
    } else {
      path.setAttribute('d', encodePathData(segments, null));
    }
  }
}

/**
 * Runs the simplification pipeline in place: expand `<use>`, convert shapes, flatten groups, bake
 * transforms, fit a viewBox and optimize path data (each step can be switched off).
 */
export function simplifySVGDocument(document: Document, options: SVGSimplifyOptions = {}): Document {
  const {
    precision,
    expandUse = true,
    convertShapes = true,
    flattenGroups: flatten = true,
    applyTransforms = true,
    viewBox,
    viewBoxAlign = 'mid',
    optimize = false
  } = options;

  repairPathData(document, options);

  // With a stylesheet only path data changes; the structure stays for the CSS selectors (one warning).
  const structural = !blockedByStyleSheet(document, options, 'everything but path optimization');

  if (structural && expandUse) {
    expandUseElements(document, options);
  }

  if (structural && convertShapes) {
    convertShapesToPaths(document, {
      ...options,
      ...(precision === undefined ? {} : { precision })
    });
  }

  if (structural && flatten) {
    flattenGroups(document, options);
  }

  // Broken path data was repaired above, so the later steps see valid data only.
  if (structural && applyTransforms) {
    applyDocumentTransforms(document, options);
  }

  if (viewBox !== undefined) {
    fitDocumentViewBox(document, { ...options, target: viewBox, align: viewBoxAlign });
  }

  if (optimize) {
    // `optimize: true` uses the document-relative 'auto' precision unless a precision was given.
    const settings: OptimizeOptions = optimize === true
      ? (precision === undefined ? {} : { precision })
      : optimize;

    optimizeDocumentPaths(document, {
      ...settings,
      recover: options.recover ?? true,
      ...(options.onPathError ? { onPathError: options.onPathError } : {})
    });
  }
  return document;
}

/** String in, string out version of `simplifySVGDocument`. */
export function simplifySVG(
  source: string,
  options: SVGSimplifyOptions & { dom?: DOMImplementation } = {}
): string {
  const dom = options.dom ?? {};

  return serializeSVG(simplifySVGDocument(parseSVG(source, dom), options), dom);
}
