

export const Flags = {
    IS_REACTIVE: Symbol.for('motif.isReactive'),
    IS_READONLY: Symbol.for('motif.isReadonly'),
    IS_SUPERFICIAL: Symbol.for('motif.isSuperficial'),
    RAW: Symbol.for('motif.raw'),
    GET_SETUP: Symbol.for('motif.getSetup'),
    SKIP: Symbol.for('motif.skip'),
} as const;

export const enum TargetType {
    SYSTEM = 0,
    INVALID = SYSTEM,
    COMMON = 0b01,
    COLLECTION = 0b10
}

export const ITERATE_KEY = Symbol('')
export const RANGE_KEY = Symbol('')
export let followTracking: boolean = true;
export const clearedProxies = new WeakSet<object>();
export const arrayMutation: { target: object | null; from: number } = { target: null, from: Infinity };


export function getRaw<T>(value: T): T {
    let current = value;
    while (current && (current as any)[Flags.RAW]) {
        current = (current as any)[Flags.RAW];
    }
    return current;
}

export function isReadonly(candidate: unknown): boolean {
    if (candidate == null) return false;
    return Boolean((candidate as any)[Flags.IS_READONLY]);
}

function isBuiltIn(value: unknown, tag: string, probe: Function): boolean {
    if (!isObject(value) || !(Symbol.toStringTag in value) || Object.prototype.toString.call(value) !== tag) return false;
    try { probe.call(value, undefined); return true; } catch { return false; }
}

export function isMap(value: unknown): value is Map<any, any> {
    return value instanceof Map || isBuiltIn(value, '[object Map]', Map.prototype.has);
}

export function isSet(value: unknown): value is Set<any> {
    return value instanceof Set || isBuiltIn(value, '[object Set]', Set.prototype.has);
}

export function hasOwn(target: object, key: PropertyKey): boolean {
    return Object.prototype.hasOwnProperty.call(target, key);
}

export function isObject(value: unknown): value is Record<any, any> {
    return typeof value === 'object' && value !== null;
}

const intrinsicSymbols: ReadonlySet<symbol> = new Set(
    Object.values(Object.getOwnPropertyDescriptors(Symbol))
        .map(descriptor => descriptor.value)
        .filter((value): value is symbol => typeof value === 'symbol')
);

export function isIntrinsicSymbol(key: unknown): boolean {
    return typeof key === 'symbol' && intrinsicSymbols.has(key);
}

const proxyableTags = new Map<string, TargetType>([
    ['[object Object]', TargetType.COMMON],
    ['[object Array]', TargetType.COMMON],
    ['[object Map]', TargetType.COLLECTION],
    ['[object Set]', TargetType.COLLECTION],
    ['[object WeakMap]', TargetType.COLLECTION],
    ['[object WeakSet]', TargetType.COLLECTION],
]);

export function getTargetType(value: any): TargetType {
    if ((value as any)[Flags.SKIP] === true) {
        return TargetType.SYSTEM;
    }
    if (!Object.isExtensible(value)) {
        return TargetType.INVALID;
    }
    return proxyableTags.get(Object.prototype.toString.call(value)) ?? TargetType.INVALID;
}

const canonicalIndex = /^(?:0|[1-9]\d*)$/;
export const isNumericKey = (key: unknown): boolean =>
    typeof key === 'string' && canonicalIndex.test(key) && String(Number(key)) === key;


const savedTracking: boolean[] = [];
let trackingDepth = 0;

function enterTracking(enabled: boolean) {
    savedTracking[trackingDepth++] = followTracking;
    followTracking = enabled;
}

export function pauseTracking() {
    enterTracking(false);
}

export function enableTracking() {
    enterTracking(true);
}

export function resetTracking() {
    followTracking = trackingDepth > 0 ? savedTracking[--trackingDepth] : true;
}



declare const opaqueBrand: unique symbol
declare const shallowBrand: unique symbol

type OpaqueState = Function | Map<any, any> | Set<any> | WeakMap<any, any> | WeakSet<any> | string | number | boolean | { [opaqueBrand]?: true }

type DeepState<T> = T extends OpaqueState ? T
    : T extends Array<any> ? { [Index in keyof T]: DeepState<T[Index]> }
    : T extends object & { [shallowBrand]?: never } ? { [Key in keyof T]: Key extends symbol ? T[Key] : DeepState<T[Key]> }
    : T

interface BoxedPrimitive<T> { value: T }

export type DeepReadonly<T> = T extends (...args: any[]) => any ? T
    : T extends Map<infer K, infer V> ? ReadonlyMap<K, DeepReadonly<V>>
    : T extends Set<infer V> ? ReadonlySet<DeepReadonly<V>>
    : T extends ReadonlyArray<infer V> ? ReadonlyArray<DeepReadonly<V>>
    : T extends object ? { readonly [Key in keyof T]: DeepReadonly<T[Key]> }
    : T;

export type UnwrapValueRefs<T> = T extends number | string | boolean ? BoxedPrimitive<T> : DeepState<T>;


export var setupListener: any;
export var setupActive = false;

export function listenSetup(key: any) {
    setupListener = key;
    setupActive = true;
}

export function closeSetup() {
    setupListener = null;
    setupActive = false;
}