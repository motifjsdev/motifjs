import { asReadonly, effect, isReadonly, reactive } from '@motifx/core';

const settle = () => new Promise(r => setTimeout(r, 0));
const isReactive = (v: any) => !!v && v[Symbol.for('motif.isReactive')] === true;
const native = typeof (Set.prototype as any).union === 'function' ? describe : describe.skip;
const names = ['union', 'intersection', 'difference', 'symmetricDifference', 'isSubsetOf', 'isSupersetOf', 'isDisjointFrom'];

const plain = (result: any) => result instanceof Set ? [...result] : result;

native.each(names)('reactive Set %s', (name) => {
    const runsAfter = async (left: any, right: any, change: () => void) => {
        let runs = 0;
        const stop = effect(() => { runs++; left[name](right); });
        change();
        await settle();
        stop();
        return runs;
    };

    it('gives the native result', () => {
        const left = new Set([1, 2, 3]);
        for (const right of [new Set([2, 3, 4]), new Set([1, 2, 3, 4]), new Set([1]), new Set([9]), new Set<number>()]) {
            const expected = plain((left as any)[name](right));
            expect(plain((reactive(left) as any)[name](right))).toStrictEqual(expected);
            expect(plain((reactive(left) as any)[name](reactive(right)))).toStrictEqual(expected);
            expect(plain((asReadonly(left) as any)[name](asReadonly(right)))).toStrictEqual(expected);
        }
    });

    it('wakes its reader when either set changes', async () => {
        const left = reactive(new Set([1, 2]));
        const right = reactive(new Set([2]));
        expect(await runsAfter(left, new Set([2]), () => left.add(3))).toBe(2);
        expect(await runsAfter(left, right, () => right.add(3))).toBe(2);
        expect(await runsAfter(asReadonly(left), right, () => left.delete(1))).toBe(2);
        expect(await runsAfter(left, right, () => { left.add(2); right.delete(99); })).toBe(1);
    });

    it('matches the same object whether it comes raw, reactive or read-only', () => {
        const notes = [{ id: 1 }, { id: 2 }, { id: 3 }];
        const left = reactive(new Set(notes.slice(0, 2)));
        const other = new Set(notes.slice(1));
        const expected = plain((new Set(notes.slice(0, 2)) as any)[name](other));
        const ids = (value: any) => Array.isArray(value) ? value.map(n => n.id) : value;
        for (const right of [other, reactive(other), asReadonly(other), new Set([...reactive(other)]), new Set([...asReadonly(other)])]) {
            expect(ids(plain((left as any)[name](right)))).toStrictEqual(ids(expected));
        }
    });

    it('leaves both sets as they were and refuses a value that is not a set', () => {
        const left = new Set([1, 2]);
        const right = new Set([2, 3]);
        (reactive(left) as any)[name](reactive(right));
        expect([[...left], [...right]]).toStrictEqual([[1, 2], [2, 3]]);
        expect(() => (reactive(left) as any)[name]([2])).toThrow(TypeError);
        expect(() => (reactive(left) as any)[name](undefined)).toThrow(TypeError);
    });
});

native('the result of a reactive Set operation', () => {
    it('is a new reactive set that finds raw and reactive elements', () => {
        const note = { id: 1 };
        const state = reactive({ a: new Set([note]), b: new Set<any>() });
        const all = (state.a as any).union(state.b);
        expect(all).toBeInstanceOf(Set);
        expect(isReactive(all)).toBe(true);
        expect([all.has(note), all.has(reactive(note))]).toStrictEqual([true, true]);
        expect(isReactive([...all][0])).toBe(true);
        all.add({ id: 2 });
        expect(state.a.size).toBe(1);
        expect(all.intersection(state.a).size).toBe(1);
    });

    it('keeps the data plain when it is written into a model', () => {
        const note = { id: 1 };
        const raw = { a: new Set([note]), all: new Set<any>() };
        const state = reactive(raw);
        state.all = (state.a as any).union(new Set([...state.a]));
        expect([...raw.all][0]).toBe(note);
        expect(raw.all.size).toBe(1);
    });

    it('is read-only when it comes from a view', () => {
        const raw = { a: new Set([{ id: 1 }]) };
        const all = (asReadonly(reactive(raw)).a as any).union(new Set());
        expect(isReadonly(all)).toBe(true);
        expect(() => { [...all][0].id = 2; }).toThrow('MJX212');
        expect([...raw.a][0].id).toBe(1);
    });

    it('takes a Map by its keys and is not woken by its values', async () => {
        const map = reactive(new Map([[1, 'a']]));
        const set = reactive(new Set([1, 2]));
        const seen: number[] = [];
        const stop = effect(() => { seen.push((set as any).intersection(map).size); });
        map.set(1, 'b');
        await settle();
        map.set(2, 'c');
        await settle();
        expect(seen).toStrictEqual([1, 2]);
        stop();
    });
});

describe('a Map subclass with a method named like a Set operation', () => {
    it('runs its own method with all arguments', () => {
        class Shelf extends Map<number, string> {
            union(a: number, b: number) { return a + b + this.size; }
        }
        const shelf = reactive({ shelf: new Shelf([[1, 'a']]) }).shelf as any;
        expect(shelf.union(1, 2)).toBe(4);
    });
});
