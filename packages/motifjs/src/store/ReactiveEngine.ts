
import { Flags, TargetType, UnwrapValueRefs, clearedProxies, getRaw, getTargetType, isMap, isObject, isSet, pauseTracking, resetTracking, enableTracking } from "./common";
import { createGetter } from "./handlers/getter";
import { createSetter } from "./handlers/setter";
import { createDelete, createHas, createOwn } from "./handlers/orhers";
import { ArrayMethods } from "./handlers/ArrayMethods";
import { createCollectionHandler } from "./handlers/collections";
import { LinkedList } from "../common/LinkedList";
import { track, trigger, trackRange, triggerRange } from "./reactivity-core";
export const ReactiveEngineMapper = new WeakSet<ReactiveEngine>();

const AllreactiveMap: WeakMap<any, any> = new WeakMap();
function armgetter() { return AllreactiveMap; }

const ReadonlyViewMap: WeakMap<any, any> = new WeakMap();
export function readonlyViewMap() { return ReadonlyViewMap; }
export function isReadonlyView(value: unknown): boolean {
    return isObject(value) && ReadonlyViewMap.get(getRaw(value)) === value;
}


function isPlatformObject(source: any): boolean {
    for (let proto = Object.getPrototypeOf(source); proto !== null; proto = Object.getPrototypeOf(proto)) {
        const type = Object.getOwnPropertyDescriptor(proto, 'constructor')?.value;
        const native = typeof type !== 'function' || Function.prototype.toString.call(type).includes('[native code]');
        const tag = Object.getOwnPropertyDescriptor(proto, Symbol.toStringTag);
        if (tag !== undefined && tag.writable === false) return native || (globalThis as any)[type.name] === type;
        if (!native) return false;
    }
    return false;
}

function cloneError(source: any, seen: WeakMap<object, any>): any {
    const copy = Object.setPrototypeOf(new Error(), Object.getPrototypeOf(source));
    seen.set(source, copy);
    for (const key of Object.getOwnPropertyNames(source)) {
        if (key === 'stack') continue;
        const enumerable = Object.prototype.propertyIsEnumerable.call(source, key);
        Object.defineProperty(copy, key, { value: cloneDeep(source[key], seen), writable: true, enumerable, configurable: true });
    }
    Object.defineProperty(copy, 'stack', { value: source.stack, writable: true, enumerable: false, configurable: true });
    return copy;
}

function isNative(source: any, tag: string): boolean {
    return !(Symbol.toStringTag in source) && Object.prototype.toString.call(source) === tag;
}

function cloneDeep(item: any, seen: WeakMap<object, any>): any {
    if (item === null || typeof item !== 'object') return item;
    const source: any = getRaw(item);
    if (seen.has(source)) return seen.get(source);
    if (source instanceof Number || source instanceof String || source instanceof Boolean) return source.valueOf();
    const own = Object.getPrototypeOf(source) === Object.prototype;
    if (source instanceof Date || (!own && isNative(source, '[object Date]'))) {
        const copy = new Date(source.getTime());
        seen.set(source, copy);
        return copy;
    }
    if (source instanceof RegExp || (!own && isNative(source, '[object RegExp]'))) {
        const copy = new RegExp(source.source, source.flags);
        copy.lastIndex = source.lastIndex;
        seen.set(source, copy);
        return copy;
    }
    if (source instanceof WeakMap || source instanceof WeakSet) return source;
    if (typeof source.nodeType === 'number' && typeof source.cloneNode === 'function') {
        const copy = source.cloneNode(true);
        seen.set(source, copy);
        return copy;
    }
    if (!own && isMap(source)) {
        const copy = new Map();
        seen.set(source, copy);
        source.forEach((value: any, key: any) => copy.set(cloneDeep(key, seen), cloneDeep(value, seen)));
        return copy;
    }
    if (!own && isSet(source)) {
        const copy = new Set();
        seen.set(source, copy);
        source.forEach((value: any) => copy.add(cloneDeep(value, seen)));
        return copy;
    }
    if (Array.isArray(source)) {
        const copy: any[] = [];
        seen.set(source, copy);
        for (let i = 0; i < source.length; i++) copy[i] = cloneDeep(source[i], seen);
        return copy;
    }
    if (Symbol.toStringTag in source) {
        if (Object.prototype.toString.call(source) === '[object ArrayBuffer]') {
            const copy = source.slice(0);
            seen.set(source, copy);
            return copy;
        }
        if (ArrayBuffer.isView(source)) {
            const view: any = source;
            const copy = new view.constructor(cloneDeep(view.buffer, seen), view.byteOffset, view.length ?? view.byteLength);
            seen.set(source, copy);
            return copy;
        }
        if (isPlatformObject(source)) return source;
    }
    if (source instanceof Error || (!own && isNative(source, '[object Error]'))) return cloneError(source, seen);
    const copy = Object.create(Object.getPrototypeOf(source));
    seen.set(source, copy);
    for (const key of Object.keys(source)) {
        const value = cloneDeep(source[key], seen);
        if (key in copy) Object.defineProperty(copy, key, { value, writable: true, enumerable: true, configurable: true });
        else copy[key] = value;
    }
    return copy;
}

