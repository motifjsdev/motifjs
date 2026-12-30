let root: any = null;
let windows: () => any[] = () => [];
let layerSource: () => any = () => null;

export function setTreeRoot(c: any): void { root = c; }
export function clearTreeRoot(c: any): void { if (root === c) root = null; }
export function setWindowsResolver(fn: () => any[]): void { windows = fn; }
export function setLayerResolver(fn: () => any): void { layerSource = fn; }

export const documentsSource = { list: (): Document[] => [], onChange: (_listener: () => void): (() => void) => () => { } };
export function setDocumentsSource(list: () => Document[], onChange: (listener: () => void) => () => void): void {
    documentsSource.list = list;
    documentsSource.onChange = onChange;
}

export function treeRoots(): any[] {
    if (root === null) return [];
    const out = [root];
    const layer = layerSource();
    if (layer) out.push(layer);
    for (const w of windows()) out.push(w.host);
    return out;
}

function rootIndexOf(top: any): number {
    if (root === null) return -1;
    if (top === root) return 0;
    const layer = layerSource();
    let next = 1;
    if (layer) {
        if (top === layer) return 1;
        next = 2;
    }
    const list = windows();
    for (let i = 0; i < list.length; i++) if (list[i].host === top) return next + i;
    return -1;
}

export function windowHandleOf(c: any): any | null {
    for (const w of windows()) if (w.host === c) return w;
    return null;
}

export type TreeNode = {
    path: number[]; type: string; tag: string;
    built: boolean; visible: boolean; waiting: boolean; disposed: boolean; connected: boolean;
    document: number; title?: string;
    childCount: number; children?: TreeNode[];
};

export function documentIndexOf(node: any): number {
    const doc = node == null ? null : node.nodeType === 9 ? node : node.ownerDocument ?? null;
    if (doc === null || (typeof document !== 'undefined' && doc === document)) return 0;
    const index = documentsSource.list().indexOf(doc);
    return index < 0 ? 0 : index + 1;
}

const names = new WeakMap<object, string>();
const functionProps = new WeakMap<object, object>();

export function nameComponent(c: object, name: string, props?: unknown): void {
    names.set(c, name);
    if (typeof props === 'object' && props !== null) functionProps.set(c, props); else functionProps.delete(c);
}

export function functionPropsOf(c: object): object | undefined { return functionProps.get(c); }

export function hasName(c: object): boolean { return names.has(c); }

export function typeOf(c: any): string { return names.get(c) ?? c.constructor?.name ?? ''; }

export function tagOf(c: any): string {
    const n = c.element as Node | null;
    return !n ? '' : n.nodeType === 8 ? '#fragment' : n.nodeType === 3 ? '#text' : String(n.nodeName).toLowerCase();
}

export function pathOf(c: any): number[] | null {
    const path: number[] = [];
    let cur = c;
    while (cur.parent) {
        const i = cur.parent._controls?.items.indexOf(cur) ?? -1;
        if (i < 0) return null;
        path.push(i);
        cur = cur.parent;
    }
    const r = rootIndexOf(cur);
    if (r < 0) return null;
    path.push(r);
    return path.reverse();
}

export function componentAt(path: number[]): any | null {
    if (path.length === 0) return null;
    let cur: any = treeRoots()[path[0]] ?? null;
    for (let i = 1; i < path.length; i++) {
        if (cur === null) return null;
        cur = cur._controls?.items[path[i]] ?? null;
    }
    return cur;
}

function nodeOf(c: any, path: number[], depth: number): TreeNode {
    const items: any[] = c._controls?.items ?? [];
    const out: TreeNode = {
        path, type: typeOf(c), tag: tagOf(c),
        built: !!c.isBuilt, visible: !!c.isVisible, waiting: !!c.isWait, disposed: !!c.isDisposed,
        connected: !!(c.element as any)?.isConnected,
        document: documentIndexOf(c.element),
        childCount: items.length,
    };
    if (!c.parent) {
        const handle = windowHandleOf(c);
        if (handle !== null) { try { out.title = String(handle.document.title ?? ''); } catch { } }
    }
    if (depth > 0) out.children = items.map((ch, i) => nodeOf(ch, [...path, i], depth - 1));
    return out;
}

export function getTree(path: number[] = [], depth: number = Infinity): TreeNode | null {
    if (path.length === 0) {
        if (root === null) return null;
        const list = treeRoots();
        const out: TreeNode = { path: [], type: 'Application', tag: '#roots', built: true, visible: true, waiting: false, disposed: false, connected: true, document: 0, childCount: list.length };
        if (depth > 0) out.children = list.map((c, i) => nodeOf(c, [i], depth - 1));
        return out;
    }
    const c = componentAt(path);
    return c === null ? null : nodeOf(c, path.slice(), depth);
}

