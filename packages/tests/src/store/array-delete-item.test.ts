import { Component, asReadonly, createComputed, effect, reactive } from '@motifx/core';

const settle = () => new Promise(r => setTimeout(r, 0));

const watch = <T>(read: () => T) => {
    const seen: T[] = [];
    const stop = effect(() => { seen.push(read()); });
    return { seen, stop };
};

describe('deleting an array item', () => {
    it('wakes the effect that reads the deleted index', async () => {
        const list = reactive({ items: ['a', 'b', 'c'] as any[] });
        const { seen, stop } = watch(() => list.items[0]);
        delete list.items[0];
        await settle();
        expect(seen).toStrictEqual(['a', undefined]);
        stop();
    });

    it('leaves the effects of the other indexes asleep', async () => {
        const items = reactive(['a', 'b', 'c'] as any[]);
        const { seen, stop } = watch(() => items[1]);
        delete items[0];
        await settle();
        expect(seen).toStrictEqual(['b']);
        stop();
    });

    it('does nothing for an index that is already empty', async () => {
        const items = reactive(['a', , 'c'] as any[]);
        const { seen, stop } = watch(() => [items[1], items[9]]);
        delete items[1];
        delete items[9];
        await settle();
        expect(seen).toStrictEqual([[undefined, undefined]]);
        stop();
    });

    it('wakes an "in" check', async () => {
        const items = reactive(['a', 'b'] as any[]);
        const { seen, stop } = watch(() => 0 in items);
        delete items[0];
        await settle();
        items[0] = undefined;
        await settle();
        expect(seen).toStrictEqual([true, false, true]);
        stop();
    });

    it('wakes the reader of a named field on an array', async () => {
        const items = reactive(Object.assign(['a'], { note: 'x' }) as any);
        const { seen, stop } = watch(() => items.note);
        delete items.note;
        await settle();
        expect(seen).toStrictEqual(['x', undefined]);
        stop();
    });

    it('updates a computed value and a read-only view', async () => {
        const items = reactive([1, 2] as any[]);
        const view = asReadonly(items);
        const first = createComputed(() => items[0] ?? 'none');
        const { seen, stop } = watch(() => view[0]);
        expect(first.value).toBe(1);
        delete items[0];
        await settle();
        expect(first.value).toBe('none');
        expect(seen).toStrictEqual([1, undefined]);
        stop();
    });

    it('updates a bound text', async () => {
        const items = reactive(['a', 'b'] as any[]);
        const host = document.body.appendChild(document.createElement('div'));
        const root = new Component(host);
        root.build();
        const text = new Component('span');
        text.bindings.add('textContent', () => items[0]);
        root.controls.add(text);
        await settle();
        expect(host.textContent).toBe('a');
        delete items[0];
        await settle();
        expect(host.textContent).toBe('');
        await root.dispose();
        host.remove();
    });

    it('wakes the readers when copyWithin moves an empty place', async () => {
        const items = reactive(['a', , 'c'] as any[]);
        const { seen, stop } = watch(() => items[0]);
        items.copyWithin(0, 1, 2);
        await settle();
        expect(seen).toStrictEqual(['a', undefined]);
        stop();
    });
});

describe('the keys of an array', () => {
    const keysAfter = async (items: any, change: (items: any) => void) => {
        const { seen, stop } = watch(() => Object.keys(items).join());
        change(items);
        await settle();
        stop();
        return seen;
    };

    it('follow a deleted item', async () => {
        expect(await keysAfter(reactive(['a', 'b']), i => { delete i[0]; })).toStrictEqual(['0,1', '1']);
    });

    it('stay asleep when only a value changes', async () => {
        expect(await keysAfter(reactive(['a', undefined, 'c']), i => { i[0] = 'z'; i[1] = 'y'; i.reverse(); })).toStrictEqual(['0,1,2']);
    });
});
