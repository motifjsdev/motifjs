import { ReactiveEngine } from "../ReactiveEngine";
import { ITERATE_KEY, getRaw, hasOwn, isMap, isObject, isSet } from "../common";
import { track, trigger } from "../reactivity-core";
import { NOT_META, readMeta } from "./getter";
import { watching, wrote } from "../../devtools/changes";
import { motifError } from "../../common/diagnostics";

type AnyCollection = Map<any, any> | Set<any>;

const KEYS_KEY = Symbol('');

function changed(target: object, key: unknown, keysChanged: boolean) {
    trigger(target, key as any);
    trigger(target, ITERATE_KEY);
    if (keysChanged) trigger(target, KEYS_KEY);
}

const SET_OPERATIONS = ['union', 'intersection', 'difference', 'symmetricDifference', 'isSubsetOf', 'isSupersetOf', 'isDisjointFrom'];

const OPTIONAL_METHODS = new Set<PropertyKey>([...SET_OPERATIONS, 'getOrInsert', 'getOrInsertComputed']);

function isOwnMethod(target: AnyCollection, key: PropertyKey): boolean {
    if (!OPTIONAL_METHODS.has(key)) return false;
    let native: any = Object.getPrototypeOf(target);
    for (let next = native && Object.getPrototypeOf(native); next && Object.getPrototypeOf(next); next = Object.getPrototypeOf(next)) native = next;
    return native === null || (target as any)[key] !== native[key];
}

function itemsByRaw(source: AnyCollection): Map<any, any> {
    const items = new Map();
    for (const item of source.keys()) {
        const raw = getRaw(item);
        if (!items.has(raw)) items.set(raw, item);
    }
    return items;
}

function reactiveItemsByRaw(source: AnyCollection): Map<any, any> | null {
    for (const item of source.keys()) {
        if (isObject(item) && getRaw(item) !== item) return itemsByRaw(source);
    }
    return null;
}

function rawOperand(other: any): any {
    const source = getRaw(other);
    const map = isMap(source);
    if (!map && !isSet(source)) return other;
    if (source !== other) track(source, map ? KEYS_KEY : ITERATE_KEY);
    return reactiveItemsByRaw(source) ?? source;
}

function lookupKey(target: AnyCollection, key: unknown) {
    return target.has(key) ? key : getRaw(key);
}

function wrapIterator(source: Iterator<any>, convert: (item: any) => any): IterableIterator<any> {
    return {
        next() {
            const step = source.next();
            return step.done ? step : { value: convert(step.value), done: false };
        },
        [Symbol.iterator]() {
            return this;
        },
    };
}

