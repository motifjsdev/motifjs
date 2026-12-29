import { Component, motifComponent, reactive } from '@motifx/core';

const settle = async () => { for (let i = 0; i < 3; i++) await new Promise(r => setTimeout(r, 0)); };

describe('a number input keeps the text while the user types', () => {
    let host: HTMLElement;
    let root: any;
    let state: { n: any };

    const box = (kind: string, type = 'number'): HTMLInputElement => {
        const input: any = motifComponent('input', (i: any) => {
            i.attr.add({ type });
            if (kind === 'model') i.bindings.model(state, 'n');
            if (kind === 'value') i.bindings.add('value', () => state.n);
            if (kind === 'attr') i.attr.add({ value: () => state.n });
            if (kind !== 'model') i.motif.on('input', (_s: any, e: any) => { state.n = e.target.value === '' ? null : Number(e.target.value); });
        });
        root.controls.add(input);
        return input.element;
    };
    const type = async (el: HTMLInputElement, text: string, unfinished = false) => {
        el.focus();
        el.value = text;
        Object.defineProperty(el, 'validity', { value: { badInput: unfinished }, configurable: true });
        const written = jest.spyOn(el, 'value', 'set');
        el.dispatchEvent(new Event('input', { bubbles: true }));
        await settle();
        const count = written.mock.calls.length;
        written.mockRestore();
        return count;
    };

    beforeEach(() => {
        state = reactive({ n: 5 as any });
        host = document.body.appendChild(document.createElement('div'));
        root = new Component(host);
        root.build();
    });
    afterEach(async () => { await root.dispose(); host.remove(); });

    describe.each(['model', 'value', 'attr'])('%s', (kind) => {
        test.each([['1.0', 1], ['10.50', 10.5], ['1e3', 1000], ['007', 7], ['-0', -0]])('%s stays as typed', async (text, number) => {
            const el = box(kind);
            await settle();
            await type(el, text);
            expect(el.value).toBe(text);
            expect(state.n).toBe(number);
        });

        test('another number from code replaces the typed text', async () => {
            const el = box(kind);
            await settle();
            await type(el, '1.0');
            state.n = 2;
            await settle();
            expect(el.value).toBe('2');
        });

        test('a text input still shows the number as it is', async () => {
            const el = box(kind, 'text');
            await settle();
            el.value = '5.0';
            state.n = 6;
            await settle();
            el.value = '5.0';
            state.n = 5;
            await settle();
            expect(el.value).toBe('5');
        });
    });

    describe.each(['model', 'value'])('%s', (kind) => {
        test('an unfinished number is null in the model and is not written over', async () => {
            const el = box(kind);
            await settle();
            expect(await type(el, '', true)).toBe(0);
            expect(state.n).toBeNull();
        });

        test('null empties an unfinished number once the box has lost the focus', async () => {
            const el = box(kind);
            await settle();
            el.value = '';
            Object.defineProperty(el, 'validity', { value: { badInput: true }, configurable: true });
            const written = jest.spyOn(el, 'value', 'set');
            state.n = null;
            await settle();
            expect(written).toHaveBeenCalledWith(kind === 'model' ? '' : null);
            written.mockRestore();
        });
    });
});