export class ReactiveEngine {
    _gci: any;
    public startGc(_intervalMs: number = 10000) { /* no-op */ }
    public stopGc() { if (this._gci) { try { clearInterval(this._gci); } catch { } this._gci = undefined; } }
    constructor() {
        ReactiveEngineMapper.add(this);
        this.startGc();
    }
 
    DisposeMapper = new LinkedList();
    arrayTriggerCache = new Map<any, { method: string, key: any, value: any }>();
    ReactiveMap: () => WeakMap<any, any> = () => armgetter();
    activeCallback: any;
    isReadonly: boolean = false;
    superficial: boolean = false;
    arrayMethods: ArrayMethods = new ArrayMethods(this);
    arrayHandler = {
        get: createGetter(this),
        set: createSetter(this),
        has: createHas(this),
        deleteProperty: createDelete(this),
        ownKeys: createOwn(this)
    }
    deepHandler = {
        get: createGetter(this),
        set: createSetter(this),
        has: createHas(this),
        deleteProperty: createDelete(this),
        ownKeys: createOwn(this)
    } as ProxyHandler<any>
    collectionHandler = createCollectionHandler(this) as ProxyHandler<any>
    reactive<T>(model: T): UnwrapValueRefs<T> {

        var self = this;
        if (!isObject(model)) {
            model = { value: model } as any;
        }
        if ((model as any)[Flags.SKIP] === true) {
            return model as any
        }

        const proxies = this.ReactiveMap();
        let existingProxy = proxies.get(model)
        if (existingProxy) {
            return existingProxy as any
        }
        if (isReadonlyView(model)) {
            return model as any
        }
        existingProxy = proxies.get(getRaw(model))
        if (existingProxy) {
            return existingProxy as any
        }
        const targetType = getTargetType(model);
        if (targetType === TargetType.SYSTEM) {
            return model as any
        }
        // if (targetType === TargetType.INVALID) {
        if (targetType === TargetType.COLLECTION) {
            var proxy = new Proxy(model, this.collectionHandler);
            proxies.set(model, proxy);
            return proxy;
        } else if (Array.isArray(model)) {
            var proxy = new Proxy(model, this.arrayHandler);
            // var original = Object.getPrototypeOf(proxy);
            // original["copy"] = () => { return model; }
            //     return "copied";
            proxies.set(model, proxy);
            // try { this.startGc(); } catch { }
            return proxy;
        } else {
            var proxy = new Proxy(model, this.deepHandler);
            proxies.set(model, proxy);
            // try { this.startGc(); } catch { }
            return proxy;
        }
    }

    clearModel(model: any): void {
        if (!isObject(model)) return;
        const seen = new Set<any>([getRaw(model)]);
        for (const item of seen) {
            const inner = isMap(item) || isSet(item) ? item.values() : Object.keys(item).map((key) => item[key]);
            for (const value of inner) {
                const raw = getRaw(value);
                if (isObject(raw) && getTargetType(raw) !== TargetType.SYSTEM) seen.add(raw);
            }
        }
        seen.forEach((item) => {
            const proxy = AllreactiveMap.get(item);
            if (proxy === undefined) return;
            clearedProxies.add(proxy);
            AllreactiveMap.delete(item);
        });
    }

    track(model: any, key: any) {
        track(model, key);
    }
    trackRange(model: any, maxIndex: number) {
        trackRange(model, maxIndex);
    }
    triggerRange(model: any, from: number) {
        triggerRange(model, from);
    }
    trigger(model: any, key: any, value: any) {
        trigger(model, key);
    }
    ArrayTrigger(target: any, key: any, ...args: any) {
        this.trigger(target, key, args);
    }
    onValueChanged?: (info: { raw: any, proxy: any }, key: any) => any;
    toRaw(item: any) {
        return JSON.parse(JSON.stringify(this.deepClone(item)));
    }
    deepClone(item: any) {
        return cloneDeep(item, new WeakMap());
    }
    pauseTracking() {
        pauseTracking();
    }
    enableTracking() {
        enableTracking();
    }
    resetTracking() {
        resetTracking();
    }
    dispose() {
        var cnt = true;
        this.stopGc();
        while (cnt == true) {
            if (this.DisposeMapper.size > 0) {
                const element = this.DisposeMapper.pop();
                //     if (ApplicationService.current?.Options?.onReactiveEffectRun) {
                AllreactiveMap.delete(element);
            } else {
                cnt = false
            }
        }
        this.DisposeMapper.clear();
        ReactiveEngineMapper.delete(this);
        // if (ApplicationService.current?.Options?.onReactiveEffectRun) {
    }

}