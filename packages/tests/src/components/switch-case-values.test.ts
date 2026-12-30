import * as motif from '@motifx/core';
import { Component, reactive } from '@motifx/core';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const jsx = require('../../../compiler/dist/index.cjs');
const CompilerCtor = jsx.Compiler || jsx.default?.Compiler || jsx.default;

const settle = () => new Promise(r => setTimeout(r, 0));

describe('switchCase picks the branch by the text of the value', () => {
    let host: HTMLElement;
    let root: Component;

    beforeEach(() => {
        host = document.body.appendChild(document.createElement('div'));
        root = new Component(host);
        root.build();
    });

    afterEach(async () => {
        await root.dispose();
        host.remove();
    });

    const mount = async (first: any, keys: string[]) => {
        const state = reactive({ v: first });
        const built: string[] = [];
        const branch = (name: string) => (frame: any) => {
            built.push(name);
            frame.navigate(new Component('b', { initializeComponent: (b: any) => b.setText(name) } as any));
        };
        const cases: Record<string, any> = {};
        for (const key of keys) cases[key] = branch(`[${key}]`);
        root.bindings.switchCase(() => state.v, cases, branch('default'));
        await settle();
        return { state, built };
    };

    it.each([
        [0, ''], ['', 0], [false, ''], [false, 0], [0, false], [true, 1], [1, true], ['1', true], [null, undefined], [undefined, null],
    ])('changes the branch from %p to %p', async (from, to) => {
        const { state, built } = await mount(from, [String(from), String(to)]);
        expect(host.textContent).toBe(`[${String(from)}]`);
        state.v = to;
        await settle();
        expect(host.textContent).toBe(`[${String(to)}]`);
        expect(built).toStrictEqual([`[${String(from)}]`, `[${String(to)}]`]);
    });

    it('leaves a matched branch for the default one', async () => {
        const { state } = await mount(0, ['0']);
        state.v = '';
        await settle();
        expect(host.textContent).toBe('default');
        state.v = 0;
        await settle();
        expect(host.textContent).toBe('[0]');
    });

    it.each([[1, '1'], ['true', true], [NaN, 'NaN']])('keeps the branch from %p to %p', async (from, to) => {
        const { state, built } = await mount(from, [String(from)]);
        const element = host.querySelector('b');
        state.v = to;
        await settle();
        expect(built.length).toBe(1);
        expect(host.querySelector('b')).toBe(element);
    });

    it('keeps the default branch between values that match nothing', async () => {
        const { state, built } = await mount(0, ['a']);
        for (const value of ['', false, null, undefined, 'x']) {
            state.v = value;
            await settle();
        }
        expect(built).toStrictEqual(['default']);
    });

    it('works for a switch written in JSX', async () => {
        const code = new CompilerCtor().start(`
import { Component } from '@motifx/core';
export const make = (s) => <p>{() => {
  switch (s.count) {
    case 0: return <b>none</b>;
    case "": return <i>empty</i>;
    default: return <u>some</u>;
  }
}}</p>;`, 'V.tsx').code
            .replace(/import\s*\{([^}]*)\}\s*from\s*["']@motifx\/core["'];?/g, (_: string, names: string) => `const {${names.replace(/\bas\b/g, ':')}} = motif;`)
            .replace(/^export\s+/gm, '');
        const make = new Function('motif', `${code}\nreturn make;`)(motif);
        const state = reactive({ count: 0 as any });
        root.controls.add(make(state));
        const seen: string[] = [];
        for (const value of [0, '', 0, false, 0, 5]) {
            state.count = value;
            await settle();
            seen.push(host.textContent!);
        }
        expect(seen).toStrictEqual(['none', 'empty', 'none', 'some', 'none', 'some']);
    });
});
