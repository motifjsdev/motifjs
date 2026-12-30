/**
 * @jest-environment jsdom
 */
import { deepClone, reactive } from '@motifx/core';

const isProxy = (o: any) => !!(o && o[Symbol.for('motif.isReactive')]);

describe('deepClone', () => {
    test('primitives, null and undefined come back as they are', () => {
        expect(deepClone(1)).toBe(1);
        expect(deepClone('a')).toBe('a');
        expect(deepClone(null)).toBeNull();
        expect(deepClone(undefined)).toBeUndefined();
        expect(deepClone(false)).toBe(false);
    });

    test('plain objects and arrays are copied deeply and independently', () => {
        const src = { a: 1, list: [{ v: 1 }, { v: 2 }], nested: { deep: { x: 'y' } } };
        const c = deepClone(src);
        expect(c).toEqual(src);
        expect(c).not.toBe(src);
        expect(c.list).not.toBe(src.list);
        expect(c.list[0]).not.toBe(src.list[0]);
        c.list[0].v = 9;
        c.nested.deep.x = 'z';
        expect(src.list[0].v).toBe(1);
        expect(src.nested.deep.x).toBe('y');
    });

    test('Map and Set become new Map and Set with deep-copied entries', () => {
        const inner = { v: 1 };
        const m = new Map<any, any>([['k', inner], [inner, 'byObject']]);
        const s = new Set<any>([inner, 2]);
        const cm = deepClone(m);
        const cs = deepClone(s);
        expect(cm).toBeInstanceOf(Map);
        expect(cm.size).toBe(2);
        expect(cm.get('k')).toEqual({ v: 1 });
        expect(cm.get('k')).not.toBe(inner);
        expect(cs).toBeInstanceOf(Set);
        expect(cs.size).toBe(2);
        expect([...cs][0]).toEqual({ v: 1 });
        expect([...cs][0]).not.toBe(inner);
        expect([...cm.keys()][1]).toBe(cm.get('k'));
    });

    test('RegExp keeps source and flags, Date keeps its time', () => {
        const r = /a+b/gi;
        r.lastIndex = 2;
        const cr = deepClone(r);
        expect(cr).toBeInstanceOf(RegExp);
        expect(cr).not.toBe(r);
        expect(cr.source).toBe('a+b');
        expect(cr.flags).toBe('gi');
        expect(cr.lastIndex).toBe(2);
        const d = new Date(123456);
        const cd = deepClone(d);
        expect(cd).toBeInstanceOf(Date);
        expect(cd).not.toBe(d);
        expect(cd.getTime()).toBe(123456);
    });

    test('a class instance keeps its prototype: getters and methods still work', () => {
        class Person {
            first = 'Ada';
            last = 'Lovelace';
            tags = ['a'];
            get full() { return `${this.first} ${this.last}`; }
            greet() { return `hi ${this.first}`; }
        }
        const p = new Person();
        const c = deepClone(p);
        expect(c).toBeInstanceOf(Person);
        expect(c).not.toBe(p);
        expect(c.full).toBe('Ada Lovelace');
        expect(c.greet()).toBe('hi Ada');
        expect(c.tags).not.toBe(p.tags);
        c.first = 'Grace';
        expect(p.first).toBe('Ada');
    });

    test('cycles are preserved instead of overflowing the stack', () => {
        const a: any = { name: 'a', list: [] as any[] };
        a.self = a;
        a.list.push(a);
        const c = deepClone(a);
        expect(c).not.toBe(a);
        expect(c.self).toBe(c);
        expect(c.list[0]).toBe(c);
        expect(c.name).toBe('a');
    });

    test('the same object reached twice is copied once', () => {
        const shared = { v: 1 };
        const c = deepClone({ x: shared, y: shared });
        expect(c.x).toBe(c.y);
        expect(c.x).not.toBe(shared);
    });

    test('a reactive value is copied from its raw data without a proxy', () => {
        const s = reactive({ m: new Map([['k', { v: 1 }]]), list: [{ v: 1 }], date: new Date(5) });
        const c = deepClone(s);
        expect(isProxy(c)).toBe(false);
        expect(isProxy(c.list)).toBe(false);
        expect(c.m).toBeInstanceOf(Map);
        expect(c.m.get('k')).toEqual({ v: 1 });
        expect(c.date.getTime()).toBe(5);
        c.list[0].v = 2;
        expect(s.list[0].v).toBe(1);
    });

    test('functions, WeakMap and DOM nodes', () => {
        const fn = () => 1;
        const wm = new WeakMap();
        const el = document.createElement('div');
        el.textContent = 'x';
        const c = deepClone({ fn, wm, el });
        expect(c.fn).toBe(fn);
        expect(c.wm).toBe(wm);
        expect(c.el).not.toBe(el);
        expect(c.el.textContent).toBe('x');
    });

    test('typed arrays, DataView and ArrayBuffer are copied with their bytes', () => {
        const bytes = new Uint8Array([1, 2, 3, 4]);
        const src = { bytes, part: bytes.subarray(1, 3), view: new DataView(bytes.buffer, 2, 2), buffer: bytes.buffer, floats: new Float32Array([1.5]) };
        const c = deepClone(src);
        expect(c.bytes).toBeInstanceOf(Uint8Array);
        expect([...c.bytes]).toStrictEqual([1, 2, 3, 4]);
        expect([...c.part]).toStrictEqual([2, 3]);
        expect(c.view.getInt8(0)).toBe(3);
        expect([...c.floats]).toStrictEqual([1.5]);
        expect(c.bytes.buffer).toBe(c.buffer);
        c.bytes[1] = 9;
        expect(c.part[0]).toBe(9);
        expect([...bytes]).toStrictEqual([1, 2, 3, 4]);
    });

    test('platform objects whose data cannot be copied are passed by reference', () => {
        const file = Object.assign(new File(['abc'], 'a.txt'), { preview: 'p' });
        const src = { blob: new Blob(['abc']), file, params: new URLSearchParams('a=1'), done: Promise.resolve(1), fail: new DOMException('m', 'AbortError') };
        const c = deepClone(reactive({ src })).src;
        expect(c).not.toBe(src);
        expect(c.blob).toBe(src.blob);
        expect(c.blob.size).toBe(3);
        expect(c.file.name).toBe('a.txt');
        expect(c.file.preview).toBe('p');
        expect(c.params.get('a')).toBe('1');
        expect(c.done).toBe(src.done);
        expect(c.fail.name).toBe('AbortError');
    });

    test('a class that extends a platform class is copied with its own fields', () => {
        class Store extends EventTarget { items = [1]; }
        class NoteStore extends Store { }
        class Shared extends EventTarget { items = [1]; }
        class Upload extends Blob { items = [1]; }
        (globalThis as any).Shared = Shared;
        for (const src of [new Store(), new NoteStore(), new Shared(), new Upload(['abc'])]) {
            const c = deepClone(reactive({ src })).src;
            expect(c).not.toBe(src);
            expect(c).toBeInstanceOf(src.constructor);
            c.items.push(2);
            expect(src.items).toStrictEqual([1]);
        }
        delete (globalThis as any).Shared;
    });

    test('a class whose toStringTag is a fixed value is still copied', () => {
        for (const configurable of [true, false]) {
            class Money { items = [1]; }
            Object.defineProperty(Money.prototype, Symbol.toStringTag, { value: 'Money', configurable });
            const src = new Money();
            const c = deepClone(src);
            c.items.push(2);
            expect(c).toBeInstanceOf(Money);
            expect(src.items).toStrictEqual([1]);
        }
    });

    test('a running generator is passed by reference', () => {
        const steps = (function* () { yield 5; })();
        expect(deepClone({ steps }).steps.next().value).toBe(5);
    });

    test('a class with its own toStringTag is still copied', () => {
        class Money {
            amount = 5;
            get [Symbol.toStringTag]() { return 'Money'; }
        }
        const src = new Money();
        const c = deepClone(src);
        expect(c).not.toBe(src);
        expect(c).toBeInstanceOf(Money);
        expect(c.amount).toBe(5);
    });

    test('an error keeps its class, message, stack, cause and fields', () => {
        class SaveError extends TypeError {
            details = { id: 1 };
        }
        const src: any = new SaveError('failed');
        src.cause = src;
        const c = deepClone({ error: src }).error;
        expect(c).not.toBe(src);
        expect(c).toBeInstanceOf(SaveError);
        expect(c.message).toBe('failed');
        expect(c.stack).toBe(src.stack);
        expect(c.cause).toBe(c);
        expect(c.details).toStrictEqual({ id: 1 });
        expect(c.details).not.toBe(src.details);
        expect(Object.keys(c)).toStrictEqual(Object.keys(src));
        expect(Object.prototype.toString.call(c)).toBe('[object Error]');
    });

    test('a __proto__ field from JSON stays an ordinary field', () => {
        const src = JSON.parse('{"__proto__":{"admin":true},"a":1}');
        const c = deepClone(src);
        expect(c.admin).toBeUndefined();
        expect(Object.getPrototypeOf(c)).toBe(Object.prototype);
        expect(Object.keys(c)).toStrictEqual(['__proto__', 'a']);
        expect(JSON.stringify(c)).toBe(JSON.stringify(src));
    });

    test('a field that hides a getter of its class is copied as a field', () => {
        class Base { get kind() { return 'base'; } }
        const src: any = new Base();
        Object.defineProperty(src, 'kind', { value: 'own', writable: true, enumerable: true, configurable: true });
        const c = deepClone(src);
        expect(c.kind).toBe('own');
        expect(c).toBeInstanceOf(Base);
    });
});