function createCollectionMethods(engine: ReactiveEngine): Record<PropertyKey, Function> {
    const wrap = (value: unknown) => isObject(value) ? engine.reactive(value) : value;
    const wrapKey = (key: unknown) => engine.isReadonly ? wrap(key) : key;
    const wrapEntry = (target: AnyCollection) =>
        isMap(target)
            ? ([key, value]: [unknown, unknown]) => [wrapKey(key), wrap(value)]
            : ([value]: [unknown, unknown]) => { const item = wrap(value); return [item, item]; };

    const methods: Record<PropertyKey, Function> = {
        get(this: Map<any, any>, key: unknown) {
            const target = getRaw(this);
            const found = lookupKey(target, key);
            track(target, found as any);
            return wrap(target.get(found));
        },
        has(this: AnyCollection, key: unknown) {
            const target = getRaw(this);
            const found = lookupKey(target, key);
            track(target, found as any);
            return target.has(found);
        },
        set(this: Map<any, any>, key: unknown, value: unknown) {
            if (engine.isReadonly) throw motifError('MJX212', 'call set()');
            const target = getRaw(this);
            const stored = lookupKey(target, key);
            const raw = getRaw(value);
            const existed = target.has(stored);
            const previous = target.get(stored);
            target.set(stored, raw);
            /* @DEV-ONLY */ if ((!existed || !Object.is(previous, raw)) && watching()) wrote(existed ? { target, kind: 'update', key: stored, previous, value: raw } : { target, kind: 'add', key: stored, value: raw });
            if (!existed) changed(target, stored, true);
            else if (!Object.is(previous, raw)) changed(target, stored, false);
            return this;
        },
        add(this: Set<any>, value: unknown) {
            if (engine.isReadonly) throw motifError('MJX212', 'call add()');
            const target = getRaw(this);
            const stored = lookupKey(target, value);
            if (!target.has(stored)) {
                target.add(stored);
                /* @DEV-ONLY */ if (watching()) wrote({ target, kind: 'add', key: stored, value: stored });
                changed(target, stored, true);
            }
            return this;
        },
        delete(this: AnyCollection, key: unknown) {
            if (engine.isReadonly) throw motifError('MJX212', 'call delete()');
            const target = getRaw(this);
            const found = lookupKey(target, key);
            /* @DEV-ONLY */ const before = watching() ? { value: isMap(target) ? target.get(found) : found } : null;
            const removed = target.delete(found);
            /* @DEV-ONLY */ if (removed && before !== null) wrote({ target, kind: 'delete', key: found, previous: before.value });
            if (removed) changed(target, found, true);
            return removed;
        },
        clear(this: AnyCollection) {
            if (engine.isReadonly) throw motifError('MJX212', 'call clear()');
            const target = getRaw(this);
            if (target.size === 0) return;
            const keys = Array.from(target.keys());
            /* @DEV-ONLY */ const before = watching() ? (isMap(target) ? Array.from(target.entries()) : Array.from(target.values())) : null;
            target.clear();
            /* @DEV-ONLY */ if (before !== null) wrote({ target, kind: 'clear', removed: before });
            for (const key of keys) trigger(target, key);
            trigger(target, ITERATE_KEY);
            trigger(target, KEYS_KEY);
        },
        forEach(this: AnyCollection, callback: (value: any, key: any, collection: any) => void, thisArg?: unknown) {
            const target = getRaw(this);
            track(target, ITERATE_KEY);
            const owner = this;
            const map = isMap(target);
            target.forEach((value: any, key: any) => {
                const item = wrap(value);
                callback.call(thisArg, item, map ? wrapKey(key) : item, owner);
            });
        },
        keys(this: AnyCollection) {
            const target = getRaw(this);
            if (isMap(target)) {
                track(target, KEYS_KEY);
                return engine.isReadonly ? wrapIterator(target.keys(), wrap) : target.keys();
            }
            track(target, ITERATE_KEY);
            return wrapIterator(target.keys(), wrap);
        },
        values(this: AnyCollection) {
            const target = getRaw(this);
            track(target, ITERATE_KEY);
            return wrapIterator(target.values(), wrap);
        },
        entries(this: AnyCollection) {
            const target = getRaw(this);
            track(target, ITERATE_KEY);
            return wrapIterator(target.entries(), wrapEntry(target));
        },
        [Symbol.iterator](this: AnyCollection) {
            const target = getRaw(this);
            track(target, ITERATE_KEY);
            return isMap(target)
                ? wrapIterator(target.entries(), wrapEntry(target))
                : wrapIterator(target.values(), wrap);
        },
        getOrInsert(this: Map<any, any>, key: unknown, value: unknown) {
            if (engine.isReadonly) throw motifError('MJX212', 'call getOrInsert()');
            const target = getRaw(this);
            if (!target.has(lookupKey(target, key))) methods.set.call(this, key, value);
            return methods.get.call(this, key);
        },
        getOrInsertComputed(this: Map<any, any>, key: unknown, create: (key: unknown) => unknown) {
            if (engine.isReadonly) throw motifError('MJX212', 'call getOrInsertComputed()');
            const target = getRaw(this);
            if (!target.has(lookupKey(target, key))) methods.set.call(this, key, create(key));
            return methods.get.call(this, key);
        },
    };
    for (const name of SET_OPERATIONS) {
        methods[name] = function (this: Set<any>, other: any) {
            const target: any = getRaw(this);
            track(target, ITERATE_KEY);
            const own = reactiveItemsByRaw(target);
            const right = rawOperand(other);
            const result = own === null ? target[name](right) : (new Set(own.keys()) as any)[name](right);
            if (typeof result === 'boolean' || (own === null && right === other && !engine.isReadonly)) return result;
            let given: Map<any, any> | null = null;
            const items = new Set();
            for (const raw of result) {
                if (target.has(raw) || (own !== null && own.has(raw))) {
                    const item = own === null ? raw : own.get(raw);
                    items.add(engine.isReadonly ? wrap(item) : item);
                } else if (right === other) items.add(raw);
                else {
                    if (given === null) given = getRaw(other) === other ? right as Map<any, any> : itemsByRaw(other);
                    items.add(given.get(raw));
                }
            }
            return items;
        };
    }
    return methods;
}

export function createCollectionHandler(engine: ReactiveEngine): ProxyHandler<AnyCollection> {
    const methods = createCollectionMethods(engine);
    return {
        get(target, key, receiver) {
            const meta = readMeta(engine, target, key, receiver);
            if (meta !== NOT_META) return meta;
            if (key === 'size') {
                track(target, ITERATE_KEY);
                return target.size;
            }
            if ((typeof key === 'string' || key === Symbol.iterator) && hasOwn(methods, key) && key in target && !isOwnMethod(target, key)) {
                return methods[key as any];
            }
            const value = Reflect.get(target, key, target);
            return typeof value === 'function' ? value.bind(target) : value;
        },
    };
}