const requested = new WeakMap<object, Set<any>>();
let scopeResolver: ((owner: object) => any) | null = null;

export function recordService(owner: object, token: any): void {
    let s = requested.get(owner);
    if (s === undefined) requested.set(owner, s = new Set());
    s.add(token);
}
export function setScopeResolver(fn: (owner: object) => any): void { scopeResolver = fn; }

let holdsResolver: ((attr: object) => any[]) | null = null;
export function setHoldsResolver(fn: (attr: object) => any[]): void { holdsResolver = fn; }

export function rootProvider(): any { return root?.provider ?? null; }
const isServiceProvider = (v: any): boolean => !!v && typeof v._getFor === 'function' && typeof v.createScope === 'function';

export const tokenName = (t: any): string => typeof t === 'function' ? (t.name || '[AnonymousClass]') : String(t);
export const isComponent = (v: any): boolean => typeof v.build === 'function' && 'isDisposed' in v && 'motif' in v;

export function signalTypeOf(v: any): 'signal' | 'computed' | null {
    return v !== null && typeof v === 'object' && typeof v.peek === 'function' && '_target' in v && '_key' in v
        ? ('_getter' in v ? 'computed' : 'signal') : null;
}

export function preview(v: any): any {
    if (v === null || v === undefined || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v;
    if (typeof v === 'bigint' || typeof v === 'symbol') return v.toString();
    if (typeof v === 'function') return { kind: 'function', name: v.name || '' };
    if (typeof v.nodeType === 'number') return { kind: 'node', tag: String(v.nodeName).toLowerCase() };
    if (isComponent(v)) return { kind: 'component', path: pathOf(v), type: typeOf(v) };
    const signal = signalTypeOf(v);
    if (signal !== null) return v._dirty === true
        ? { kind: 'signal', type: signal, value: preview(v._value), stale: true }
        : { kind: 'signal', type: signal, value: preview(v._value) };
    if (Array.isArray(v)) return { kind: 'array', length: v.length };
    return { kind: 'object', type: v.constructor?.name ?? 'Object', keys: Object.keys(v).length };
}

const MODIFIERS: [number, string][] = [[1, 'self'], [2, 'trusted'], [4, 'prevent'], [8, 'stop'], [16, 'capture']];
const HOOKS: [string, string][] = [
    ['initializeComponent', '_initializeComponentHandlers'], ['onInitializing', '_onInitializingHandlers'],
    ['onInitialized', '_onInitializedHandlers'], ['onConfig', '_onConfigHandlers'],
    ['onConfigured', '_onConfiguredHandlers'], ['onBuilding', '_onBuildingHandlers'],
    ['onBuilt', '_onBuiltHandlers'], ['onMounted', '_onMountedHandlers'],
    ['onVisibilityChanged', '_onVisibilityChangedHandlers'], ['onActivated', '_onActivatedHandlers'],
    ['onDeactivated', '_onDeactivatedHandlers'], ['onDisposing', '_onDisposingHandlers'],
    ['onDisposed', '_onDisposedHandlers'],
];

function bindingsOf(c: any) {
    const items: any[] = c._bindings?._items ?? [];
    return items.map(b => {
        const prop = String(b.propertyName ?? '');
        const kind = prop === '__list__' ? 'list' : prop === '__conditional__' ? 'conditional'
            : prop.startsWith('__class:') ? 'class' : prop.startsWith('__attr:') ? 'attr' : prop === '__style' ? 'style' : 'property';
        return { kind, property: kind === 'property' ? prop : undefined, member: b.dataMember, updateMode: b.updateMode, active: b._isActive ?? null };
    });
}

function eventsOf(c: any) {
    const out: any[] = [];
    for (let r = c._eventHandlers; r; r = r.next) {
        if ((r.flags & 64) !== 0) continue;
        out.push({ name: r.key, type: r.type, dom: (r.flags & 32) !== 0, handler: r.original?.name ?? '', modifiers: MODIFIERS.filter(([f]) => (r.flags & f) !== 0).map(([, n]) => n) });
    }
    return out;
}

function hooksOf(c: any) {
    const ctx = c._baseCtx;
    const out: any[] = [];
    for (const [name, slot] of HOOKS) {
        const h = ctx?.[slot];
        const handlers = h == null ? 0 : Array.isArray(h) ? h.length : 1;
        const method = typeof c[name] === 'function';
        if (method || handlers > 0) out.push({ name, method, handlers });
    }
    return out;
}

function classesOf(c: any) {
    const k = c._class;
    if (!k) return { static: [], reactive: [] };
    const st = new Set<string>();
    if (k._plain) for (const n of String(k._plain).split(' ')) if (n) st.add(n);
    if (k._staticSetStore) for (const n of k._staticSetStore) st.add(n);
    const watchers: any[] = [];
    if (k._watcherOne) watchers.push(k._watcherOne);
    if (k._watchersStore) for (const w of k._watchersStore.values()) watchers.push(w);
    return { static: [...st], reactive: watchers.map(w => ({ id: w.id, classes: [...w.set] })) };
}

function attributesOf(c: any) {
    const a = c._baseCtx?._attr;
    const map: Map<any, any> | undefined = a?._attrMapStore;
    const held: any[] = a && holdsResolver ? holdsResolver(a) : [];
    if (!map && held.length === 0) return [];
    const list: any[] = map ? [...map].map(([name, value]) => ({ name: String(name), value: preview(value), reactive: !!a._watchersStore?.has(name) })) : [];
    for (let i = 0; i < held.length; i += 4) {
        const name = String(held[i]);
        let item = list.find(x => x.name === name);
        if (!item) list.push(item = { name, value: preview(held[i + 3]), reactive: !!a._watchersStore?.has(held[i]) });
        else if (held[i + 2]) item.value = preview(held[i + 3]);
        item.held = true;
        item.heldValue = preview(held[i + 1]);
    }
    return list;
}

function ownProvider(c: any): any {
    try {
        const p = c.provider;
        return isServiceProvider(p) ? p : null;
    } catch { return null; }
}

function providerOf(c: any): any {
    for (let p = c; p; p = p.parent) {
        const own = ownProvider(p);
        if (own) return own;
    }
    return null;
}

function servicesOf(c: any) {
    const scope = scopeResolver?.(c) ?? providerOf(c)?._currentScope?.() ?? null;
    return {
        scope: scope ? { kind: scope.kind, name: scope.scopeName ?? null } : null,
        requested: [...(requested.get(c) ?? [])].map(tokenName),
    };
}

export type EffectInfo = { owner: object | null; kind: string; runs: number; lastDuration: number; lastRunAt: number; lastTrigger: { target: any; key: string } | null };

const effectInfos = new WeakMap<object, EffectInfo>();
const ownedEffects = new WeakMap<object, Set<object>>();

export function effectInfoOf(e: object): EffectInfo {
    let i = effectInfos.get(e);
    if (i === undefined) effectInfos.set(e, i = { owner: null, kind: 'effect', runs: 0, lastDuration: 0, lastRunAt: 0, lastTrigger: null });
    return i;
}

export function ownEffect(owner: object, e: object, info: EffectInfo): void {
    info.owner = owner;
    let s = ownedEffects.get(owner);
    if (s === undefined) ownedEffects.set(owner, s = new Set());
    s.add(e);
}

export function disownEffect(e: object): void {
    const owner = effectInfos.get(e)?.owner;
    if (owner) ownedEffects.get(owner)?.delete(e);
}

function effectsOf(c: any) {
    const s = ownedEffects.get(c);
    if (s === undefined) return [];
    return [...s].filter(e => (e as any).active !== false).map(e => {
        const i = effectInfoOf(e);
        const list: any[] = (e as any).deps ?? [];
        const deps: { target: unknown; key: string }[] = [];
        for (let n = 0; n < list.length; n += 2) deps.push({ target: preview(list[n]), key: String(list[n + 1]) });
        return { kind: i.kind, runs: i.runs, lastDuration: i.lastDuration, lastTrigger: i.lastTrigger, deps };
    });
}

export const FRAMEWORK_FIELDS = new Set(['_store', '_motif', '_flags', '_controls', '_class', '_bindings', '_baseCtx', '_init', '_eventHandlers', '_keepElementOnDispose', '_mountAnchor','_styleFx', '_disposing', '_scopedContext', '_siblingsApi', '_siblingsSet', 'element', 'parent', 'props', 'application']);

export function fieldsOf(c: any): object {
    const out = Object.create(null);
    for (const k of Object.keys(c)) {
        if (FRAMEWORK_FIELDS.has(k)) continue;
        const d = Object.getOwnPropertyDescriptor(c, k);
        if (d) Object.defineProperty(out, k, { ...d, enumerable: true, configurable: true });
    }
    return out;
}

function previewFields(c: any): Record<string, any> {
    const fields = fieldsOf(c), out: Record<string, any> = {};
    for (const k of Object.keys(fields)) {
        const d = Object.getOwnPropertyDescriptor(fields, k)!;
        out[k] = 'value' in d ? preview(d.value) : { kind: 'getter' };
    }
    return out;
}

export function inspect(path: number[]): any | null {
    const c = componentAt(path);
    if (c === null) return null;
    const props: Record<string, any> = {};
    if (c.props) for (const k of Object.keys(c.props)) props[k] = preview(c.props[k]);
    const result: any = {
        ...nodeOf(c, path.slice(), 0),
        props, fields: previewFields(c), bindings: bindingsOf(c), events: eventsOf(c), hooks: hooksOf(c),
        classes: classesOf(c), attributes: attributesOf(c), services: servicesOf(c), effects: effectsOf(c),
    };
    const given: any = functionProps.get(c);
    if (given !== undefined) {
        result.functionProps = {};
        for (const k of Object.keys(given)) result.functionProps[k] = preview(given[k]);
    }
    const handle = windowHandleOf(c);
    if (handle !== null) {
        let title = '';
        try { title = String(handle.document.title ?? ''); } catch { }
        result.window = { kind: handle.kind, title, open: !!handle.isOpen, components: handle.components.length };
    }
    return result;
}

export function getServices(): any[] {
    const sp = root?.provider;
    const descriptors: Map<any, any> | undefined = sp?.services?.descriptors;
    if (!descriptors) return [];
    const scope = sp._currentScope?.();
    return [...descriptors.values()].map(d => ({
        token: tokenName(d.token),
        lifetime: d.lifetime,
        created: !!(sp.singletonCache?.has(d.token) || scope?.scopedCache?.has(d.token)),
    }));
}

export type StoreHolder =
    | { kind: 'component'; path: number[]; type: string; field: string }
    | { kind: 'service'; token: string; lifetime: string; field: string | null };

export function holdersOf(idOf: (v: object) => number | undefined): Map<number, StoreHolder[]> {
    const out = new Map<number, StoreHolder[]>();
    const add = (id: number, h: StoreHolder) => { const list = out.get(id); if (list) list.push(h); else out.set(id, [h]); };
    const scan = (owner: object, holder: (field: string) => StoreHolder, skip?: Set<string>) => {
        for (const field of Object.keys(owner)) {
            if (skip?.has(field)) continue;
            let v: any;
            try { v = Object.getOwnPropertyDescriptor(owner, field)?.value; } catch { continue; }
            if (v === null || typeof v !== 'object') continue;
            const id = idOf(v);
            if (id !== undefined) add(id, holder(field));
        }
    };
    const providers = new Set<any>();
    const walk = (c: any, path: number[]) => {
        scan(c, field => ({ kind: 'component', path, type: typeOf(c), field }), FRAMEWORK_FIELDS);
        const own = ownProvider(c);
        if (own) providers.add(own);
        const items: any[] = c._controls?.items ?? [];
        for (let i = 0; i < items.length; i++) walk(items[i], [...path, i]);
    };
    treeRoots().forEach((c, i) => walk(c, [i]));
    const sp = root?.provider;
    for (const s of sp?._navigation?.scopes ?? []) providers.add(s);
    const descriptors: Map<any, any> | undefined = sp?.services?.descriptors;
    const seen = new Set<object>();
    const scanCache = (cache: Map<any, any> | undefined) => {
        for (const [token, inst] of cache ?? []) {
            if (inst === null || typeof inst !== 'object' || seen.has(inst)) continue;
            seen.add(inst);
            const name = tokenName(token), lifetime = descriptors?.get(token)?.lifetime ?? '';
            const self = idOf(inst);
            if (self !== undefined) add(self, { kind: 'service', token: name, lifetime, field: null });
            scan(inst, field => ({ kind: 'service', token: name, lifetime, field }));
        }
    };
    scanCache(sp?.singletonCache);
    for (const p of providers) scanCache(p.scopedCache);
    return out;
}

export function getElement(path: number[]): Node | null {
    return componentAt(path)?.element ?? null;
}

export function pathOfElement(node: Node | null): number[] | null {
    if (root === null || !node) return null;
    const byNode = new Map<Node, number[]>();
    const walk = (c: any, path: number[]) => {
        if (c.element) byNode.set(c.element, path);
        const items: any[] = c._controls?.items ?? [];
        for (let i = 0; i < items.length; i++) walk(items[i], [...path, i]);
    };
    treeRoots().forEach((c, i) => walk(c, [i]));
    for (let n: Node | null = node; n; n = n.parentNode) {
        const p = byNode.get(n);
        if (p) return p;
    }
    return null;
}
